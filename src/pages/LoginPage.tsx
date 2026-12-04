import React, { useState, useEffect, useRef, useTransition } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Lock,
  User,
  ArrowRight,
  ArrowLeft,
  AlertTriangle,
  CheckCircle,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  ShieldCheck,
  FileText,
} from 'lucide-react';
import {
  clearAuthSession,
  getStoredAuthSession,
  revokeCentralSessions,
  saveAuthSession,
  extractContactNumber,
  normalizePhMobile,
  parseJwtPayload,
  redirectToSubsystem,
  getPrimarySubsystem,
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
} from '../utils/rateLimiter';
import { prewarmBackend, getActiveBackendUrl, getBackendCandidates } from '../utils/loadBalancer';
import LegalDocumentModal, { type LegalDocType } from '../components/LegalDocumentModal';
import AuthHeroLayout from '../components/AuthHeroLayout';
import './LoginPage.css';

const REMEMBER_ME_KEY = 'speedex_remember_me';
const REMEMBERED_ID_KEY = 'speedex_remembered_employee_id';
const APPROVAL_POLL_INTERVAL_MS = 2000;

interface PendingApprovalState {
  requestId: string;
  approvalToken: string;
  expiresAt: string;
  remainingSeconds: number;
  approvalBaseUrl: string;
  cleanId: string;
}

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

  // Rate limit lockout state
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  // Legal modal state (Terms of Use / Privacy Statement)
  const [legalModalType, setLegalModalType] = useState<LegalDocType | null>(null);

  // In-flight request controller to cancel duplicate requests on re-submit
  const abortControllerRef = useRef<AbortController | null>(null);

  // Device approval waiting state (response-driven opt-in only)
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [isCancellingApproval, setIsCancellingApproval] = useState(false);
  const pendingPasswordRef = useRef<string>('');
  const approvalCompletedRef = useRef<boolean>(false);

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
      } else if (reason === 'session_revoked') {
        setBannerAlert({
          type: 'warning',
          message: 'This session was revoked from another device. Please sign in again.',
        });
      } else if (reason === 'session_terminated') {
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

  const finalizeAuthenticatedSession = (
    sessionPayload: AuthSession,
    cleanId: string,
    isPasswordChanged: boolean | undefined,
    hasAcceptedTerms: boolean | undefined,
    profileData: Record<string, any> | null
  ) => {
    clearLockoutContext();
    if (rememberMe) {
      localStorage.setItem(REMEMBER_ME_KEY, 'true');
      localStorage.setItem(REMEMBERED_ID_KEY, cleanId);
    } else {
      localStorage.removeItem(REMEMBER_ME_KEY);
      localStorage.removeItem(REMEMBERED_ID_KEY);
    }

    saveAuthSession(sessionPayload);

    // Check if Onboarding is required (temporary password not yet changed)
    if (isPasswordChanged === false && !isSuperAdmin(cleanId)) {
      if (profileData) {
        try {
          sessionStorage.setItem('onboarding_profile', JSON.stringify(profileData));
        } catch {
          // ignore
        }
      }
      startTransition(() => {
        const contactQuery = profileData?.contactNumber ? `&contactNumber=${encodeURIComponent(profileData.contactNumber)}` : '';
        const firstQuery = profileData?.firstName ? `&firstName=${encodeURIComponent(profileData.firstName)}` : '';
        const lastQuery = profileData?.lastName ? `&lastName=${encodeURIComponent(profileData.lastName)}` : '';
        navigate(`/onboarding?employeeId=${encodeURIComponent(cleanId)}${contactQuery}${firstQuery}${lastQuery}`, {
          state: { profile: profileData },
        });
      });
      return;
    }

    // Check if Privacy Agreement is required
    if (hasAcceptedTerms === false) {
      startTransition(() => {
        navigate(`/privacy-notice?employeeId=${encodeURIComponent(cleanId)}`);
      });
      return;
    }

    // Check single-system vs multi-system access
    const singleSubsystem = getPrimarySubsystem(sessionPayload);
    if (singleSubsystem && !isSuperAdmin(cleanId)) {
      // Account has authorization for strictly ONE system: bypass the portal and enter dashboard immediately
      redirectToSubsystem(singleSubsystem, sessionPayload);
      return;
    }

    // Fully onboarded multi-system user (or superadmin 0000): Navigate to Central Landing Page (/portal)
    startTransition(() => {
      navigate('/portal');
    });
  };

  const completeStarsLogin = async (
    data: Record<string, any>,
    starsCandidate: string,
    cleanId: string,
    loginPassword: string,
    abortController: AbortController
  ) => {
    const isPasswordChanged: boolean | undefined = data.isPasswordChanged;
    const hasAcceptedTerms: boolean | undefined = data.hasAcceptedTerms;

    // Parse allowed systems
    let allowedList: string[] = ['STARS'];
    if (isSuperAdmin(cleanId)) {
      allowedList = ['STARS', 'DMS', 'FOMS'];
    } else if (data.allowedSystems) {
      allowedList = data.allowedSystems
        .split(',')
        .map((s: string) => s.trim().toUpperCase())
        .filter(Boolean);
    }

    let contact = extractContactNumber(data);
    let firstName = data.firstName || '';
    let middleName = data.middleName || '';
    let lastName = data.lastName || '';
    let suffix = data.suffix || '';
    let fullName = data.fullName || data.userName || '';

    // Only probe /api/Auth/me during onboarding (isPasswordChanged === false) when profile fields are missing
    const authToken = data.accessToken || data.token;
    if (data.isPasswordChanged === false && (!contact || !firstName || !lastName) && authToken) {
      try {
        const meRes = await fetch(`${starsCandidate}/api/Auth/me`, {
          signal: abortController.signal,
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        });
        if (meRes.ok) {
          const meRaw = await meRes.json();
          const meData = meRaw?.data || meRaw;
          if (meData) {
            contact = contact || extractContactNumber(meData);
            firstName = firstName || meData.firstName || '';
            middleName = middleName || meData.middleName || '';
            lastName = lastName || meData.lastName || '';
            suffix = suffix || meData.suffix || '';
            fullName = fullName || meData.fullName || `${firstName} ${lastName}`.trim();
          }
        }
      } catch (e) {
        console.warn('Could not probe /api/Auth/me for STARS user:', e);
      }
    }

    const normalizedContact = normalizePhMobile(
      contact || data.contactNumber || data.mobileNumber || data.phoneNumber || data.phone || ''
    );

    const profileData: Record<string, any> = {
      firstName,
      middleName,
      lastName,
      suffix,
      contactNumber: normalizedContact,
      employeeId: cleanId,
      fullName: fullName || cleanId,
    };

    const systemTokens: NonNullable<AuthSession['systemTokens']> = {};
    if (allowedList.includes('STARS') || isSuperAdmin(cleanId)) {
      systemTokens.stars = {
        token: authToken || '',
        refreshToken: data.refreshToken || '',
        role: data.role || 'Staff',
      };
    }

    // DMS/FOMS sso-exchange calls STARS /api/Auth/me server-side (up to 10s), so 4s was too tight.
    const COMPANION_AUTH_TIMEOUT_MS = 8000;
    // Fail over to the next backend candidate only on network/timeout/5xx. Any 2xx/4xx is a
    // definitive answer from a reachable backend; retrying only burns its auth rate limit.
    const isDefinitiveResponse = (res: Response | null): boolean => !!res && res.status < 500;

    const fetchWithTimeout = async (url: string, init: RequestInit): Promise<Response> => {
      const timeoutController = new AbortController();
      const onParentAbort = () => timeoutController.abort();
      abortController.signal.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => timeoutController.abort(), COMPANION_AUTH_TIMEOUT_MS);
      try {
        return await fetch(url, { ...init, signal: timeoutController.signal });
      } finally {
        clearTimeout(timer);
        abortController.signal.removeEventListener('abort', onParentAbort);
      }
    };

    const authenticateCompanionDms = async () => {
      const dmsCandidates = getBackendCandidates('dms');
      for (const dmsCandidate of dmsCandidates) {
        let lastResponse: Response | null = null;
        try {
          const dmsRes = await fetchWithTimeout(`${dmsCandidate}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              employeeId: cleanId,
              username: cleanId,
              identifier: cleanId,
              password: loginPassword,
            }),
          });
          lastResponse = dmsRes;
          const rawDms = await dmsRes.json().catch(() => null);
          let dmsToken = rawDms?.token;
          let dmsRefreshToken = rawDms?.refreshToken || '';
          let dmsRole = rawDms?.role;

          if (!dmsToken && authToken) {
            try {
              const ssoRes = await fetchWithTimeout(`${dmsCandidate}/api/auth/sso-exchange`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken }),
              });
              lastResponse = ssoRes;
              const ssoData = await ssoRes.json().catch(() => null);
              if (ssoData?.token) {
                dmsToken = ssoData.token;
                dmsRefreshToken = ssoData.refreshToken || '';
                dmsRole = ssoData.role;
              }
            } catch {
              lastResponse = null; // exchange unreachable/timed out: allow failover
            }
          }

          if (dmsToken) {
            const claims = parseJwtPayload(dmsToken);
            if (claims) {
              dmsRole = dmsRole || claims['http://schemas.microsoft.com/ws/2008/06/identity/claims/role'] || claims.role;
            }
            return {
              token: dmsToken,
              refreshToken: dmsRefreshToken,
              role: dmsRole,
            };
          }
          if (isDefinitiveResponse(lastResponse)) return null;
        } catch (dmsErr) {
          console.warn('Could not authenticate simultaneously with DMS:', dmsErr);
          if (isDefinitiveResponse(lastResponse)) return null;
        }
      }
      return null;
    };

    const authenticateCompanionFoms = async () => {
      const fomsCandidates = getBackendCandidates('foms');
      for (const fomsCandidate of fomsCandidates) {
        let lastResponse: Response | null = null;
        try {
          const fomsRes = await fetchWithTimeout(`${fomsCandidate}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              employeeId: cleanId,
              employeeNumber: cleanId,
              username: cleanId,
              identifier: cleanId,
              password: loginPassword,
            }),
          });
          lastResponse = fomsRes;
          const rawFoms = await fomsRes.json().catch(() => null);
          const fomsData = rawFoms?.data || rawFoms;
          let fToken = fomsData?.accessToken || fomsData?.tokens?.accessToken || fomsData?.token;
          let fRefreshToken = fomsData?.refreshToken || fomsData?.tokens?.refreshToken || '';
          let fRole = fomsData?.role || fomsData?.user?.role;

          if (!fToken && authToken) {
            try {
              const ssoRes = await fetchWithTimeout(`${fomsCandidate}/api/auth/sso-exchange`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: authToken }),
              });
              lastResponse = ssoRes;
              const ssoData = await ssoRes.json().catch(() => null);
              const unwrapped = ssoData?.data || ssoData;
              if (unwrapped?.accessToken || unwrapped?.token) {
                fToken = unwrapped.accessToken || unwrapped.token;
                fRefreshToken = unwrapped.refreshToken || '';
                fRole = unwrapped.role || unwrapped.user?.role;
              }
            } catch {
              lastResponse = null; // exchange unreachable/timed out: allow failover
            }
          }

          if (fToken) {
            return {
              token: fToken,
              refreshToken: fRefreshToken,
              role: fRole,
            };
          }
          if (isDefinitiveResponse(lastResponse)) return null;
        } catch (fomsErr) {
          console.warn('Could not authenticate simultaneously with FOMS:', fomsErr);
          if (isDefinitiveResponse(lastResponse)) return null;
        }
      }
      return null;
    };

    // Companion Authentication: Execute authorized DMS/FOMS auth concurrently with bounded timeout
    const companionTasks: Array<Promise<void>> = [];
    if (allowedList.includes('DMS')) {
      companionTasks.push(
        authenticateCompanionDms().then((res) => {
          if (res) systemTokens.dms = res;
        })
      );
    }
    if (allowedList.includes('FOMS')) {
      companionTasks.push(
        authenticateCompanionFoms().then((res) => {
          if (res) systemTokens.foms = res;
        })
      );
    }
    if (companionTasks.length > 0) {
      await Promise.allSettled(companionTasks);
    }

    const sessionPayload: AuthSession = {
      authToken: authToken || '',
      refreshToken: data.refreshToken || '',
      userRole: data.role || 'Staff',
      employeeId: cleanId,
      employeeName: fullName || cleanId,
      allowedSystems: allowedList,
      contactNumber: normalizedContact,
      systemTokens,
    };

    finalizeAuthenticatedSession(
      sessionPayload,
      cleanId,
      isPasswordChanged,
      hasAcceptedTerms,
      profileData
    );
  };

  const sendCancelBeacon = (approval: PendingApprovalState) => {
    try {
      fetch(`${approval.approvalBaseUrl}/api/Auth/login-approval/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: approval.requestId,
          approvalToken: approval.approvalToken,
        }),
        keepalive: true,
      }).catch(() => {
        // best-effort cancel notification
      });
    } catch {
      // ignore
    }
  };

  const handleCancelApproval = () => {
    if (!pendingApproval || isCancellingApproval) return;
    setIsCancellingApproval(true);
    approvalCompletedRef.current = true;
    sendCancelBeacon(pendingApproval);
    pendingPasswordRef.current = '';
    setPendingApproval(null);
    setIsCancellingApproval(false);
    setBannerAlert({
      type: 'warning',
      message: 'Login verification was cancelled.',
    });
  };

  // Device approval countdown, 2000ms status polling, and pagehide/unmount cancellation
  useEffect(() => {
    if (!pendingApproval) return;

    approvalCompletedRef.current = false;
    const pollAbortController = new AbortController();
    let isDisposed = false;

    const countdownInterval = setInterval(() => {
      setPendingApproval((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          remainingSeconds: Math.max(0, prev.remainingSeconds - 1),
        };
      });
    }, 1000);

    const pollStatus = async () => {
      if (isDisposed || approvalCompletedRef.current) return;
      try {
        const statusRes = await fetch(
          `${pendingApproval.approvalBaseUrl}/api/Auth/login-approval/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requestId: pendingApproval.requestId,
              approvalToken: pendingApproval.approvalToken,
            }),
            signal: pollAbortController.signal,
          }
        );

        const rawStatus = await statusRes.json().catch(() => null);
        const payload = rawStatus?.data || rawStatus;
        if (!payload || isDisposed || approvalCompletedRef.current) return;

        if (payload.status === 'Approved' && payload.auth) {
          approvalCompletedRef.current = true;
          clearInterval(countdownInterval);
          clearInterval(pollInterval);
          const transientPassword = pendingPasswordRef.current;
          pendingPasswordRef.current = '';
          setPendingApproval(null);
          await completeStarsLogin(
            payload.auth,
            pendingApproval.approvalBaseUrl,
            pendingApproval.cleanId,
            transientPassword,
            pollAbortController
          );
          return;
        }

        if (payload.status === 'Denied' || payload.status === 'Expired' || payload.status === 'Cancelled') {
          approvalCompletedRef.current = true;
          clearInterval(countdownInterval);
          clearInterval(pollInterval);
          pendingPasswordRef.current = '';
          setPendingApproval(null);

          if (payload.status === 'Denied') {
            setErrorMessage(payload.message || 'Login request was denied from your active device.');
          } else if (payload.status === 'Expired') {
            setErrorMessage(payload.message || 'Login approval request expired. Please sign in again.');
          } else {
            setBannerAlert({
              type: 'warning',
              message: payload.message || 'Login verification was cancelled.',
            });
          }
          return;
        }

        if (payload.status === 'Pending' && typeof payload.remainingSeconds === 'number') {
          setPendingApproval((prev) =>
            prev ? { ...prev, remainingSeconds: Math.max(0, payload.remainingSeconds) } : null
          );
        }
      } catch (err: unknown) {
        if ((err as Error)?.name === 'AbortError') return;
        // Transient network error: keep polling until approved, cancelled, or expired
      }
    };

    const pollInterval = setInterval(pollStatus, APPROVAL_POLL_INTERVAL_MS);

    const handlePageHide = () => {
      if (!approvalCompletedRef.current) {
        approvalCompletedRef.current = true;
        sendCancelBeacon(pendingApproval);
        pendingPasswordRef.current = '';
      }
    };

    window.addEventListener('pagehide', handlePageHide);

    return () => {
      isDisposed = true;
      clearInterval(countdownInterval);
      clearInterval(pollInterval);
      pollAbortController.abort();
      window.removeEventListener('pagehide', handlePageHide);
      if (!approvalCompletedRef.current) {
        sendCancelBeacon(pendingApproval);
        pendingPasswordRef.current = '';
      }
    };
  }, [pendingApproval?.requestId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      const starsUrl = getActiveBackendUrl('stars');
      const dmsUrl = getActiveBackendUrl('dms');
      const fomsUrl = getActiveBackendUrl('foms');

      let authSuccess = false;
      let sessionPayload: AuthSession | null = null;
      let isPasswordChanged: boolean | undefined = true;
      let hasAcceptedTerms: boolean | undefined = true;
      let profileData: Record<string, any> | null = null;
      let failureReason = 'Invalid Employee ID or password.';
      let starsErrorCode: string | null = null;

      // 1. Primary Central Identity: Authenticate via STARS Backend
      const starsCandidates = getBackendCandidates('stars');
      for (const candidate of starsCandidates) {
        try {
          const starsRes = await fetch(`${candidate}/api/Auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: cleanId,
              employeeNumber: cleanId,
              employeeId: cleanId,
              username: cleanId,
              password,
            }),
            signal: abortController.signal,
          });

          const rawStars = await starsRes.json().catch(() => null);

          if (starsRes.status === 429) {
            const retryAfter = parseRetryAfterSeconds(starsRes, 60);
            setLockoutSeconds(retryAfter);
            setErrorMessage(
              rawStars?.message || 'Too many requests. Please wait a moment before trying again.'
            );
            return;
          }

          if (starsRes.ok && rawStars?.isSuccess) {
            const data = rawStars.data || rawStars;

            // Strictly optional & response-driven: only enter waiting view when backend explicitly requires approval
            if (data.requiresApproval === true && data.approvalRequestId && data.approvalToken) {
              clearLockoutContext();
              const initialRemaining =
                typeof data.remainingSeconds === 'number'
                  ? Math.max(0, data.remainingSeconds)
                  : data.approvalExpiresAt
                    ? Math.max(0, Math.ceil((new Date(data.approvalExpiresAt).getTime() - Date.now()) / 1000))
                    : 120;

              pendingPasswordRef.current = password;
              setPendingApproval({
                requestId: String(data.approvalRequestId),
                approvalToken: String(data.approvalToken),
                expiresAt: data.approvalExpiresAt || '',
                remainingSeconds: initialRemaining,
                approvalBaseUrl: candidate,
                cleanId,
              });
              return;
            }

            await completeStarsLogin(data, candidate, cleanId, password, abortController);
            return;
          } else if (rawStars?.message) {
            failureReason = rawStars.message;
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
        profileData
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
        {pendingApproval ? (
          <div className="approval-waiting-view" role="status" aria-live="polite">
            <div className="approval-badge">
              <ShieldCheck size={14} />
              <span>DEVICE VERIFICATION</span>
            </div>

            <div className="approval-spinner-box" aria-hidden="true">
              <div className="approval-spinner-ring">
                <Loader2 size={28} className="spinner" />
              </div>
            </div>

            <h1 className="card-title login-hero-title approval-title">
              Waiting for <span className="login-hero-title-accent">Confirmation</span>
            </h1>
            <p className="card-subtitle login-hero-subtitle approval-subtitle">
              Check your active signed-in device and approve this login request.
            </p>

            <div className="approval-timer-bar">
              <span>Request expires in</span>
              <strong>{pendingApproval.remainingSeconds}s</strong>
            </div>

            <button
              type="button"
              className="approval-cancel-btn"
              onClick={handleCancelApproval}
              disabled={isCancellingApproval}
            >
              <ArrowLeft size={16} />
              <span>Cancel &amp; Back to Login</span>
            </button>
          </div>
        ) : (
          <>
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
                disabled={isSubmitting || lockoutSeconds > 0}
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
              <span>Remember me</span>
            </label>
            <button
              type="button"
              className="forgot-password-link"
              onClick={() => {
                const idQuery = employeeId.trim() ? `?id=${encodeURIComponent(employeeId.trim())}` : '';
                navigate(`/forgot-password${idQuery}`);
              }}
              disabled={isSubmitting}
            >
              Forgot password?
            </button>
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            className="submit-btn login-hero-submit"
            disabled={isSubmitting || lockoutSeconds > 0}
          >
            {isSubmitting ? (
              <>
                <Loader2 size={18} className="spinner" />
                <span>Authenticating...</span>
              </>
            ) : lockoutSeconds > 0 ? (
              <span>Locked ({lockoutSeconds}s)</span>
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
          </>
        )}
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
