/**
 * Server-Authoritative Lockout Context & Classification Utilities.
 *
 * Account lockout enforcement (3 consecutive failed attempts, deactivation,
 * on-leave, and archive states) lives on the backend (STARS / DMS / FOMS).
 * This module only persists lightweight lockout display context in
 * sessionStorage across page refreshes, classifies server-returned lockout
 * reasons, and parses HTTP 429 Retry-After headers.
 */

const LOCKOUT_CONTEXT_KEY = 'speedex_lockout_context';

export type LockoutCategory = 'failed' | 'leave' | 'deactivated' | 'archived';

export interface LockoutClassification {
  category: LockoutCategory;
  badgeText: string;
  eventTitle: string;
  description: string;
  explanationTitle: string;
  explanationText: string;
}

export interface LockoutContext {
  employeeId: string;
  employeeName?: string;
  reason?: string;
  sourceSystem?: string;
  timestamp?: number;
}

/**
 * Returns true when the server-returned failure message is a non-terminal
 * STARS remaining-attempt credential warning (e.g., "Invalid credentials. 2 attempt(s) remaining.").
 */
export function isStarsAttemptWarning(reason?: string | null): boolean {
  if (!reason) return false;
  return /attempt(?:\(s\)|s)?\s+remaining/i.test(reason);
}

/**
 * Returns true when the server-returned machine error code indicates a
 * STARS-recognized credential failure (e.g., 'STARS_INVALID_CREDENTIALS'),
 * allowing Central Login to short-circuit DMS/FOMS fallback immediately.
 */
export function isStarsRecognizedErrorCode(code?: string | null): boolean {
  return code === 'STARS_INVALID_CREDENTIALS';
}

/**
 * Returns true only for genuine terminal account restriction states
 * (deactivated, inactive, archived, on leave, or locked out).
 * Explicitly excludes non-terminal remaining-attempt warnings.
 */
export function isTerminalAccountState(reason?: string | null): boolean {
  if (!reason || isStarsAttemptWarning(reason)) return false;
  const lower = reason.toLowerCase();
  return (
    lower.includes('deactivated') ||
    lower.includes('inactive') ||
    lower.includes('archived') ||
    lower.includes('on leave') ||
    lower.includes('onleave') ||
    lower.includes('has been locked') ||
    lower.includes('account is locked') ||
    lower.includes('account locked') ||
    lower.includes('locked due to') ||
    lower.includes('locked after') ||
    lower.includes('locked out')
  );
}

/**
 * Classifies a server-returned lockout/restriction reason into STARS-aligned
 * categories and user-facing copy.
 */
export function classifyLockoutReason(reason?: string | null): LockoutClassification {
  const lower = (reason || '').toLowerCase();

  if (
    lower.includes('3 consecutive') ||
    lower.includes('failed login') ||
    lower.includes('attempt(s)') ||
    lower.includes('attempts') ||
    lower.includes('too many')
  ) {
    return {
      category: 'failed',
      badgeText: 'ACCOUNT LOCKED',
      eventTitle: 'Too Many Failed Attempts',
      description: 'Your account has been locked due to 3 consecutive failed login attempts.',
      explanationTitle: 'Why was my account locked?',
      explanationText:
        'The system automatically locks accounts after 3 failed login attempts to prevent unauthorized access.',
    };
  }

  if (lower.includes('leave') || lower.includes('onleave')) {
    return {
      category: 'leave',
      badgeText: 'ACCOUNT ON LEAVE',
      eventTitle: 'Account On Leave',
      description: 'Your account is currently on leave and cannot be accessed.',
      explanationTitle: 'Why is my account restricted?',
      explanationText:
        'Access is restricted while your account is in leave status. Contact your administrator for emergency access.',
    };
  }

  if (lower.includes('archived')) {
    return {
      category: 'archived',
      badgeText: 'ACCOUNT ARCHIVED',
      eventTitle: 'Account Archived',
      description: 'Your account has been archived and can no longer be accessed.',
      explanationTitle: 'Why is my account restricted?',
      explanationText:
        'Archived accounts are retained for record-keeping only. Please contact your Manager or administrator if you believe this is an error.',
    };
  }

  return {
    category: 'deactivated',
    badgeText: 'ACCOUNT DEACTIVATED',
    eventTitle: 'Account Deactivated',
    description: 'Your account has been deactivated by a Manager.',
    explanationTitle: 'Why was my account deactivated?',
    explanationText:
      'An administrator has manually deactivated your account. Please contact them directly for reactivation.',
  };
}

/**
 * Persists lockout display context in sessionStorage so refreshing /locked-account
 * preserves employee details and reason.
 */
export function saveLockoutContext(context: LockoutContext): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: LockoutContext = {
      employeeId: (context.employeeId || '').trim(),
      employeeName: context.employeeName?.trim() || undefined,
      reason: context.reason?.trim() || undefined,
      sourceSystem: context.sourceSystem?.trim() || undefined,
      timestamp: context.timestamp ?? Date.now(),
    };
    sessionStorage.setItem(LOCKOUT_CONTEXT_KEY, JSON.stringify(payload));
  } catch {
    // sessionStorage unavailable
  }
}

/**
 * Reads persisted lockout display context from sessionStorage.
 */
export function getLockoutContext(): LockoutContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(LOCKOUT_CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LockoutContext;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Clears persisted lockout display context from sessionStorage.
 */
export function clearLockoutContext(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(LOCKOUT_CONTEXT_KEY);
  } catch {
    // sessionStorage unavailable
  }
}

/**
 * Parses an HTTP 429 Retry-After header (seconds or HTTP-date) into a positive
 * integer number of seconds, falling back to `fallbackSeconds` (default 60).
 */
export function parseRetryAfterSeconds(
  response?: Pick<Response, 'headers'> | null,
  fallbackSeconds = 60
): number {
  const raw = response?.headers?.get?.('Retry-After');
  if (!raw) return fallbackSeconds;

  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSeconds;
  }

  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    const diffSeconds = Math.ceil((targetMs - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : fallbackSeconds;
  }

  return fallbackSeconds;
}
