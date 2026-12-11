import React, { useEffect, useRef, useState, useTransition } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle,
  Clock,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import AuthHeroLayout from '../components/AuthHeroLayout';
import { parseRetryAfterSeconds } from '../utils/rateLimiter';
import {
  MFA_OTP_LENGTH,
  MFA_TERMINAL_CODES,
  clearPendingMfaChallenge,
  fetchWithSameOriginRetry,
  isSameOriginChallenge,
  STARS_SAME_ORIGIN_PROXY,
  completeStarsLogin,
  getPendingMfaChallenge,
  sendMfaCancelBeacon,
  type MfaMethod,
  type PendingMfaChallenge,
} from '../utils/mfaAuthFlow';
import './LoginPage.css';
import './LoginConfirmationPage.css';

interface MfaApiResult {
  ok: boolean;
  status: number;
  body: Record<string, any> | null;
  response: Response;
}

interface TerminalState {
  code: string;
  message: string;
  lockedUntilMs?: number;
}

type Mode = 'choose' | MfaMethod;

const emptyDigits = (): string[] => Array.from({ length: MFA_OTP_LENGTH }, () => '');

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function secondsUntil(targetMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}

/** Reads the active challenge; a refresh or direct visit has none (EC-12). */
function readActiveChallenge(stateChallengeId: unknown): PendingMfaChallenge | null {
  const challenge = getPendingMfaChallenge();
  if (!challenge) return null;
  if (typeof stateChallengeId === 'string' && stateChallengeId !== challenge.mfaChallengeId) return null;
  return challenge;
}

export default function LoginConfirmationPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [, startTransition] = useTransition();

  const [challenge] = useState<PendingMfaChallenge | null>(() =>
    readActiveChallenge((location.state as { mfaChallengeId?: unknown } | null)?.mfaChallengeId)
  );

  const [emailCodeSent, setEmailCodeSent] = useState<boolean>(() => challenge?.emailCodeSent ?? false);
  const [mode, setMode] = useState<Mode>(() => (challenge?.emailCodeSent ? 'email' : 'choose'));
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [digits, setDigits] = useState<string[]>(emptyDigits);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [deadlineMs, setDeadlineMs] = useState<number>(() =>
    challenge ? challenge.issuedAtMs + challenge.remainingSeconds * 1000 : 0
  );
  const [resendAvailableMs, setResendAvailableMs] = useState<number>(() =>
    challenge ? challenge.issuedAtMs + challenge.resendCooldownSeconds * 1000 : 0
  );
  const [resendsRemaining, setResendsRemaining] = useState<number | null>(null);
  const [rateLimitedUntilMs, setRateLimitedUntilMs] = useState(0);

  const [isVerifying, setIsVerifying] = useState(false);
  // Opt-in only: never trust the device unless the user explicitly ticks the box.
  const [rememberDevice, setRememberDevice] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<TerminalState | null>(null);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const finishedRef = useRef(false);
  const mountedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // No active challenge (direct navigation or page refresh): go back to /login without exposing anything.
  useEffect(() => {
    if (!challenge) navigate('/login', { replace: true });
  }, [challenge, navigate]);

  // Single 1s ticker drives the OTP expiry, resend cooldown, rate-limit and lockout countdowns.
  useEffect(() => {
    if (!challenge) return;
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [challenge]);

  // Focus the first box on entry and whenever the inputs re-enable with an empty code (after a failed verify or a resend).
  const isCodeEmpty = digits.every((d) => !d);
  useEffect(() => {
    if (challenge && mode !== 'choose' && isCodeEmpty && !isVerifying && !isResending && !isCompleting && !terminal) {
      inputRefs.current[0]?.focus();
    }
  }, [challenge, mode, isCodeEmpty, isVerifying, isResending, isCompleting, terminal]);

  // Leaving the page without finishing cancels the challenge (best-effort) and drops the transient password.
  // The unmount clear is deferred so React StrictMode's dev remount does not wipe a live challenge.
  useEffect(() => {
    if (!challenge) return;
    mountedRef.current = true;

    const abandon = () => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      sendMfaCancelBeacon(challenge);
      clearPendingMfaChallenge();
    };

    window.addEventListener('pagehide', abandon);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', abandon);
      setTimeout(() => {
        if (!mountedRef.current) {
          abortControllerRef.current?.abort();
          abandon();
        }
      }, 0);
    };
  }, [challenge]);

  if (!challenge) return null;

  const secondsLeft = secondsUntil(deadlineMs, nowMs);
  const resendSecondsLeft = secondsUntil(resendAvailableMs, nowMs);
  const rateLimitSecondsLeft = secondsUntil(rateLimitedUntilMs, nowMs);
  const lockoutSecondsLeft = terminal?.lockedUntilMs ? secondsUntil(terminal.lockedUntilMs, nowMs) : 0;
  const code = digits.join('');
  const isBusy = isVerifying || isResending || isCompleting || isSendingEmail;
  const totpAvailable = challenge.availableMfaMethods.includes('totp');
  const inputsDisabled = isBusy || !!terminal;
  const canVerify =
    code.length === MFA_OTP_LENGTH && secondsLeft > 0 && rateLimitSecondsLeft === 0 && !inputsDisabled;
  const canResend = !isBusy && !terminal && emailCodeSent && resendSecondsLeft === 0 && resendsRemaining !== 0;

  const sameOriginChallenge = isSameOriginChallenge(challenge);

  const postMfa = async (path: string, extra: Record<string, unknown> = {}): Promise<MfaApiResult> => {
    // Trusting a device needs the first-party cookie, so a cross-origin fallback challenge is verified
    // through the same-origin proxy first and only uses its own base if the proxy is unreachable.
    const bases =
      path === 'verify' && extra.rememberDevice === true && !sameOriginChallenge
        ? [STARS_SAME_ORIGIN_PROXY, challenge.mfaBaseUrl]
        : [challenge.mfaBaseUrl];

    let response: Response | null = null;
    for (let i = 0; i < bases.length; i++) {
      const base = bases[i];
      try {
        response = await fetchWithSameOriginRetry(base, () =>
          fetch(`${base}/api/Auth/mfa/${path}`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              challengeId: challenge.mfaChallengeId,
              challengeToken: challenge.mfaChallengeToken,
              ...extra,
            }),
          })
        );
      } catch (err) {
        if (i === bases.length - 1) throw err;
        continue;
      }
      if (i < bases.length - 1 && [502, 503, 504].includes(response.status)) continue;
      break;
    }
    const finalResponse = response as Response;
    const body = await finalResponse.json().catch(() => null);
    return { ok: finalResponse.ok, status: finalResponse.status, body, response: finalResponse };
  };

  const focusInput = (index: number) => {
    const target = inputRefs.current[Math.max(0, Math.min(MFA_OTP_LENGTH - 1, index))];
    target?.focus();
    target?.select();
  };

  const resetDigits = () => setDigits(emptyDigits());

  /** Ends the challenge: the user must sign in again. */
  const endChallenge = (state: TerminalState) => {
    finishedRef.current = true;
    clearPendingMfaChallenge();
    setDigits(emptyDigits());
    setErrorMessage(null);
    setNotice(null);
    setTerminal(state);
  };

  const handleTerminalCode = (result: MfaApiResult): boolean => {
    const errorCode: string = result.body?.code || '';
    if (!MFA_TERMINAL_CODES.has(errorCode)) return false;
    const message: string = result.body?.message || 'This verification request has ended. Please sign in again.';
    if (errorCode === 'MFA_LOCKED') {
      const retryAfter =
        typeof result.body?.retryAfterSeconds === 'number'
          ? result.body.retryAfterSeconds
          : parseRetryAfterSeconds(result.response, 900);
      endChallenge({ code: errorCode, message, lockedUntilMs: Date.now() + retryAfter * 1000 });
    } else {
      endChallenge({ code: errorCode, message });
    }
    return true;
  };

  const handleDigitChange = (index: number, rawValue: string) => {
    const incoming = rawValue.replace(/\D/g, '');
    if (errorMessage) setErrorMessage(null);
    if (!incoming) {
      setDigits((prev) => prev.map((d, i) => (i === index ? '' : d)));
      return;
    }
    // A multi-character change comes from OS one-time-code autofill: spread it across the boxes.
    const next = [...digits];
    let cursor = index;
    for (const ch of incoming) {
      if (cursor >= MFA_OTP_LENGTH) break;
      next[cursor] = ch;
      cursor += 1;
    }
    setDigits(next);
    focusInput(cursor >= MFA_OTP_LENGTH ? MFA_OTP_LENGTH - 1 : cursor);
  };

  const handleDigitKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      e.preventDefault();
      setDigits((prev) => prev.map((d, i) => (i === index - 1 ? '' : d)));
      focusInput(index - 1);
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      focusInput(index - 1);
    } else if (e.key === 'ArrowRight' && index < MFA_OTP_LENGTH - 1) {
      e.preventDefault();
      focusInput(index + 1);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, MFA_OTP_LENGTH);
    if (!pasted) return;
    e.preventDefault();
    if (errorMessage) setErrorMessage(null);
    const next = emptyDigits();
    pasted.split('').forEach((ch, i) => {
      next[i] = ch;
    });
    setDigits(next);
    focusInput(Math.min(pasted.length, MFA_OTP_LENGTH - 1));
  };

  const handleVerify = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canVerify) return;

    setIsVerifying(true);
    setErrorMessage(null);
    setNotice(null);

    try {
      const result = await postMfa('verify', { code, method: mode, rememberDevice });
      const data = result.body?.data;

      if (result.ok && result.body?.isSuccess && data && (data.accessToken || data.token)) {
        // Verified: run companion DMS/FOMS auth (if multi-system), save the session and route.
        finishedRef.current = true;
        const transientPassword = challenge.password;
        clearPendingMfaChallenge();
        setIsVerifying(false);
        setIsCompleting(true);
        const abortController = new AbortController();
        abortControllerRef.current = abortController;
        try {
          await completeStarsLogin(data, challenge.mfaBaseUrl, challenge.cleanId, transientPassword, abortController, {
            navigate,
            startTransition,
            rememberMe: challenge.rememberMe,
            targetSystem: challenge.targetSystem,
          });
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') return;
          console.error('Post-verification sign-in error:', err);
          setIsCompleting(false);
          endChallenge({
            code: 'MFA_COMPLETION_FAILED',
            message: 'Your code was verified, but we could not finish signing you in. Please sign in again.',
          });
        }
        return;
      }

      if (handleTerminalCode(result)) return;

      const errorCode: string = result.body?.code || '';
      if (errorCode === 'MFA_INVALID_CODE') {
        const remaining = result.body?.remainingAttempts;
        const base = result.body?.message || 'The verification code is incorrect.';
        setErrorMessage(
          typeof remaining === 'number' && !/remaining/i.test(base)
            ? `${base} ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : base
        );
        resetDigits();
      } else if (errorCode === 'MFA_TOTP_ALREADY_USED') {
        setErrorMessage(
          result.body?.message || 'That authenticator code was already used. Wait for the next code and try again.'
        );
        resetDigits();
      } else if (errorCode === 'MFA_TOTP_NOT_ENABLED' || errorCode === 'MFA_EMAIL_NOT_SENT') {
        setErrorMessage(result.body?.message || 'That verification method is not available. Please choose another.');
        resetDigits();
        setMode('choose');
      } else if (errorCode === 'MFA_CODE_EXPIRED') {
        setDeadlineMs(Date.now());
        setErrorMessage(result.body?.message || 'This code has expired. Request a new code to continue.');
        resetDigits();
      } else if (result.status === 429) {
        setRateLimitedUntilMs(Date.now() + parseRetryAfterSeconds(result.response, 60) * 1000);
        setErrorMessage(result.body?.message || 'Too many verification attempts. Please wait a moment and try again.');
      } else {
        setErrorMessage(result.body?.message || 'We could not verify the code. Please try again.');
      }
    } catch (err) {
      console.warn('MFA verify request failed:', err);
      setErrorMessage('Unable to reach the authentication server. Please check your connection and try again.');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleResend = async () => {
    if (!canResend) return;

    setIsResending(true);
    setErrorMessage(null);
    setNotice(null);

    try {
      const result = await postMfa('resend');
      const data = result.body?.data;

      if (result.ok && result.body?.isSuccess && data) {
        const now = Date.now();
        const remaining =
          typeof data.remainingSeconds === 'number'
            ? data.remainingSeconds
            : data.expiresAt
              ? secondsUntil(new Date(data.expiresAt).getTime(), now)
              : challenge.remainingSeconds;
        setDeadlineMs(now + remaining * 1000);
        setResendAvailableMs(
          now + (typeof data.resendCooldownSeconds === 'number' ? data.resendCooldownSeconds : challenge.resendCooldownSeconds) * 1000
        );
        if (typeof data.resendsRemaining === 'number') setResendsRemaining(data.resendsRemaining);
        setNotice(`A new verification code was sent to ${challenge.maskedEmail}.`);
        resetDigits();
        return;
      }

      if (handleTerminalCode(result)) return;

      const errorCode: string = result.body?.code || '';
      if (errorCode === 'MFA_RESEND_COOLDOWN' || result.status === 429) {
        const retryAfter =
          typeof result.body?.retryAfterSeconds === 'number'
            ? result.body.retryAfterSeconds
            : parseRetryAfterSeconds(result.response, challenge.resendCooldownSeconds);
        setResendAvailableMs(Date.now() + retryAfter * 1000);
        setErrorMessage(result.body?.message || 'Please wait before requesting another code.');
      } else if (errorCode === 'MFA_MAX_RESENDS_REACHED') {
        setResendsRemaining(0);
        setErrorMessage(result.body?.message || 'You have reached the maximum number of resends. Please sign in again.');
      } else {
        setErrorMessage(result.body?.message || 'We could not send a new code. Please try again.');
      }
    } catch (err) {
      console.warn('MFA resend request failed:', err);
      setErrorMessage('Unable to reach the authentication server. Please check your connection and try again.');
    } finally {
      setIsResending(false);
    }
  };

  const selectMode = (next: Mode) => {
    setMode(next);
    setErrorMessage(null);
    setNotice(null);
    resetDigits();
  };

  /** Deferred dispatch: the Email OTP is only sent once the user picks email. */
  const handleChooseEmail = async () => {
    if (isBusy || terminal) return;
    if (emailCodeSent) {
      selectMode('email');
      return;
    }

    setIsSendingEmail(true);
    setErrorMessage(null);
    setNotice(null);

    try {
      const result = await postMfa('send-email');
      const data = result.body?.data;

      if (result.ok && result.body?.isSuccess && data) {
        const now = Date.now();
        const remaining =
          typeof data.remainingSeconds === 'number'
            ? data.remainingSeconds
            : data.expiresAt
              ? secondsUntil(new Date(data.expiresAt).getTime(), now)
              : challenge.remainingSeconds;
        setDeadlineMs(now + remaining * 1000);
        setResendAvailableMs(
          now + (typeof data.resendCooldownSeconds === 'number' ? data.resendCooldownSeconds : challenge.resendCooldownSeconds) * 1000
        );
        if (typeof data.resendsRemaining === 'number') setResendsRemaining(data.resendsRemaining);
        setEmailCodeSent(true);
        setMode('email');
        resetDigits();
        setNotice(`A verification code was sent to ${challenge.maskedEmail}.`);
        return;
      }

      if (handleTerminalCode(result)) return;

      if (result.status === 429) {
        setRateLimitedUntilMs(Date.now() + parseRetryAfterSeconds(result.response, 60) * 1000);
      }
      setErrorMessage(result.body?.message || 'We could not send the verification code. Please try again.');
    } catch (err) {
      console.warn('MFA send-email request failed:', err);
      setErrorMessage('Unable to reach the authentication server. Please check your connection and try again.');
    } finally {
      setIsSendingEmail(false);
    }
  };

  const handleCancel = () => {
    if (!finishedRef.current) {
      finishedRef.current = true;
      sendMfaCancelBeacon(challenge);
    }
    abortControllerRef.current?.abort();
    clearPendingMfaChallenge();
    navigate('/login', { replace: true });
  };

  const resendLabel = isResending
    ? 'Sending...'
    : resendsRemaining === 0
      ? 'No resends left'
      : resendSecondsLeft > 0
        ? `Resend code in ${resendSecondsLeft}s`
        : 'Resend Verification Code';

  return (
    <AuthHeroLayout>
      <div className="mfa-confirm-view">
        <div className="mfa-confirm-badge">
          <ShieldCheck size={14} />
          <span>TWO-FACTOR VERIFICATION</span>
        </div>

        <div className="card-header mfa-confirm-header">
          <h1 className="card-title login-hero-title">
            Verify Your <span className="login-hero-title-accent">Sign-In</span>
          </h1>
          <p className="card-subtitle login-hero-subtitle mfa-confirm-subtitle">
            {mode === 'choose' ? (
              <>Choose how you want to verify your sign-in.</>
            ) : mode === 'totp' ? (
              <>Open your authenticator app (e.g. Google Authenticator) and enter the 6-digit code.</>
            ) : (
              <>
                Enter the 6-digit verification code sent to <strong>{challenge.maskedEmail}</strong>.
              </>
            )}
          </p>
        </div>

        {terminal ? (
          <div className="mfa-confirm-terminal" role="alert">
            <div className="alert-banner danger">
              {terminal.code === 'MFA_LOCKED' ? <Lock size={18} /> : <AlertTriangle size={18} />}
              <div>
                {terminal.message}
                {terminal.code === 'MFA_LOCKED' && lockoutSecondsLeft > 0 && (
                  <div className="mfa-confirm-lockout">
                    Verification is locked. Try again in <strong>{formatCountdown(lockoutSecondsLeft)}</strong>.
                  </div>
                )}
              </div>
            </div>
            <button type="button" className="submit-btn login-hero-submit" onClick={handleCancel}>
              <ArrowLeft size={18} />
              <span>Back to Login</span>
            </button>
          </div>
        ) : isCompleting ? (
          <div className="mfa-confirm-completing" role="status" aria-live="polite">
            <div className="alert-banner success">
              <CheckCircle size={18} />
              <div>Code verified. Signing you in to your Speedex systems...</div>
            </div>
            <div className="mfa-confirm-completing-spinner">
              <Loader2 size={26} className="spinner" />
            </div>
          </div>
        ) : mode === 'choose' ? (
          <div className="mfa-confirm-form">
            <h2 className="mfa-method-heading">Choose Verification Method</h2>

            {rateLimitSecondsLeft > 0 ? (
              <div className="alert-banner warning" role="alert">
                <RefreshCw size={18} className="spinner" />
                <div>
                  <strong>Rate Limit Active:</strong> Please wait {rateLimitSecondsLeft} seconds before trying again.
                </div>
              </div>
            ) : errorMessage ? (
              <div className="alert-banner danger" role="alert">
                <AlertTriangle size={18} />
                <div>{errorMessage}</div>
              </div>
            ) : null}

            <div className="mfa-method-list">
              <button
                type="button"
                className="mfa-method-card"
                onClick={() => selectMode('totp')}
                disabled={!totpAvailable || isBusy}
              >
                <span className="mfa-method-icon">
                  <Smartphone size={22} />
                </span>
                <span className="mfa-method-text">
                  <span className="mfa-method-title">
                    Authenticator App
                    {totpAvailable && <span className="mfa-method-pill">Instant</span>}
                  </span>
                  <span className="mfa-method-desc">
                    {totpAvailable
                      ? 'Enter the 6-digit code from Google Authenticator or your authenticator app.'
                      : 'Not set up yet — enable in Profile → Security after signing in.'}
                  </span>
                </span>
              </button>

              <button
                type="button"
                className="mfa-method-card"
                onClick={handleChooseEmail}
                disabled={isBusy || rateLimitSecondsLeft > 0}
              >
                <span className="mfa-method-icon">
                  {isSendingEmail ? <Loader2 size={22} className="spinner" /> : <Mail size={22} />}
                </span>
                <span className="mfa-method-text">
                  <span className="mfa-method-title">Email Verification Code</span>
                  <span className="mfa-method-desc">
                    {isSendingEmail ? 'Sending...' : <>Send a 6-digit code to <strong>{challenge.maskedEmail}</strong></>}
                  </span>
                </span>
              </button>
            </div>

            <button type="button" className="mfa-confirm-cancel-btn" onClick={handleCancel} disabled={isBusy}>
              <ArrowLeft size={16} />
              <span>Cancel &amp; Back to Login</span>
            </button>
          </div>
        ) : (
          <form className="mfa-confirm-form" onSubmit={handleVerify} noValidate>
            {rateLimitSecondsLeft > 0 ? (
              <div className="alert-banner warning" role="alert">
                <RefreshCw size={18} className="spinner" />
                <div>
                  <strong>Rate Limit Active:</strong> Please wait {rateLimitSecondsLeft} seconds before trying again.
                </div>
              </div>
            ) : errorMessage ? (
              <div className="alert-banner danger" role="alert">
                <AlertTriangle size={18} />
                <div>{errorMessage}</div>
              </div>
            ) : notice ? (
              <div className="alert-banner success" role="status">
                <Mail size={18} />
                <div>{notice}</div>
              </div>
            ) : null}

            <fieldset className="mfa-otp-group" disabled={inputsDisabled}>
              <legend className="mfa-otp-legend">Verification code</legend>
              {digits.map((digit, index) => (
                <input
                  key={index}
                  ref={(el) => {
                    inputRefs.current[index] = el;
                  }}
                  className={`mfa-otp-box${digit ? ' is-filled' : ''}${errorMessage ? ' has-error' : ''}`}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  maxLength={index === 0 ? MFA_OTP_LENGTH : 1}
                  value={digit}
                  aria-label={`Digit ${index + 1} of ${MFA_OTP_LENGTH}`}
                  onChange={(e) => handleDigitChange(index, e.target.value)}
                  onKeyDown={(e) => handleDigitKeyDown(index, e)}
                  onPaste={handlePaste}
                  onFocus={(e) => e.target.select()}
                />
              ))}
            </fieldset>

            <div
              className={`mfa-confirm-timer${secondsLeft <= 0 ? ' is-expired' : secondsLeft <= 60 ? ' is-warning' : ''}`}
              aria-live="polite"
            >
              <Clock size={15} />
              {secondsLeft > 0 ? (
                <>
                  <span>{mode === 'totp' ? 'Sign-in expires in' : 'Code expires in'}</span>
                  <strong>{formatCountdown(secondsLeft)}</strong>
                </>
              ) : mode === 'totp' ? (
                <span>This sign-in expired. Please sign in again.</span>
              ) : (
                <span>Code expired. Request a new code below.</span>
              )}
            </div>

            <div className="mfa-trust-device">
              <label className="mfa-trust-device-label">
                <input
                  type="checkbox"
                  className="mfa-trust-device-checkbox"
                  checked={rememberDevice}
                  onChange={(e) => setRememberDevice(e.target.checked)}
                  disabled={isBusy}
                  aria-describedby="mfa-trust-device-help"
                />
                <span>Trust this device for 30 days</span>
              </label>
              <p id="mfa-trust-device-help" className="mfa-trust-device-help">
                Skip verification codes on this browser for 30 days. Do not enable on shared computers.
              </p>
              {!sameOriginChallenge && (
                <p id="mfa-trust-device-fallback-note" className="mfa-trust-device-help" role="note">
                  You are connected through a backup route. Device trust for 30 days needs the primary Speedex Portal
                  connection and may not be saved. If you are asked for a code again, sign in again later.
                </p>
              )}
            </div>

            <button type="submit" className="submit-btn login-hero-submit" disabled={!canVerify}>
              {isVerifying ? (
                <>
                  <Loader2 size={18} className="spinner" />
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <span>Verify &amp; Continue</span>
                  <ArrowRight size={18} />
                </>
              )}
            </button>

            {mode === 'email' && (
              <div className="mfa-confirm-secondary">
                <button type="button" className="mfa-confirm-link-btn" onClick={handleResend} disabled={!canResend}>
                  {isResending ? <Loader2 size={15} className="spinner" /> : <RefreshCw size={15} />}
                  <span>{resendLabel}</span>
                </button>
                {typeof resendsRemaining === 'number' && resendsRemaining > 0 && (
                  <span className="mfa-confirm-resend-meta">
                    {resendsRemaining} resend{resendsRemaining === 1 ? '' : 's'} left
                  </span>
                )}
              </div>
            )}

            <div className="mfa-confirm-secondary">
              {mode === 'totp' ? (
                <button type="button" className="mfa-confirm-link-btn" onClick={handleChooseEmail} disabled={isBusy}>
                  {isSendingEmail ? <Loader2 size={15} className="spinner" /> : <Mail size={15} />}
                  <span>Send a code to my email instead</span>
                </button>
              ) : totpAvailable ? (
                <button type="button" className="mfa-confirm-link-btn" onClick={() => selectMode('totp')} disabled={isBusy}>
                  <Smartphone size={15} />
                  <span>Use Authenticator App instead</span>
                </button>
              ) : null}
            </div>

            <button type="button" className="mfa-confirm-cancel-btn" onClick={handleCancel} disabled={isBusy}>
              <ArrowLeft size={16} />
              <span>Cancel &amp; Back to Login</span>
            </button>

            <p className="mfa-confirm-hint">
              {mode === 'email' ? <>Didn&apos;t get the email? Check your spam folder. </> : null}
              If you did not try to sign in, change your password immediately.
            </p>
          </form>
        )}
      </div>
    </AuthHeroLayout>
  );
}
