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
} from 'lucide-react';
import {
  clearAuthSession,
  getStoredAuthSession,
  revokeCentralSessions,
  parseJwtPayload,
  isSuperAdmin,
  type AuthSession,
} from '../utils/auth';
import {
  saveLockoutContext,
  clearLockoutContext,
  parseRetryAfterSeconds,
  isTerminalAccountState,
  isStarsAttemptWarning,
  isStarsRecognizedErrorCode,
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
} from '../utils/mfaAuthFlow';
import LegalDocumentModal, { type LegalDocType } from '../components/LegalDocumentModal';
import AuthHeroLayout from '../components/AuthHeroLayout';
import './LoginPage.css';

function getRememberedId(): string {
  if (typeof window === 'undefined') return '';
  const isRemembered = localStorage.getItem(REMEMBER_ME_KEY) === 'true';
  if (!isRemembered) return '';
  return localStorage.getItem(REMEMBERED_ID_KEY) || '';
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
    if (idParam) return idParam;
    return getRememberedId();
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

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

  const postLoginContext = (): PostLoginContext => ({ navigate, startTransition, rememberMe });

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
      let authSuccess = false;
      let sessionPayload: AuthSession | null = null;
      let isPasswordChanged: boolean | undefined = true;
      let hasAcceptedTerms: boolean | undefined = true;
      let profileData: Record<string, any> | null = null;
      let failureReason = 'Invalid Employee ID or password.';
      let starsFailureReason: string | null = null;
      let starsErrorCode: string | null = null;

      // 1. Primary Central Identity: Authenticate via STARS Backend
      const starsCandidates = getBackendCandidates('stars');
      for (const candidate of starsCandidates) {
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
            // Temporary STARS login lockout: inline countdown, never DMS/FOMS fallback, never /locked-account.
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

            await completeStarsLogin(data, candidate, cleanId, password, abortController, postLoginContext());
            return;
          } else if (rawStars?.message) {
            // A temporary lockout body that reached a non-429 status (e.g. via a proxy) stays inline too.
            const temporary = parseTemporaryLockout(rawStars, null);
            if (temporary) {
              applyTemporaryLockout(cleanId, temporary, rawStars.message);
              return;
            }
            failureReason = rawStars.message;
            starsFailureReason = rawStars.message;
            starsErrorCode = rawStars?.code || null;
            break;
          }
        } catch (err: unknown) {
          if ((err as Error)?.name === 'AbortError') return;
          console.warn(`STARS central auth check error on ${candidate}:`, err);
        }
      }

      // Check whether STARS central identity returned an explicit terminal account status
      // (deactivated, inactive, locked) or a STARS-recognized failure (remaining-attempt warning,
      // pending email verification, or missing access permissions). In those cases, fallback to
      // companion systems (DMS/FOMS) MUST NOT be attempted.
      const starsCentralTerminated = isTerminalAccountState(failureReason);
      const starsRecognizedFailure =
        starsCentralTerminated ||
        isStarsAttemptWarning(failureReason) ||
        isStarsRecognizedErrorCode(starsErrorCode) ||
        failureReason.toLowerCase().includes('pending email verification') ||
        failureReason.toLowerCase().includes('does not have access permissions');

      // 2. Fallback: Authenticate via DMS for legacy accounts not yet synced
      let dmsServerUnavailable = false;
      if (!authSuccess && !starsRecognizedFailure) {
        const dmsCandidates = getBackendCandidates('dms');
        for (const candidate of dmsCandidates) {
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
              signal: abortController.signal,
            });

            if (dmsRes.status >= 500) {
              dmsServerUnavailable = true;
              continue;
            }

            const rawDms = await dmsRes.json().catch(() => null);

            if (dmsRes.ok && rawDms?.token) {
              authSuccess = true;
              let role = rawDms.role;
              let name = rawDms.name;
              const claims = parseJwtPayload(rawDms.token);
              if (claims) {
                role = role || claims['http://schemas.microsoft.com/ws/2008/06/identity/claims/role'] || claims.role;
                name = name || claims['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name'] || claims.name;
              }

              // Fetch full user profile from DMS to resolve canonical name, role, and system access
              let employeeName = name || cleanId;
              let userRole = role || 'ADMIN';
              let systemAccess = 'All Systems';

              try {
                const profileRes = await fetch(`${candidate}/api/auth/profile`, {
                  method: 'GET',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${rawDms.token}`,
                  },
                  signal: abortController.signal,
                });
                if (profileRes.ok) {
                  const profileBody = await profileRes.json().catch(() => null);
                  if (profileBody) {
                    employeeName = profileBody.name || employeeName;
                    userRole = profileBody.role || userRole;
                    systemAccess = profileBody.systemAccess || systemAccess;
                  }
                }
              } catch (profileErr) {
                console.warn('Could not probe DMS profile:', profileErr);
              }

              // Compute allowed systems for DMS accounts
              // DMS-native accounts (such as EMP-001) are scoped exclusively to DMS,
              // unless the account is root superadmin ('0000') or was explicitly granted multi-system access in STARS.
              // Note: DMS internal role ('ADMIN') and internal systemAccess ('All Systems') refer only to DMS internal
              // feature modules (Delivery Tracker, Operations, Client Portal), NOT cross-system access to STARS or FOMS.
              const allowedList: string[] = isSuperAdmin(cleanId) ? ['STARS', 'DMS', 'FOMS'] : ['DMS'];

              sessionPayload = {
                authToken: rawDms.token,
                refreshToken: rawDms.refreshToken || '',
                userRole: userRole,
                employeeId: cleanId,
                employeeName: employeeName,
                allowedSystems: allowedList,
                systemTokens: {
                  dms: {
                    token: rawDms.token,
                    refreshToken: rawDms.refreshToken || '',
                    role: userRole,
                  },
                },
              };
              break;
            } else if (rawDms?.message) {
              failureReason = rawDms.message;
              break;
            }
          } catch (err: unknown) {
            if ((err as Error)?.name === 'AbortError') return;
            dmsServerUnavailable = true;
            console.warn(`DMS fallback auth check error on ${candidate}:`, err);
          }
        }
      }

      // 3. Fallback: Authenticate via FOMS for legacy accounts not yet synced
      // NOTE: Even if DMS returned an error for this ID, EMP-* IDs exist in both DMS and FOMS.
      // Therefore FOMS must still be evaluated unless STARS explicitly terminated or recognized the failure.
      if (!authSuccess && !starsRecognizedFailure) {
        const fomsCandidates = getBackendCandidates('foms');
        for (const candidate of fomsCandidates) {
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
              signal: abortController.signal,
            });

            const rawFoms = await fomsRes.json().catch(() => null);
            const fomsData = rawFoms?.data || rawFoms;
            const token = fomsData?.accessToken || fomsData?.tokens?.accessToken;

            if (fomsRes.ok && token) {
              authSuccess = true;
              const user = fomsData.user || fomsData.profile || {};
              sessionPayload = {
                authToken: token,
                refreshToken: fomsData.refreshToken || fomsData.tokens?.refreshToken || '',
                userRole: user.role || 'Accountant',
                employeeId: user.employeeId || cleanId,
                employeeName: user.fullName || user.name || cleanId,
                allowedSystems: isSuperAdmin(cleanId) ? ['STARS', 'DMS', 'FOMS'] : ['FOMS'],
                systemTokens: {
                  foms: {
                    token: token,
                    refreshToken: fomsData.refreshToken || fomsData.tokens?.refreshToken || '',
                    role: user.role || 'Accountant',
                  },
                },
              };
              break;
            } else if (rawFoms?.message || rawFoms?.error) {
              failureReason = rawFoms.message || rawFoms.error;
              break;
            }
          } catch (err: unknown) {
            if ((err as Error)?.name === 'AbortError') return;
            console.warn(`FOMS fallback auth check error on ${candidate}:`, err);
          }
        }
      }

      if (!authSuccess || !sessionPayload) {
        // Never let a DMS/FOMS fallback terminal status (e.g. deactivated) override a
        // non-terminal STARS failure such as invalid credentials into /locked-account.
        if (starsFailureReason && !starsCentralTerminated && isTerminalAccountState(failureReason)) {
          failureReason = starsFailureReason;
        }

        if (isTerminalAccountState(failureReason)) {
          saveLockoutContext({
            employeeId: cleanId,
            reason: failureReason,
          });
          navigate(`/locked-account?id=${encodeURIComponent(cleanId)}`, {
            state: {
              employeeId: cleanId,
              reason: failureReason,
            },
            replace: true,
          });
          return;
        }

        if (dmsServerUnavailable) {
          setErrorMessage('Delivery Management System is temporarily unavailable. Please try again in a moment.');
          return;
        }

        setErrorMessage(failureReason);
        return;
      }

      // Authentication Successful (DMS/FOMS fallback path)
      finalizeAuthenticatedSession(
        sessionPayload,
        cleanId,
        isPasswordChanged,
        hasAcceptedTerms,
        profileData,
        postLoginContext()
      );
    } catch (err: unknown) {
      if ((err as Error)?.name === 'AbortError') return;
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
                placeholder="Enter your Employee ID"
                value={employeeId}
                onChange={(e) => {
                  setEmployeeId(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={isSubmitting || lockoutSeconds > 0}
                autoComplete="username"
                required
              />
            </div>
          </div>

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
