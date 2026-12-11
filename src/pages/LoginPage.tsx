import React, { useState, useEffect, useRef, useTransition } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Lock,
  User,
  ArrowRight,
  AlertTriangle,
  CheckCircle,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Clock,
  Layers,
  ChevronDown,
} from 'lucide-react';
import {
  clearAuthSession,
  getStoredAuthSession,
  revokeCentralSessions,
  parseJwtPayload,
  isSuperAdmin,
  SYSTEM_DISPLAY_NAMES,
  type AuthSession,
  type SystemKey,
} from '../utils/auth';
import {
  saveLockoutContext,
  clearLockoutContext,
  parseRetryAfterSeconds,
  isTerminalAccountState,
  parseTemporaryLockout,
  saveTemporaryLockout,
  readTemporaryLockout,
  clearTemporaryLockout,
  formatCountdown,
  type TemporaryLockout,
} from '../utils/rateLimiter';
import { useLockoutCountdown } from '../hooks/useLockoutCountdown';
import { prewarmBackend, getBackendCandidates } from '../utils/loadBalancer';
import {
  REMEMBER_ME_KEY,
  REMEMBERED_ID_KEY,
  MFA_DEFAULT_LIFETIME_SECONDS,
  MFA_DEFAULT_RESEND_COOLDOWN_SECONDS,
  completeStarsLogin,
  finalizeAuthenticatedSession,
  setPendingMfaChallenge,
  fetchWithSameOriginRetry,
  isSameOriginProxy,
  type PostLoginContext,
  type TargetSystem,
} from '../utils/mfaAuthFlow';
import {
  DISCOVERY_DEBOUNCE_MS,
  DISCOVERY_MIN_LENGTH,
  discoverSystemsForIdentifier,
  formatIdentifierInput,
  normalizeDiscoveryIdentifier,
  resolveAuthProvider,
  resolveInitialSystemSelection,
  type DiscoveredSystem,
  type InitialSystemSelection,
  type SystemDiscoveryResult,
} from '../utils/systemDiscovery';
import LegalDocumentModal, { type LegalDocType } from '../components/LegalDocumentModal';
import AuthHeroLayout from '../components/AuthHeroLayout';
import './LoginPage.css';

const GENERIC_LOGIN_FAILURE = 'Invalid Employee ID or password.';

function getRememberedId(): string {
  if (typeof window === 'undefined') return '';
  const isRemembered = localStorage.getItem(REMEMBER_ME_KEY) === 'true';
  if (!isRemembered) return '';
  return localStorage.getItem(REMEMBERED_ID_KEY) || '';
}

type CompanionLoginOutcome =
  | { kind: 'session'; session: AuthSession }
  | { kind: 'failure'; reason: string; unavailable: boolean };

const isAbortError = (err: unknown) => (err as Error)?.name === 'AbortError';

/** Signs a DMS-native account in against DMS only. */
async function loginToDms(cleanId: string, password: string, signal: AbortSignal): Promise<CompanionLoginOutcome> {
  let unavailable = false;
  for (const candidate of getBackendCandidates('dms')) {
    try {
      const dmsRes = await fetch(`${candidate}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: cleanId,
          username: cleanId,
          identifier: cleanId,
          password,
        }),
        signal,
      });

      if (dmsRes.status >= 500) {
        unavailable = true;
        continue;
      }

      const rawDms = await dmsRes.json().catch(() => null);

      if (dmsRes.ok && rawDms?.token) {
        let role = rawDms.role;
        let name = rawDms.name;
        const claims = parseJwtPayload(rawDms.token);
        if (claims) {
          role = role || claims['http://schemas.microsoft.com/ws/2008/06/identity/claims/role'] || claims.role;
          name = name || claims['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name'] || claims.name;
        }

        // Fetch full user profile from DMS to resolve canonical name and role
        let employeeName = name || cleanId;
        let userRole = role || 'ADMIN';

        try {
          const profileRes = await fetch(`${candidate}/api/auth/profile`, {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${rawDms.token}`,
            },
            signal,
          });
          if (profileRes.ok) {
            const profileBody = await profileRes.json().catch(() => null);
            if (profileBody) {
              employeeName = profileBody.name || employeeName;
              userRole = profileBody.role || userRole;
            }
          }
        } catch (profileErr) {
          if (isAbortError(profileErr)) throw profileErr;
          console.warn('Could not probe DMS profile:', profileErr);
        }

        // DMS-native accounts are scoped to DMS only (DMS's own role/systemAccess describe DMS
        // modules, not STARS or FOMS access), except root superadmin '0000'.
        return {
          kind: 'session',
          session: {
            authToken: rawDms.token,
            refreshToken: rawDms.refreshToken || '',
            userRole,
            employeeId: cleanId,
            employeeName,
            allowedSystems: isSuperAdmin(cleanId) ? ['STARS', 'DMS', 'FOMS'] : ['DMS'],
            systemTokens: {
              dms: { token: rawDms.token, refreshToken: rawDms.refreshToken || '', role: userRole },
            },
          },
        };
      }
      if (rawDms?.message) {
        return { kind: 'failure', reason: rawDms.message, unavailable: false };
      }
    } catch (err: unknown) {
      if (isAbortError(err)) throw err;
      unavailable = true;
      console.warn(`DMS auth error on ${candidate}:`, err);
    }
  }
  return { kind: 'failure', reason: GENERIC_LOGIN_FAILURE, unavailable };
}

/** Signs a FOMS-native account in against FOMS only. */
async function loginToFoms(cleanId: string, password: string, signal: AbortSignal): Promise<CompanionLoginOutcome> {
  let unavailable = false;
  for (const candidate of getBackendCandidates('foms')) {
    try {
      const fomsRes = await fetch(`${candidate}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: cleanId,
          employeeNumber: cleanId,
          username: cleanId,
          identifier: cleanId,
          password,
        }),
        signal,
      });

      if (fomsRes.status >= 500) {
        unavailable = true;
        continue;
      }

      const rawFoms = await fomsRes.json().catch(() => null);
      const fomsData = rawFoms?.data || rawFoms;
      const token = fomsData?.accessToken || fomsData?.tokens?.accessToken;

      if (fomsRes.ok && token) {
        const user = fomsData.user || fomsData.profile || {};
        const refreshToken = fomsData.refreshToken || fomsData.tokens?.refreshToken || '';
        const role = user.role || 'Accountant';
        return {
          kind: 'session',
          session: {
            authToken: token,
            refreshToken,
            userRole: role,
            employeeId: user.employeeId || cleanId,
            employeeName: user.fullName || user.name || cleanId,
            allowedSystems: isSuperAdmin(cleanId) ? ['STARS', 'DMS', 'FOMS'] : ['FOMS'],
            systemTokens: { foms: { token, refreshToken, role } },
          },
        };
      }
      if (rawFoms?.message || rawFoms?.error) {
        return { kind: 'failure', reason: rawFoms.message || rawFoms.error, unavailable: false };
      }
    } catch (err: unknown) {
      if (isAbortError(err)) throw err;
      unavailable = true;
      console.warn(`FOMS auth error on ${candidate}:`, err);
    }
  }
  return { kind: 'failure', reason: GENERIC_LOGIN_FAILURE, unavailable };
}

export default function LoginPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [, startTransition] = useTransition();

  const [rememberMe, setRememberMe] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem(REMEMBER_ME_KEY) === 'true';
  });

  const [employeeId, setEmployeeId] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    const idParam = params.get('id') || params.get('employeeId') || '';
    return formatIdentifierInput(idParam || getRememberedId());
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Identifier-first system discovery: which systems hold the typed ID, and who checks the password.
  const [discovery, setDiscovery] = useState<{
    identifier: string;
    options: DiscoveredSystem[];
    isFallback: boolean;
  } | null>(null);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [selectedSystem, setSelectedSystem] = useState<SystemKey | ''>('');
  // The first lookup (remembered ID or ?id=) runs at once; later ones are debounced while typing.
  const discoveryDelayRef = useRef(0);

  // Status and loading states
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [bannerAlert, setBannerAlert] = useState<{ type: 'warning' | 'success' | 'danger'; message: string } | null>(null);

  // Generic rate limit state (HTTP 429 without AUTH_LOCKED_OUT)
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  // Temporary STARS login lockout (HTTP 429 + AUTH_LOCKED_OUT), scoped to the typed Employee ID and
  // persisted in sessionStorage so a refresh keeps the countdown. The deadline is local: no polling.
  const [temporaryLockout, setTemporaryLockout] = useState<TemporaryLockout | null>(null);
  const temporarySecondsLeft = useLockoutCountdown(temporaryLockout?.deadlineMs);
  const isTemporarilyLocked = temporaryLockout !== null && temporarySecondsLeft > 0;

  // Legal modal state (Terms of Use / Privacy Statement)
  const [legalModalType, setLegalModalType] = useState<LegalDocType | null>(null);

  // In-flight request controller to cancel duplicate requests on re-submit
  const abortControllerRef = useRef<AbortController | null>(null);

  // Trigger silent Azure App Service pre-warming for backends on mount.
  // Pre-warm STARS immediately; defer companion systems (DMS/FOMS) by 1500ms to avoid saturating connection pools.
  useEffect(() => {
    prewarmBackend('stars');
    const companionTimer = setTimeout(() => {
      prewarmBackend('dms');
      prewarmBackend('foms');
    }, 1500);
    return () => clearTimeout(companionTimer);
  }, []);

  // Handle Single Logout (SLO) interception from query params
  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const hash = window.location.hash.startsWith('#') ? window.location.hash.substring(1) : window.location.hash;
    const hashParams = new URLSearchParams(hash);

    const action = searchParams.get('action') || hashParams.get('action');
    const reason = searchParams.get('reason') || hashParams.get('reason');
    const system = searchParams.get('system') || hashParams.get('system') || undefined;

    if (action === 'logout') {
      void revokeCentralSessions(getStoredAuthSession(), reason || 'logged_out', { skipSystem: system });
      clearAuthSession();
      if (reason === 'inactivity') {
        setBannerAlert({
          type: 'warning',
          message: 'Your session expired due to inactivity. Please sign in again to continue.',
        });
      } else if (reason === 'session_expired') {
        setBannerAlert({
          type: 'warning',
          message: 'Your session has expired. Please sign in again.',
        });
      } else if (reason === 'session_revoked' || reason === 'session_terminated') {
        // Signing in on another device never ends this session; a revoke only comes from an
        // explicit sign-out, password change, or account change, so keep the wording neutral.
        setBannerAlert({
          type: 'warning',
          message: 'Your session was ended. Please sign in again.',
        });
      } else {
        setBannerAlert({
          type: 'success',
          message: 'You have been securely signed out.',
        });
      }
    }
  }, [location.search]);

  // Live countdown timer for lockout
  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const interval = setInterval(() => {
      setLockoutSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          setErrorMessage(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [lockoutSeconds]);

  const applyDiscoveryResult = (identifier: string, result: SystemDiscoveryResult): InitialSystemSelection => {
    const selection = resolveInitialSystemSelection(result);
    setDiscovery({ identifier, options: selection.options, isFallback: selection.isFallback });
    setSelectedSystem(selection.selectedKey);
    return selection;
  };

  // Discover systems for the typed ID (debounced; a newer keystroke aborts the stale lookup).
  useEffect(() => {
    const delay = discoveryDelayRef.current;
    discoveryDelayRef.current = DISCOVERY_DEBOUNCE_MS;

    const identifier = normalizeDiscoveryIdentifier(employeeId);
    if (identifier.length < DISCOVERY_MIN_LENGTH) {
      setDiscovery(null);
      setSelectedSystem('');
      setIsDiscovering(false);
      return;
    }

    const controller = new AbortController();
    setIsDiscovering(true);
    const timer = setTimeout(() => {
      discoverSystemsForIdentifier(identifier, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) applyDiscoveryResult(identifier, result);
        })
        .catch(() => {
          // aborted by a newer keystroke
        })
        .finally(() => {
          if (!controller.signal.aborted) setIsDiscovering(false);
        });
    }, delay);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [employeeId]);

  const normalizedIdentifier = normalizeDiscoveryIdentifier(employeeId);
  const currentDiscovery = discovery && discovery.identifier === normalizedIdentifier ? discovery : null;

  // Restore (or drop) the temporary lockout whenever the typed Employee ID changes, so another
  // Employee ID is never blocked by this one's countdown.
  useEffect(() => {
    setTemporaryLockout(readTemporaryLockout(employeeId));
  }, [employeeId]);

  // Re-enable the form once the countdown reaches 00:00.
  useEffect(() => {
    if (!temporaryLockout || temporarySecondsLeft > 0) return;
    clearTemporaryLockout(employeeId);
    setTemporaryLockout(null);
    setErrorMessage(null);
    setBannerAlert({ type: 'success', message: 'Your temporary lockout has ended. You can sign in again.' });
  }, [temporaryLockout, temporarySecondsLeft, employeeId]);

  const applyTemporaryLockout = (cleanId: string, lockout: TemporaryLockout, reason?: string) => {
    saveTemporaryLockout(cleanId, lockout);
    saveLockoutContext({
      employeeId: cleanId,
      reason,
      lockoutEndUtc: new Date(lockout.deadlineMs).toISOString(),
      lockoutTier: lockout.tier ?? undefined,
    });
    setPassword('');
    setErrorMessage(null);
    setTemporaryLockout(lockout);
  };

  // Clears only the local countdown (after a password reset or a Manager unlock); STARS still
  // enforces the lockout server-side if it is active.
  const handleRetryAfterUnlock = () => {
    clearTemporaryLockout(employeeId);
    clearLockoutContext();
    setTemporaryLockout(null);
    setErrorMessage(null);
  };

  const goToForgotPassword = () => {
    const idQuery = employeeId.trim() ? `?id=${encodeURIComponent(employeeId.trim())}` : '';
    navigate(`/forgot-password${idQuery}`);
  };

  const postLoginContext = (targetSystem?: TargetSystem): PostLoginContext => ({
    navigate,
    startTransition,
    rememberMe,
    targetSystem,
  });

  const goToLockedAccount = (cleanId: string, reason: string) => {
    saveLockoutContext({ employeeId: cleanId, reason });
    navigate(`/locked-account?id=${encodeURIComponent(cleanId)}`, {
      state: { employeeId: cleanId, reason },
      replace: true,
    });
  };

  /**
   * Authenticates strictly through STARS (MFA, trusted device, lockout, onboarding and privacy all
   * apply). A STARS rejection is final: DMS and FOMS are never tried with this password.
   */
  const signInWithStars = async (cleanId: string, targetSystem: TargetSystem, abortController: AbortController) => {
    let failureReason = GENERIC_LOGIN_FAILURE;
    let starsReached = false;

    for (const candidate of getBackendCandidates('stars')) {
      try {
        // Same-origin /api/stars is retried once on a transient 502/503/504 or network error before
        // falling over to the cross-origin URL, which would drop the first-party device cookie.
        const starsRes = await fetchWithSameOriginRetry(
          candidate,
          () =>
            fetch(`${candidate}/api/Auth/login`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                identifier: cleanId,
                employeeNumber: cleanId,
                employeeId: cleanId,
                username: cleanId,
                password,
              }),
              signal: abortController.signal,
            }),
          abortController.signal
        );

        const rawStars = await starsRes.json().catch(() => null);

        if (starsRes.status === 429) {
          // Temporary STARS login lockout: inline countdown, never /locked-account.
          const temporary = parseTemporaryLockout(rawStars, parseRetryAfterSeconds(starsRes, 0) || null);
          if (temporary) {
            applyTemporaryLockout(cleanId, temporary, rawStars?.message);
            return;
          }

          const retryAfter = parseRetryAfterSeconds(starsRes, 60);
          setLockoutSeconds(retryAfter);
          setErrorMessage(
            rawStars?.message || 'Too many requests. Please wait a moment before trying again.'
          );
          return;
        }

        if (starsRes.ok && rawStars?.isSuccess) {
          const data = rawStars.data || rawStars;

          // Strictly response-driven: STARS Email OTP MFA. No session is saved and no DMS/FOMS
          // companion call is fired until /login/confirm verifies the 6-digit code.
          if (data.requiresMfa === true && data.mfaChallengeId && data.mfaChallengeToken) {
            clearLockoutContext();
            const remainingSeconds =
              typeof data.remainingSeconds === 'number'
                ? Math.max(0, data.remainingSeconds)
                : data.mfaExpiresAt
                  ? Math.max(0, Math.ceil((new Date(data.mfaExpiresAt).getTime() - Date.now()) / 1000))
                  : MFA_DEFAULT_LIFETIME_SECONDS;

            setPendingMfaChallenge({
              mfaChallengeId: String(data.mfaChallengeId),
              mfaChallengeToken: String(data.mfaChallengeToken),
              maskedEmail: data.maskedEmail || 'your registered email',
              availableMfaMethods:
                Array.isArray(data.availableMfaMethods) && data.availableMfaMethods.includes('totp')
                  ? ['totp', 'email']
                  : ['email'],
              // Older STARS builds email the code at login and omit this flag.
              emailCodeSent: data.emailCodeSent !== false,
              expiresAt: data.mfaExpiresAt || '',
              remainingSeconds,
              resendCooldownSeconds:
                typeof data.resendCooldownSeconds === 'number'
                  ? Math.max(0, data.resendCooldownSeconds)
                  : MFA_DEFAULT_RESEND_COOLDOWN_SECONDS,
              mfaBaseUrl: candidate,
              sameOriginProxy: isSameOriginProxy(candidate),
              cleanId,
              rememberMe,
              password,
              issuedAtMs: Date.now(),
              targetSystem,
            });
            setPassword('');
            navigate('/login/confirm', { state: { mfaChallengeId: String(data.mfaChallengeId) } });
            return;
          }

          // A pending-MFA response carries no tokens and default profile flags; it must never
          // fall through to session handling (that would misroute to /onboarding).
          if (data.requiresMfa === true) {
            setErrorMessage('Unable to start verification. Please try signing in again.');
            return;
          }

          await completeStarsLogin(data, candidate, cleanId, password, abortController, postLoginContext(targetSystem));
          return;
        } else if (rawStars?.message) {
          // A temporary lockout body that reached a non-429 status (e.g. via a proxy) stays inline too.
          const temporary = parseTemporaryLockout(rawStars, null);
          if (temporary) {
            applyTemporaryLockout(cleanId, temporary, rawStars.message);
            return;
          }
          starsReached = true;
          failureReason = rawStars.message;
          break;
        }
      } catch (err: unknown) {
        if (isAbortError(err)) throw err;
        console.warn(`STARS auth error on ${candidate}:`, err);
      }
    }

    if (!starsReached) {
      setErrorMessage(`${SYSTEM_DISPLAY_NAMES.STARS} is temporarily unavailable. Please try again in a moment.`);
      return;
    }

    // Deactivated, archived, on-leave or permanently locked STARS accounts go to /locked-account.
    if (isTerminalAccountState(failureReason)) {
      goToLockedAccount(cleanId, failureReason);
      return;
    }

    setErrorMessage(failureReason);
  };

  /** Authenticates a DMS-only or FOMS-only account strictly against that system. */
  const signInWithCompanion = async (provider: 'DMS' | 'FOMS', cleanId: string, signal: AbortSignal) => {
    const outcome =
      provider === 'DMS' ? await loginToDms(cleanId, password, signal) : await loginToFoms(cleanId, password, signal);

    if (outcome.kind === 'session') {
      finalizeAuthenticatedSession(outcome.session, cleanId, true, true, null, postLoginContext());
      return;
    }

    if (isTerminalAccountState(outcome.reason)) {
      goToLockedAccount(cleanId, outcome.reason);
      return;
    }

    setErrorMessage(
      outcome.unavailable
        ? `${SYSTEM_DISPLAY_NAMES[provider]} is temporarily unavailable. Please try again in a moment.`
        : outcome.reason
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isTemporarilyLocked) return;
    setErrorMessage(null);
    setBannerAlert(null);

    const cleanId = employeeId.trim();
    if (!cleanId) {
      setErrorMessage('Please enter your Employee ID.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    // Cancel any previous pending request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    setIsSubmitting(true);

    try {
      // Submitted before the debounced lookup finished: discover once now.
      let options = currentDiscovery?.options;
      let chosenKey = selectedSystem;
      if (!currentDiscovery) {
        const result = await discoverSystemsForIdentifier(cleanId, abortController.signal);
        const selection = applyDiscoveryResult(normalizeDiscoveryIdentifier(cleanId), result);
        options = selection.options;
        chosenKey = selection.selectedKey;
      }

      if (!options || options.length === 0) {
        setErrorMessage(GENERIC_LOGIN_FAILURE);
        return;
      }

      const chosen = options.find((option) => option.key === chosenKey);
      if (!chosen) {
        setErrorMessage('Please select the system you want to sign in to.');
        return;
      }

      // The password goes only to the system that owns it for the chosen option.
      const provider = resolveAuthProvider(chosen);
      if (provider === 'STARS') {
        await signInWithStars(cleanId, chosen.key.toLowerCase() as TargetSystem, abortController);
      } else {
        await signInWithCompanion(provider, cleanId, abortController.signal);
      }
    } catch (err: unknown) {
      if (isAbortError(err)) return;
      console.error('Login error:', err);
      setErrorMessage('Unable to connect to authentication servers. Please verify your internet connection.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <AuthHeroLayout>
        <div className="card-header">
          <h1 className="card-title login-hero-title">
            Welcome <span className="login-hero-title-accent">Back</span>
          </h1>
          <p className="card-subtitle login-hero-subtitle">
            Sign in with your <strong>Speedex</strong> employee credentials to continue.
          </p>
        </div>

        {/* Unified Alert Banner Slot (Replaces instead of stacking) */}
        {lockoutSeconds > 0 ? (
          <div className="alert-banner warning">
            <RefreshCw size={18} className="spinner" />
            <div>
              <strong>Rate Limit Active:</strong> Please wait {lockoutSeconds} seconds before submitting your next attempt.
            </div>
          </div>
        ) : isTemporarilyLocked && temporaryLockout ? (
          <div className="alert-banner warning login-lockout-banner" role="alert" aria-live="polite">
            <Clock size={18} />
            <div>
              <strong>
                Account temporarily locked
                {temporaryLockout.durationMinutes ? ` (${temporaryLockout.durationMinutes} min cooldown)` : ''}.
              </strong>{' '}
              Too many failed sign-in attempts. You can try again in{' '}
              <strong className="login-lockout-countdown">{formatCountdown(temporarySecondsLeft)}</strong>.
              <div className="login-lockout-actions">
                <button type="button" className="login-lockout-link" onClick={goToForgotPassword}>
                  Forgot password?
                </button>
                <span className="login-lockout-hint">Resetting your password unlocks your account right away.</span>
                <button type="button" className="login-lockout-link" onClick={handleRetryAfterUnlock}>
                  Already unlocked? Try again
                </button>
              </div>
            </div>
          </div>
        ) : errorMessage ? (
          <div className="alert-banner danger">
            <AlertTriangle size={18} />
            <div>{errorMessage}</div>
          </div>
        ) : bannerAlert ? (
          <div className={`alert-banner ${bannerAlert.type}`}>
            {bannerAlert.type === 'warning' && <AlertTriangle size={18} />}
            {bannerAlert.type === 'success' && <CheckCircle size={18} />}
            <div>{bannerAlert.message}</div>
          </div>
        ) : null}

        <form className="login-form" onSubmit={handleSubmit} noValidate>
          {/* Employee ID */}
          <div className="field-group">
            <label htmlFor="employee-id" className="field-label">
              Employee ID <span className="login-req-star">*</span>
            </label>
            <div className="field-wrapper">
              <span className="field-icon">
                <User size={17} />
              </span>
              <input
                id="employee-id"
                type="text"
                className="field-input"
                placeholder="Enter your Employee ID (e.g. EMP-001)"
                value={employeeId}
                onChange={(e) => {
                  // Employee IDs are uppercased as typed or pasted, even with Caps Lock off; emails are left as typed.
                  setEmployeeId(formatIdentifierInput(e.target.value));
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting || lockoutSeconds > 0}
                autoComplete="username"
                autoCapitalize="characters"
                spellCheck={false}
                required
              />
            </div>
            {isDiscovering && !currentDiscovery && (
              <p className="login-field-hint" aria-live="polite">
                Checking which systems use this ID...
              </p>
            )}
          </div>

          {/* System (shown once the Employee ID matches at least one system) */}
          {currentDiscovery && currentDiscovery.options.length > 0 && (
            <div className="field-group">
              <label htmlFor="system-select" className="field-label">
                System <span className="login-req-star">*</span>
              </label>
              <div className="field-wrapper login-system-wrapper">
                <span className="field-icon">
                  <Layers size={17} />
                </span>
                <select
                  id="system-select"
                  className="field-input login-system-select"
                  value={selectedSystem}
                  onChange={(e) => {
                    setSelectedSystem(e.target.value as SystemKey | '');
                    if (errorMessage) setErrorMessage(null);
                  }}
                  disabled={isSubmitting || lockoutSeconds > 0 || isTemporarilyLocked}
                  aria-describedby={currentDiscovery.isFallback ? 'system-select-hint' : undefined}
                  required
                >
                  {currentDiscovery.options.length > 1 && (
                    <option value="" disabled>
                      Select a system...
                    </option>
                  )}
                  {currentDiscovery.options.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.fullName}
                    </option>
                  ))}
                </select>
                <span className="login-system-chevron" aria-hidden="true">
                  <ChevronDown size={16} />
                </span>
              </div>
              {currentDiscovery.isFallback && (
                <p id="system-select-hint" className="login-field-hint">
                  We could not confirm which systems use this ID right now. Choose the system you want to sign in to.
                </p>
              )}
            </div>
          )}

          {/* Password */}
          <div className="field-group">
            <label htmlFor="password-input" className="field-label">
              Password <span className="login-req-star">*</span>
            </label>
            <div className="field-wrapper">
              <span className="field-icon">
                <Lock size={17} />
              </span>
              <input
                id="password-input"
                type={showPassword ? 'text' : 'password'}
                className="field-input"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting || lockoutSeconds > 0 || isTemporarilyLocked}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="toggle-pw"
                onClick={() => setShowPassword(!showPassword)}
                tabIndex={-1}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>

          {/* Remember Me and Forgot Password Form Options */}
          <div className="login-form-options">
            <label className="remember-me-label">
              <input
                type="checkbox"
                className="remember-me-checkbox"
                checked={rememberMe}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRememberMe(checked);
                  if (!checked) {
                    localStorage.removeItem(REMEMBER_ME_KEY);
                    localStorage.removeItem(REMEMBERED_ID_KEY);
                  }
                }}
                disabled={isSubmitting || lockoutSeconds > 0}
              />
              <span>Remember Employee ID</span>
            </label>
            <button
              type="button"
              className="forgot-password-link"
              onClick={goToForgotPassword}
              disabled={isSubmitting}
            >
              Forgot password?
            </button>
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            className="submit-btn login-hero-submit"
            disabled={isSubmitting || lockoutSeconds > 0 || isTemporarilyLocked}
          >
            {isSubmitting ? (
              <>
                <Loader2 size={18} className="spinner" />
                <span>Authenticating...</span>
              </>
            ) : lockoutSeconds > 0 ? (
              <span>Locked ({lockoutSeconds}s)</span>
            ) : isTemporarilyLocked ? (
              <span>Locked ({formatCountdown(temporarySecondsLeft)})</span>
            ) : (
              <>
                <span>Sign In to Speedex</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </form>

        {/* Legal Notice / Terms & Privacy Links */}
        <div className="login-legal-divider" aria-hidden="true">
          <span />
        </div>
        <div className="login-legal-notice">
          <span>By signing in, you understand and agree to the Speedex</span>{' '}
          <button
            type="button"
            className="legal-notice-btn"
            onClick={() => setLegalModalType('terms')}
          >
            Terms of Use
          </button>
          {' '}and{' '}
          <button
            type="button"
            className="legal-notice-btn"
            onClick={() => setLegalModalType('privacy')}
          >
            Privacy Statement
          </button>
          .
        </div>
      </AuthHeroLayout>

      {/* ── LEGAL DOCUMENT MODAL (Terms of Use / Privacy Statement) ── */}
      <LegalDocumentModal
        isOpen={legalModalType !== null}
        type={legalModalType || 'terms'}
        onClose={() => setLegalModalType(null)}
        onSwitchType={(type) => setLegalModalType(type)}
      />
    </>
  );
}
