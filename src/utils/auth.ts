import { STARS_URL, SUBSYSTEM_URLS } from '../config/env';
import { getActiveBackendUrl } from './loadBalancer';

export interface SubsystemTokenPair {
  token: string;
  refreshToken?: string;
  role?: string;
}

export interface AuthSession {
  authToken: string;
  refreshToken: string;
  userRole: string;
  employeeId: string;
  employeeName: string;
  allowedSystems?: string[];
  contactNumber?: string;
  systemTokens?: {
    stars?: SubsystemTokenPair;
    dms?: SubsystemTokenPair;
    foms?: SubsystemTokenPair;
  };
}

export const AUTH_STORAGE_KEYS = {
  AUTH_TOKEN: 'authToken',
  TOKEN: 'token',
  ACCESS_TOKEN: 'accessToken',
  REFRESH_TOKEN: 'refreshToken',
  USER_ROLE: 'userRole',
  ROLE: 'role',
  EMPLOYEE_ID: 'employeeId',
  EMPLOYEE_NAME: 'employeeName',
  ALLOWED_SYSTEMS: 'allowedSystems',
  CONTACT_NUMBER: 'contactNumber',
  SYSTEM_TOKENS: 'speedex_system_tokens',
} as const;

/**
 * Computes 1-2 letter uppercase initials for user avatars.
 */
export function getAvatarInitials(name?: string): string {
  if (!name || !name.trim()) return 'SP';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0].substring(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Normalizes any Philippine mobile phone number into standard 11-digit 09XXXXXXXXX format.
 * Handles '+639171234567', '639171234567', '9171234567', etc.
 */
export function normalizePhMobile(raw?: string | null): string {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('639') && digits.length === 12) {
    digits = '0' + digits.slice(2);
  } else if (digits.startsWith('9') && digits.length === 10) {
    digits = '0' + digits;
  }
  return digits.slice(0, 11);
}

/**
 * Checks if the given employee ID corresponds to root superadmin.
 * Canonicalizes '0000', 'EMP-000', 'EMP-0000', and variations.
 */
export function isSuperAdmin(id: string | null | undefined): boolean {
  if (!id) return false;
  const clean = id.trim().toUpperCase();
  return clean === '0000' || clean === 'EMP-000' || clean === 'EMP-0000' || clean.replace(/^EMP-0*/, '') === '';
}

/**
 * Canonicalizes an employee ID for comparison: trimmed and uppercased, with superadmin mapped to
 * '0000'. The prefix is kept, so EMP-001, MGR-001 and a legacy 001 stay different accounts.
 */
export function normalizeEmployeeId(id: string | null | undefined): string {
  if (!id) return '';
  if (isSuperAdmin(id)) return '0000';
  return id.trim().toUpperCase();
}

export type SystemKey = 'STARS' | 'DMS' | 'FOMS';

/** Full system names shown on the Unified Login system selector, in canonical order. */
export const SYSTEM_DISPLAY_NAMES: Readonly<Record<SystemKey, string>> = {
  STARS: 'Speedex Tasks Allocation and Review System',
  DMS: 'Delivery Management System',
  FOMS: 'Financial Operations Management System',
};

/**
 * Safely parses claims payload from a JWT token (handles Base64URL and UTF-8 characters).
 */
export function parseJwtPayload(token?: string | null): Record<string, any> | null {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4 !== 0) {
      base64 += '=';
    }
    const decoded = atob(base64);
    const jsonStr = decodeURIComponent(
      Array.prototype.map.call(decoded, (c: string) => {
        return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join('')
    );
    return JSON.parse(jsonStr);
  } catch {
    try {
      return JSON.parse(atob(token.split('.')[1]));
    } catch {
      return null;
    }
  }
}

/**
 * Aggressively scans an API response object for contact/mobile numbers across common field aliases.
 */
export function extractContactNumber(obj?: any): string {
  if (!obj || typeof obj !== 'object') return '';
  const rawCandidate =
    obj.contactNumber ||
    obj.contactNo ||
    obj.contact_number ||
    obj.contact_no ||
    obj.mobileNumber ||
    obj.mobileNo ||
    obj.mobile_number ||
    obj.mobile_no ||
    obj.phoneNumber ||
    obj.phoneNo ||
    obj.phone_number ||
    obj.phone_no ||
    obj.phone ||
    obj.mobile ||
    obj.cellphone ||
    obj.cellphoneNumber ||
    obj.telephone ||
    obj.tel ||
    obj.user?.contactNumber ||
    obj.user?.contactNo ||
    obj.user?.contact_number ||
    obj.user?.mobileNumber ||
    obj.user?.mobileNo ||
    obj.user?.phoneNumber ||
    obj.user?.phone ||
    obj.user?.mobile ||
    obj.employee?.contactNumber ||
    obj.employee?.contactNo ||
    obj.employee?.contact_number ||
    obj.employee?.mobileNumber ||
    obj.employee?.mobileNo ||
    obj.employee?.phoneNumber ||
    obj.employee?.phone ||
    obj.profile?.contactNumber ||
    obj.profile?.contactNo ||
    obj.profile?.mobileNumber ||
    obj.profile?.phone ||
    '';

  return normalizePhMobile(rawCandidate);
}

/**
 * Constructs the STARS login redirect URL with a return destination parameter.
 */
export function getStarsLoginUrl(returnRoute: string = '/portal'): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const redirectUri = encodeURIComponent(`${origin}${returnRoute.startsWith('/') ? returnRoute : `/${returnRoute}`}`);
  return `${STARS_URL}/?redirect_uri=${redirectUri}`;
}

/**
 * Redirects browser directly to the STARS login URL.
 */
export function redirectToStarsLogin(returnRoute: string = '/portal'): void {
  if (typeof window !== 'undefined') {
    window.location.href = getStarsLoginUrl(returnRoute);
  }
}

/**
 * Parses authentication parameters from URL hash fragment or search query string.
 * Supports token, accessToken, authToken, userRole, role, employeeId, and employeeName.
 */
export function parseAuthFromUrl(customUrl?: string): Partial<AuthSession> | null {
  if (typeof window === 'undefined' && !customUrl) return null;

  const urlHash = customUrl ? (customUrl.includes('#') ? customUrl.split('#')[1] : '') : window.location.hash;
  const urlSearch = customUrl ? (customUrl.includes('?') ? customUrl.split('?')[1].split('#')[0] : '') : window.location.search;

  // Clean strings
  const cleanHash = (urlHash || '').replace(/^#\/?\??/, '');
  const cleanSearch = (urlSearch || '').replace(/^\?/, '');

  const hashParams = new URLSearchParams(cleanHash);
  const searchParams = new URLSearchParams(cleanSearch);

  const getParam = (key: string): string => {
    return hashParams.get(key) || searchParams.get(key) || '';
  };

  const token =
    getParam('token') ||
    getParam('authToken') ||
    getParam('accessToken') ||
    getParam('access_token') ||
    getParam('jwt') ||
    getParam('bearerToken');

  const refreshToken =
    getParam('refreshToken') ||
    getParam('refresh_token') ||
    getParam('refresh');

  const role =
    getParam('role') ||
    getParam('userRole') ||
    getParam('user_role') ||
    getParam('roles') ||
    getParam('position');

  const employeeId =
    getParam('employeeId') ||
    getParam('employee_id') ||
    getParam('empId') ||
    getParam('userId') ||
    getParam('id');

  const rawName =
    getParam('employeeName') ||
    getParam('employee_name') ||
    getParam('empName') ||
    getParam('name') ||
    getParam('userName') ||
    getParam('fullName');

  const rawSystems =
    getParam('allowedSystems') ||
    getParam('allowed_systems') ||
    getParam('systems') ||
    getParam('targetSystems');

  const allowedSystems = rawSystems
    ? rawSystems.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
    : undefined;

  if (!token && !role && !employeeId && !rawName && !allowedSystems) {
    return null;
  }

  let employeeName = rawName;
  try {
    employeeName = decodeURIComponent(rawName);
  } catch {
    // Keep as is if decode fails
  }

  return {
    authToken: token || '',
    refreshToken: refreshToken || '',
    userRole: role || '',
    employeeId: employeeId || '',
    employeeName: employeeName || '',
    ...(allowedSystems ? { allowedSystems } : {}),
  };
}

/**
 * Legacy alias for parseAuthFromUrl
 */
export function parseAuthHash(hashString: string): Partial<AuthSession> | null {
  return parseAuthFromUrl(hashString);
}

/**
 * Every storage key that belongs to the central auth session (primary + legacy aliases).
 */
const ALL_AUTH_KEYS: readonly string[] = [
  AUTH_STORAGE_KEYS.AUTH_TOKEN,
  AUTH_STORAGE_KEYS.TOKEN,
  AUTH_STORAGE_KEYS.ACCESS_TOKEN,
  AUTH_STORAGE_KEYS.REFRESH_TOKEN,
  'refresh_token',
  AUTH_STORAGE_KEYS.USER_ROLE,
  AUTH_STORAGE_KEYS.ROLE,
  AUTH_STORAGE_KEYS.EMPLOYEE_ID,
  'employee_id',
  'id',
  AUTH_STORAGE_KEYS.EMPLOYEE_NAME,
  'employee_name',
  'name',
  AUTH_STORAGE_KEYS.ALLOWED_SYSTEMS,
  AUTH_STORAGE_KEYS.CONTACT_NUMBER,
  AUTH_STORAGE_KEYS.SYSTEM_TOKENS,
  'contactNumber',
  'contact_number',
  'phoneNumber',
  'phone_number',
  'mobileNumber',
  'mobile_number',
  'contact',
  'phone',
  'mobile',
];

function safeGet(store: 'sessionStorage' | 'localStorage', key: string): string | null {
  try {
    return window[store].getItem(key);
  } catch {
    return null;
  }
}

function safeSet(store: 'sessionStorage' | 'localStorage', key: string, value: string): void {
  try {
    window[store].setItem(key, value);
  } catch {
    // storage unavailable or full
  }
}

function safeRemove(store: 'sessionStorage' | 'localStorage', key: string): void {
  try {
    window[store].removeItem(key);
  } catch {
    // storage unavailable
  }
}

/**
 * Reads an auth key from this tab's sessionStorage first (per-tab owner), falling back to the
 * shared localStorage copy (used by freshly opened tabs).
 */
export function getAuthStorageItem(key: string): string | null {
  if (typeof window === 'undefined') return null;
  // Once a tab owns a session, never mix in keys that may belong to another tab's account.
  if (tabHasOwnSession()) return safeGet('sessionStorage', key);
  return safeGet('localStorage', key);
}

function tabHasOwnSession(): boolean {
  return !!(
    safeGet('sessionStorage', AUTH_STORAGE_KEYS.AUTH_TOKEN) ||
    safeGet('sessionStorage', AUTH_STORAGE_KEYS.TOKEN) ||
    safeGet('sessionStorage', AUTH_STORAGE_KEYS.ACCESS_TOKEN)
  );
}

function getTabEmployeeId(): string {
  return (
    safeGet('sessionStorage', AUTH_STORAGE_KEYS.EMPLOYEE_ID) ||
    safeGet('sessionStorage', 'employee_id') ||
    safeGet('sessionStorage', 'id') ||
    ''
  );
}

function getSharedEmployeeId(): string {
  return (
    safeGet('localStorage', AUTH_STORAGE_KEYS.EMPLOYEE_ID) ||
    safeGet('localStorage', 'employee_id') ||
    safeGet('localStorage', 'id') ||
    ''
  );
}

function isSameAccount(a: string, b: string): boolean {
  return !!a && !!b && normalizeEmployeeId(a) === normalizeEmployeeId(b);
}

/**
 * A tab with no session of its own adopts the shared localStorage session by snapshotting it
 * into sessionStorage. From then on the tab is isolated from other tabs' logins/logouts.
 */
function snapshotSharedSessionIntoTab(): void {
  if (tabHasOwnSession()) return;
  const hasShared =
    safeGet('localStorage', AUTH_STORAGE_KEYS.AUTH_TOKEN) ||
    safeGet('localStorage', AUTH_STORAGE_KEYS.TOKEN) ||
    safeGet('localStorage', AUTH_STORAGE_KEYS.ACCESS_TOKEN);
  if (!hasShared) return;
  for (const key of ALL_AUTH_KEYS) {
    const value = safeGet('localStorage', key);
    if (value !== null) safeSet('sessionStorage', key, value);
  }
}

/**
 * Reads the current authenticated session (sessionStorage primary, localStorage fallback).
 */
export function getStoredAuthSession(): AuthSession | null {
  if (typeof window === 'undefined') return null;

  snapshotSharedSessionIntoTab();
  const read = getAuthStorageItem;

  const authToken =
    read(AUTH_STORAGE_KEYS.AUTH_TOKEN) ||
    read(AUTH_STORAGE_KEYS.TOKEN) ||
    read(AUTH_STORAGE_KEYS.ACCESS_TOKEN);

  if (!authToken) return null;

  const refreshToken =
    read(AUTH_STORAGE_KEYS.REFRESH_TOKEN) ||
    read('refresh_token') ||
    '';

  const userRole =
    read(AUTH_STORAGE_KEYS.USER_ROLE) ||
    read(AUTH_STORAGE_KEYS.ROLE) ||
    'Staff';

  const employeeId =
    read(AUTH_STORAGE_KEYS.EMPLOYEE_ID) ||
    read('employee_id') ||
    read('id') ||
    '';

  const employeeName =
    read(AUTH_STORAGE_KEYS.EMPLOYEE_NAME) ||
    read('employee_name') ||
    read('name') ||
    'Speedex Staff';

  const rawSystemTokens = read(AUTH_STORAGE_KEYS.SYSTEM_TOKENS);
  let systemTokens: AuthSession['systemTokens'] = undefined;
  if (rawSystemTokens) {
    try {
      systemTokens = JSON.parse(rawSystemTokens);
    } catch {
      // ignore
    }
  }

  const rawAllowed = read(AUTH_STORAGE_KEYS.ALLOWED_SYSTEMS);
  let allowedSystems: string[] = [];
  if (rawAllowed) {
    try {
      allowedSystems = rawAllowed.startsWith('[')
        ? JSON.parse(rawAllowed)
        : rawAllowed.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    } catch {
      allowedSystems = rawAllowed.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    }
  } else {
    // If no explicit allowedSystems stored, inspect active systemTokens to determine system scope
    if (systemTokens?.dms && !systemTokens?.stars && !systemTokens?.foms) {
      allowedSystems = isSuperAdmin(employeeId) ? ['STARS', 'DMS', 'FOMS'] : ['DMS'];
    } else if (systemTokens?.foms && !systemTokens?.stars && !systemTokens?.dms) {
      allowedSystems = isSuperAdmin(employeeId) ? ['STARS', 'DMS', 'FOMS'] : ['FOMS'];
    } else {
      allowedSystems = isSuperAdmin(employeeId) ? ['STARS', 'DMS', 'FOMS'] : ['STARS'];
    }
  }

  const contactNumber =
    read(AUTH_STORAGE_KEYS.CONTACT_NUMBER) ||
    read('contactNumber') ||
    read('contact_number') ||
    read('phoneNumber') ||
    read('phone_number') ||
    read('mobileNumber') ||
    read('mobile_number') ||
    read('contact') ||
    read('phone') ||
    read('mobile') ||
    '';

  return {
    authToken,
    refreshToken,
    userRole,
    employeeId,
    employeeName,
    allowedSystems,
    contactNumber: normalizePhMobile(contactNumber),
    ...(systemTokens ? { systemTokens } : {}),
  };
}

/**
 * Saves authenticated tokens and user metadata. sessionStorage is the per-tab owner; the
 * localStorage copy is only a fallback so newly opened tabs can adopt the latest session.
 */
export function saveAuthSession(data: Partial<AuthSession>): void {
  if (typeof window === 'undefined') return;

  const incomingId = (data.employeeId || '').trim();
  const tabId = getTabEmployeeId();
  const sharedId = getSharedEmployeeId();

  if (!tabId) {
    // No session of its own yet. Adopt the shared one only when this save belongs to that same
    // account (or carries no identity); otherwise this is a different account's fresh login and
    // must not inherit the other account's tokens/metadata.
    if (!incomingId || !sharedId || isSameAccount(incomingId, sharedId)) {
      snapshotSharedSessionIntoTab();
    } else {
      for (const key of ALL_AUTH_KEYS) safeRemove('localStorage', key);
    }
  } else if (incomingId && !isSameAccount(incomingId, tabId)) {
    // Account switch inside this tab: drop the previous account's keys everywhere they could leak.
    for (const key of ALL_AUTH_KEYS) {
      safeRemove('sessionStorage', key);
      if (!sharedId || isSameAccount(sharedId, tabId) || !isSameAccount(sharedId, incomingId)) {
        safeRemove('localStorage', key);
      }
    }
  }

  const put = (key: string, value: string) => {
    safeSet('sessionStorage', key, value);
    safeSet('localStorage', key, value);
  };

  if (data.authToken) {
    put(AUTH_STORAGE_KEYS.AUTH_TOKEN, data.authToken);
    put(AUTH_STORAGE_KEYS.TOKEN, data.authToken);
    put(AUTH_STORAGE_KEYS.ACCESS_TOKEN, data.authToken);
  }
  if (data.refreshToken !== undefined) {
    put(AUTH_STORAGE_KEYS.REFRESH_TOKEN, data.refreshToken);
  }
  if (data.userRole) {
    put(AUTH_STORAGE_KEYS.USER_ROLE, data.userRole);
    put(AUTH_STORAGE_KEYS.ROLE, data.userRole);
  }
  if (data.employeeId) {
    put(AUTH_STORAGE_KEYS.EMPLOYEE_ID, data.employeeId);
    put('employee_id', data.employeeId);
    put('id', data.employeeId);
  }
  if (data.employeeName) {
    put(AUTH_STORAGE_KEYS.EMPLOYEE_NAME, data.employeeName);
    put('employee_name', data.employeeName);
    put('name', data.employeeName);
  }
  if (data.allowedSystems && Array.isArray(data.allowedSystems)) {
    put(AUTH_STORAGE_KEYS.ALLOWED_SYSTEMS, data.allowedSystems.join(','));
  }
  if (data.contactNumber !== undefined && data.contactNumber !== null) {
    const normalized = normalizePhMobile(data.contactNumber);
    if (normalized) {
      put(AUTH_STORAGE_KEYS.CONTACT_NUMBER, normalized);
      put('contactNumber', normalized);
      put('phoneNumber', normalized);
      put('mobileNumber', normalized);
      put('contact', normalized);
    }
  }
  if (data.systemTokens) {
    let merged: AuthSession['systemTokens'];
    try {
      const existingRaw = safeGet('sessionStorage', AUTH_STORAGE_KEYS.SYSTEM_TOKENS);
      const existing = existingRaw ? JSON.parse(existingRaw) : {};
      merged = { ...existing, ...data.systemTokens };
    } catch {
      merged = data.systemTokens;
    }
    // JSON.stringify drops keys explicitly set to undefined, which lets callers remove a stale token.
    put(AUTH_STORAGE_KEYS.SYSTEM_TOKENS, JSON.stringify(merged));
  }
}

/**
 * Clears this tab's authentication session. sessionStorage is always cleared; the shared
 * localStorage fallback is cleared only when it belongs to the same account as this tab, so
 * logging out Account B in one tab never wipes Account A's session in another.
 */
export function clearAuthSession(ownerEmployeeId?: string): void {
  if (typeof window === 'undefined') return;

  const tabId = ownerEmployeeId || getTabEmployeeId();
  const sharedId = getSharedEmployeeId();

  // Tabs that never owned a session (tabId empty) were effectively using the shared copy.
  const ownsShared = !tabId || !sharedId || isSameAccount(tabId, sharedId);

  for (const key of ALL_AUTH_KEYS) {
    safeRemove('sessionStorage', key);
    if (ownsShared) safeRemove('localStorage', key);
  }
}

/**
 * Generates the redirect URL for entering a subsystem with the authentication credentials.
 * Attaches comprehensive auth parameters in both search and hash formats to ensure
 * immediate authentication across different routing libraries and subsystem configurations.
 */
export function getSubsystemRedirectUrl(
  systemKey: 'stars' | 'dms' | 'foms' | string,
  session?: Partial<AuthSession> | null
): string {
  const currentSession: AuthSession = {
    authToken: '',
    refreshToken: '',
    userRole: '',
    employeeId: '',
    employeeName: '',
    allowedSystems: ['STARS'],
    contactNumber: '',
    ...(getStoredAuthSession() || {}),
    ...(session || {}),
  };

  const normalizedKey = systemKey.toLowerCase() as 'stars' | 'dms' | 'foms';
  const baseUrl = SUBSYSTEM_URLS[normalizedKey] || STARS_URL;

  // Use subsystem-specific token pair if present, else fallback to primary session token
  const specificTokenPair = currentSession.systemTokens?.[normalizedKey];
  const authToken = specificTokenPair?.token || currentSession.authToken || '';
  const refreshToken = specificTokenPair?.refreshToken || currentSession.refreshToken || '';
  const role = specificTokenPair?.role || currentSession.userRole || '';
  const employeeId = currentSession.employeeId || '';
  const employeeName = currentSession.employeeName || '';
  const allowedSystems = currentSession.allowedSystems || [];

  const params = new URLSearchParams();
  if (authToken) {
    params.set('token', authToken);
    params.set('authToken', authToken);
    params.set('accessToken', authToken);
    params.set('access_token', authToken);
  }
  if (refreshToken) {
    params.set('refreshToken', refreshToken);
    params.set('refresh_token', refreshToken);
  }
  if (role) {
    params.set('role', role);
    params.set('userRole', role);
  }
  if (employeeId) {
    params.set('employeeId', employeeId);
    params.set('employee_id', employeeId);
    params.set('id', employeeId);
  }
  if (employeeName) {
    params.set('employeeName', employeeName);
    params.set('employee_name', employeeName);
    params.set('name', employeeName);
  }
  if (allowedSystems.length > 0) {
    params.set('allowedSystems', allowedSystems.join(','));
  }
  // Dual-token handoff: DMS/FOMS may hold a stale subsystem token, so also pass the live STARS
  // token so they can recover via sso-exchange instead of bouncing to their own login page.
  if (normalizedKey === 'dms' || normalizedKey === 'foms') {
    const liveStarsToken = currentSession.systemTokens?.stars?.token || currentSession.authToken || '';
    if (specificTokenPair?.token && liveStarsToken && liveStarsToken !== authToken) {
      params.set('ssoToken', liveStarsToken);
    }
  }
  params.set('system', normalizedKey);

  const queryString = params.toString();
  let targetPath = '/';
  if (normalizedKey === 'dms') {
    const isDriver = role.toUpperCase().includes('DRIVER') || role.toUpperCase().includes('COURIER') || role.toUpperCase().includes('RIDER');
    targetPath = isDriver ? '/driver/dashboard' : '/dashboard';
  } else if (normalizedKey === 'foms' || normalizedKey === 'stars') {
    targetPath = '/dashboard';
  }

  // Attach params in both query and hash so any subsystem router (BrowserRouter or HashRouter)
  // or auth provider component detects the authentication state immediately upon mount.
  return `${baseUrl}${targetPath}?${queryString}#${queryString}`;
}

/**
 * Redirects the user to the chosen subsystem already authenticated.
 */
export function redirectToSubsystem(
  systemKey: 'stars' | 'dms' | 'foms' | string,
  session?: Partial<AuthSession> | null
): void {
  if (typeof window !== 'undefined') {
    const url = getSubsystemRedirectUrl(systemKey, session);
    window.location.href = url;
  }
}

/**
 * Resolves the normalized list of systems an account is authorized to access.
 * Root superadmin ('0000') always has access to all three ('stars', 'dms', 'foms').
 */
export function resolveAllowedSystems(
  session?: Partial<AuthSession> | null
): ('dms' | 'stars' | 'foms')[] {
  const currentSession = session || getStoredAuthSession();
  if (!currentSession) return ['stars'];

  if (isSuperAdmin(currentSession.employeeId)) {
    return ['dms', 'stars', 'foms'];
  }

  const rawList = currentSession.allowedSystems;
  if (!rawList || rawList.length === 0) {
    // If systemTokens contains specific tokens, infer allowed systems from present tokens
    const tokens = currentSession.systemTokens;
    if (tokens) {
      const detected: ('dms' | 'stars' | 'foms')[] = [];
      if (tokens.dms?.token) detected.push('dms');
      if (tokens.stars?.token) detected.push('stars');
      if (tokens.foms?.token) detected.push('foms');
      if (detected.length > 0) return detected;
    }
    return ['stars'];
  }

  const normalized = new Set<'dms' | 'stars' | 'foms'>();
  for (const item of rawList) {
    const upper = item.trim().toUpperCase();
    if (upper === 'DMS' || upper.includes('DMS')) normalized.add('dms');
    if (upper === 'STARS' || upper.includes('STARS')) normalized.add('stars');
    if (upper === 'FOMS' || upper.includes('FOMS')) normalized.add('foms');
  }

  // Preserve canonical display order: DMS, STARS, FOMS
  const ordered: ('dms' | 'stars' | 'foms')[] = [];
  if (normalized.has('dms')) ordered.push('dms');
  if (normalized.has('stars')) ordered.push('stars');
  if (normalized.has('foms')) ordered.push('foms');

  return ordered.length > 0 ? ordered : ['stars'];
}

/**
 * Checks if a specific system is authorized for the given session.
 */
export function isSubsystemAllowed(
  systemKey: string,
  session?: Partial<AuthSession> | null
): boolean {
  const allowed = resolveAllowedSystems(session);
  const key = systemKey.trim().toLowerCase() as 'dms' | 'stars' | 'foms';
  return allowed.includes(key);
}

/**
 * Returns the single authorized subsystem key if the account only handles ONE system.
 * Returns null if the account has multi-system access (e.g. 2 or 3 systems).
 */
export function getPrimarySubsystem(
  session?: Partial<AuthSession> | null
): ('dms' | 'stars' | 'foms') | null {
  const allowed = resolveAllowedSystems(session);
  return allowed.length === 1 ? allowed[0] : null;
}

/**
 * Best-effort, parallel server-side session revocation across STARS, DMS, and FOMS.
 * Uses keepalive: true so requests survive immediate page navigation.
 */
export async function revokeCentralSessions(
  session?: Partial<AuthSession> | null,
  reason = 'logout',
  options?: { skipSystem?: string }
): Promise<void> {
  if (!session || typeof fetch !== 'function') return;

  const skip = options?.skipSystem?.trim().toLowerCase();
  const tasks: Promise<unknown>[] = [];

  const starsToken = session.systemTokens?.stars?.token || session.authToken;
  if (starsToken && skip !== 'stars') {
    try {
      const starsApi = getActiveBackendUrl('stars');
      tasks.push(
        fetch(`${starsApi}/api/Auth/logout?reason=${encodeURIComponent(reason)}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${starsToken}`,
          },
          keepalive: true,
        }).catch(() => {})
      );
    } catch {
      // ignore URL resolution errors
    }
  }

  const dmsRefresh = session.systemTokens?.dms?.refreshToken;
  if (dmsRefresh && skip !== 'dms') {
    try {
      const dmsApi = getActiveBackendUrl('dms');
      const dmsToken = session.systemTokens?.dms?.token;
      tasks.push(
        fetch(`${dmsApi}/api/auth/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(dmsToken ? { Authorization: `Bearer ${dmsToken}` } : {}),
          },
          body: JSON.stringify({ refreshToken: dmsRefresh }),
          keepalive: true,
        }).catch(() => {})
      );
    } catch {
      // ignore
    }
  }

  const fomsRefresh = session.systemTokens?.foms?.refreshToken;
  if (fomsRefresh && skip !== 'foms') {
    try {
      const fomsApi = getActiveBackendUrl('foms');
      const fomsToken = session.systemTokens?.foms?.token;
      tasks.push(
        fetch(`${fomsApi}/api/auth/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(fomsToken ? { Authorization: `Bearer ${fomsToken}` } : {}),
          },
          body: JSON.stringify({ refreshToken: fomsRefresh }),
          keepalive: true,
        }).catch(() => {})
      );
    } catch {
      // ignore
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

