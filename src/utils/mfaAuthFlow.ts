/**
 * Shared post-authentication flow for the Unified Login (/login) and the
 * STARS Email OTP confirmation page (/login/confirm).
 *
 * - completeStarsLogin: runs companion DMS/FOMS auth (only after STARS issued a
 *   real JWT, i.e. after MFA verification), builds the session and routes.
 * - finalizeAuthenticatedSession: persists the session and routes to
 *   onboarding, privacy notice, a single-system dashboard or /portal.
 * - Pending MFA challenge store: in-memory only. The transient password needed
 *   for companion auth never touches router history, sessionStorage or
 *   localStorage, so a page refresh drops it and /login/confirm sends the user
 *   back to /login.
 */
import type { NavigateFunction } from 'react-router-dom';
import {
  saveAuthSession,
  extractContactNumber,
  normalizePhMobile,
  parseJwtPayload,
  redirectToSubsystem,
  getPrimarySubsystem,
  isSuperAdmin,
  type AuthSession,
} from './auth';
import { clearLockoutContext } from './rateLimiter';
import { getBackendCandidates } from './loadBalancer';

export const REMEMBER_ME_KEY = 'speedex_remember_me';
export const REMEMBERED_ID_KEY = 'speedex_remembered_employee_id';

export const MFA_OTP_LENGTH = 6;
export const MFA_DEFAULT_LIFETIME_SECONDS = 300;
export const MFA_DEFAULT_RESEND_COOLDOWN_SECONDS = 60;

/** MFA error codes that end the challenge: the user must sign in again. */
export const MFA_TERMINAL_CODES = new Set([
  'MFA_LOCKED',
  'MFA_CHALLENGE_INVALID',
  'MFA_CODE_ALREADY_USED',
  'MFA_CHALLENGE_CANCELLED',
]);

export type TargetSystem = 'stars' | 'dms' | 'foms';

export interface PostLoginContext {
  navigate: NavigateFunction;
  startTransition: (callback: () => void) => void;
  rememberMe: boolean;
  /**
   * System picked on the Unified Login. When the account is allowed into it, only that system's
   * companion token is fetched and the user lands there directly (skipping /portal). The session
   * keeps every allowed system, so /portal still lists them all on return.
   */
  targetSystem?: TargetSystem;
}

export type MfaMethod = 'totp' | 'email';

export interface PendingMfaChallenge {
  mfaChallengeId: string;
  mfaChallengeToken: string;
  maskedEmail: string;
  /** Methods STARS allows for this challenge (only returned after the password check). */
  availableMfaMethods: MfaMethod[];
  /** False until POST /api/Auth/mfa/send-email dispatches the Email OTP. */
  emailCodeSent: boolean;
  expiresAt: string;
  remainingSeconds: number;
  resendCooldownSeconds: number;
  mfaBaseUrl: string;
  /**
   * True when the challenge was issued through the same-origin proxy (`/api/stars`), so the
   * first-party `__Host-stars_mfa_device` cookie can be stored and sent. Defaults to
   * `mfaBaseUrl.startsWith('/')` when omitted.
   */
  sameOriginProxy?: boolean;
  cleanId: string;
  rememberMe: boolean;
  /** Transient password for post-MFA companion DMS/FOMS auth. Memory only. */
  password: string;
  /** Date.now() when the challenge was issued, to derive live countdowns. */
  issuedAtMs: number;
  /** System picked on the Unified Login, applied after verification. */
  targetSystem?: TargetSystem;
}

/** The target system when the account may enter it, else undefined (falls back to normal routing). */
export function resolveAllowedTarget(
  targetSystem: TargetSystem | undefined,
  allowedSystems: string[] | undefined,
  cleanId: string
): TargetSystem | undefined {
  if (!targetSystem) return undefined;
  if (isSuperAdmin(cleanId)) return targetSystem;
  const allowed = (allowedSystems || []).map((s) => s.trim().toUpperCase());
  return allowed.includes(targetSystem.toUpperCase()) ? targetSystem : undefined;
}

/** Same-origin STARS proxy prefix; the only route where the first-party trusted-device cookie persists. */
export const STARS_SAME_ORIGIN_PROXY = '/api/stars';
export const SAME_ORIGIN_RETRY_DELAY_MS = 400;
const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

export function isSameOriginProxy(baseUrl: string): boolean {
  return baseUrl.startsWith('/');
}

export function isSameOriginChallenge(challenge: Pick<PendingMfaChallenge, 'mfaBaseUrl' | 'sameOriginProxy'>): boolean {
  return challenge.sameOriginProxy ?? isSameOriginProxy(challenge.mfaBaseUrl);
}

/**
 * Runs `attempt` against a base URL. For the same-origin proxy only, a transient gateway status
 * (502/503/504) or a network error is retried once after a short backoff, so an Azure cold start
 * does not push the request cross-origin (where the first-party trusted-device cookie is not sent).
 * Aborts are never retried. Cross-origin bases are attempted exactly once.
 */
export async function fetchWithSameOriginRetry(
  baseUrl: string,
  attempt: () => Promise<Response>,
  signal?: AbortSignal,
  delayMs: number = SAME_ORIGIN_RETRY_DELAY_MS
): Promise<Response> {
  if (!isSameOriginProxy(baseUrl)) return attempt();

  let first: Response;
  try {
    first = await attempt();
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return attempt();
  }
  if (!TRANSIENT_GATEWAY_STATUSES.has(first.status)) return first;

  await new Promise((resolve) => setTimeout(resolve, delayMs));
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return attempt();
}

let pendingMfaChallenge: PendingMfaChallenge | null = null;

export function setPendingMfaChallenge(challenge: PendingMfaChallenge): void {
  pendingMfaChallenge = challenge;
}

export function getPendingMfaChallenge(): PendingMfaChallenge | null {
  return pendingMfaChallenge;
}

export function clearPendingMfaChallenge(): void {
  if (pendingMfaChallenge) pendingMfaChallenge.password = '';
  pendingMfaChallenge = null;
}

/** Best-effort cancel of a pending STARS MFA challenge (survives page unload). */
export function sendMfaCancelBeacon(challenge: Pick<PendingMfaChallenge, 'mfaBaseUrl' | 'mfaChallengeId' | 'mfaChallengeToken'>): void {
  try {
    fetch(`${challenge.mfaBaseUrl}/api/Auth/mfa/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challengeId: challenge.mfaChallengeId,
        challengeToken: challenge.mfaChallengeToken,
      }),
      keepalive: true,
    }).catch(() => {
      // best-effort cancel notification
    });
  } catch {
    // ignore
  }
}

export function finalizeAuthenticatedSession(
  sessionPayload: AuthSession,
  cleanId: string,
  isPasswordChanged: boolean | undefined,
  hasAcceptedTerms: boolean | undefined,
  profileData: Record<string, any> | null,
  ctx: PostLoginContext
): void {
  const { navigate, startTransition, rememberMe } = ctx;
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

  // System picked at login: enter it directly. allowedSystems is saved intact for /portal.
  const target = resolveAllowedTarget(ctx.targetSystem, sessionPayload.allowedSystems, cleanId);
  if (target) {
    redirectToSubsystem(target, sessionPayload);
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
}

/**
 * Completes a STARS login once STARS has issued a real JWT (after MFA verify,
 * or directly when MFA is disabled on the backend).
 */
export async function completeStarsLogin(
  data: Record<string, any>,
  starsCandidate: string,
  cleanId: string,
  loginPassword: string,
  abortController: AbortController,
  ctx: PostLoginContext
): Promise<void> {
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

  // Companion Authentication: Execute authorized DMS/FOMS auth concurrently with bounded timeout.
  // With a system picked at login, only that system's token is needed now; DMS/FOMS exchange the
  // STARS token through sso-exchange if the user later switches systems from /portal.
  const target = resolveAllowedTarget(ctx.targetSystem, allowedList, cleanId);
  const needsCompanion = (system: 'DMS' | 'FOMS') =>
    allowedList.includes(system) && (!target || target === system.toLowerCase());

  const companionTasks: Array<Promise<void>> = [];
  if (needsCompanion('DMS')) {
    companionTasks.push(
      authenticateCompanionDms().then((res) => {
        if (res) systemTokens.dms = res;
      })
    );
  }
  if (needsCompanion('FOMS')) {
    companionTasks.push(
      authenticateCompanionFoms().then((res) => {
        if (res) systemTokens.foms = res;
      })
    );
  }
  if (companionTasks.length > 0) {
    await Promise.allSettled(companionTasks);
  }

  if (abortController.signal.aborted) return;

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
    profileData,
    ctx
  );
}
