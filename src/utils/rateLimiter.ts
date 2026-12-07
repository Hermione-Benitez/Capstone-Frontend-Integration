/**
 * Server-Authoritative Lockout Context & Classification Utilities.
 *
 * Account lockout enforcement lives on the backend (STARS / DMS / FOMS):
 * temporary, self-expiring STARS login lockouts after repeated failed attempts
 * (HTTP 429 + code AUTH_LOCKED_OUT), plus permanent restrictions (deactivation,
 * on-leave, archive, and legacy permanent lockouts). This module only persists
 * lightweight lockout display context in sessionStorage across page refreshes,
 * classifies server-returned lockout reasons, parses HTTP 429 Retry-After
 * headers, and computes the client-side countdown deadline (no polling).
 */

const LOCKOUT_CONTEXT_KEY = 'speedex_lockout_context';
const TEMPORARY_LOCKOUT_KEY_PREFIX = 'speedex_login_lockout:';
const DEFAULT_LOCKOUT_SECONDS = 60;

/** STARS machine code for a temporary, self-expiring login lockout (HTTP 429). */
export const AUTH_LOCKED_OUT = 'AUTH_LOCKED_OUT';

export type LockoutCategory = 'temporary' | 'failed' | 'leave' | 'deactivated' | 'archived';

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
  /** ISO end of a temporary lockout (client clock); absent for permanent restrictions. */
  lockoutEndUtc?: string;
  lockoutTier?: number;
}

/** A temporary STARS login lockout as tracked by the login form countdown. */
export interface TemporaryLockout {
  /** Epoch ms at which the lockout ends (client clock). */
  deadlineMs: number;
  tier: number | null;
  durationMinutes: number | null;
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
 * STARS-recognized failure ('STARS_INVALID_CREDENTIALS' or a temporary
 * 'AUTH_LOCKED_OUT'), allowing Central Login to short-circuit DMS/FOMS
 * fallback immediately.
 */
export function isStarsRecognizedErrorCode(code?: string | null): boolean {
  return code === 'STARS_INVALID_CREDENTIALS' || code === AUTH_LOCKED_OUT;
}

/**
 * Returns true for a temporary, self-expiring STARS login lockout
 * (code AUTH_LOCKED_OUT or a "temporarily locked" message). These are never
 * permanent restrictions and must not route to the Manager-reactivation screen.
 */
export function isTemporaryLockout(code?: string | null, reason?: string | null): boolean {
  if (code === AUTH_LOCKED_OUT) return true;
  return !!reason && /temporarily locked/i.test(reason);
}

/**
 * Returns true only for genuine terminal account restriction states
 * (deactivated, inactive, archived, on leave, or legacy permanent lockout).
 * Explicitly excludes non-terminal remaining-attempt warnings and temporary
 * self-expiring lockouts.
 */
export function isTerminalAccountState(reason?: string | null): boolean {
  if (!reason || isStarsAttemptWarning(reason) || isTemporaryLockout(null, reason)) return false;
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
 * categories and user-facing copy. Pass the STARS machine code when known so
 * a temporary AUTH_LOCKED_OUT lockout is never shown as a permanent one.
 */
export function classifyLockoutReason(reason?: string | null, code?: string | null): LockoutClassification {
  const lower = (reason || '').toLowerCase();

  if (isTemporaryLockout(code, reason)) {
    return {
      category: 'temporary',
      badgeText: 'TEMPORARILY LOCKED',
      eventTitle: 'Temporary Lockout',
      description: 'Your account is temporarily locked after too many failed login attempts.',
      explanationTitle: 'Why is my account locked?',
      explanationText:
        'To protect your account, sign-in is paused for a short cooldown after repeated failed attempts. The lockout ends on its own, and resetting your password ends it right away.',
    };
  }

  // Legacy permanent lockout (accounts locked under the former failed-attempt rule).
  if (
    lower.includes('consecutive') ||
    lower.includes('failed login') ||
    lower.includes('attempt(s)') ||
    lower.includes('attempts') ||
    lower.includes('too many')
  ) {
    return {
      category: 'failed',
      badgeText: 'ACCOUNT LOCKED',
      eventTitle: 'Too Many Failed Attempts',
      description: 'Your account was locked after repeated failed login attempts.',
      explanationTitle: 'Why was my account locked?',
      explanationText:
        'This lockout does not expire on its own. A Manager must verify your identity and reactivate your account.',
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
      lockoutEndUtc: context.lockoutEndUtc || undefined,
      lockoutTier:
        typeof context.lockoutTier === 'number' && context.lockoutTier > 0 ? context.lockoutTier : undefined,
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

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** Parses a server timestamp; zone-less values (e.g. "2026-01-01T10:00:00") are read as UTC. */
export function parseUtcTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  const hasZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const parsed = Date.parse(hasZone ? trimmed : `${trimmed}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Lockout deadline (epoch ms) from the server's relative retryAfterSeconds
 * (preferred: immune to client clock skew), then the absolute lockoutEndUtc,
 * then a short fallback.
 */
export function computeLockoutDeadlineMs(
  retryAfterSeconds?: unknown,
  lockoutEndUtc?: unknown,
  now = Date.now()
): number {
  const seconds = toFiniteNumber(retryAfterSeconds);
  if (seconds !== null && seconds > 0) return now + seconds * 1000;
  const endMs = parseUtcTimestampMs(lockoutEndUtc);
  if (endMs !== null && endMs > now) return endMs;
  return now + DEFAULT_LOCKOUT_SECONDS * 1000;
}

/**
 * Reads a temporary lockout from a STARS login response body, using the
 * Retry-After header seconds as a fallback. Returns null unless the body
 * carries code AUTH_LOCKED_OUT.
 */
export function parseTemporaryLockout(
  body: any,
  retryAfterHeaderSeconds?: number | null,
  now = Date.now()
): TemporaryLockout | null {
  const code = body?.code ?? body?.Code;
  if (code !== AUTH_LOCKED_OUT) return null;
  const tier = toFiniteNumber(body?.lockoutTier ?? body?.LockoutTier);
  const message = body?.message ?? body?.Message;
  const durationMatch = typeof message === 'string' ? message.match(/locked for (\d+) minutes?/i) : null;
  return {
    deadlineMs: computeLockoutDeadlineMs(
      body?.retryAfterSeconds ?? body?.RetryAfterSeconds ?? retryAfterHeaderSeconds,
      body?.lockoutEndUtc ?? body?.LockoutEndUtc,
      now
    ),
    tier: tier !== null && tier > 0 ? tier : null,
    durationMinutes: durationMatch ? Number(durationMatch[1]) : null,
  };
}

/** Whole seconds left until deadlineMs (never negative). */
export function lockoutSecondsLeft(deadlineMs: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

/** Formats seconds as MM:SS (minutes are not capped at 59, e.g. 60:00). */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function temporaryLockoutKey(identifier: string): string {
  return TEMPORARY_LOCKOUT_KEY_PREFIX + identifier.trim().toLowerCase();
}

/** Persists a temporary lockout per identifier so a page refresh keeps the countdown. */
export function saveTemporaryLockout(identifier: string, lockout: TemporaryLockout): void {
  if (typeof window === 'undefined' || !identifier.trim()) return;
  try {
    sessionStorage.setItem(temporaryLockoutKey(identifier), JSON.stringify(lockout));
  } catch {
    // sessionStorage unavailable: the countdown still works for this page view
  }
}

/** Returns the stored, still-active temporary lockout for the identifier; expired entries are removed. */
export function readTemporaryLockout(identifier: string, now = Date.now()): TemporaryLockout | null {
  if (typeof window === 'undefined' || !identifier.trim()) return null;
  try {
    const raw = sessionStorage.getItem(temporaryLockoutKey(identifier));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TemporaryLockout> | null;
    const deadlineMs = toFiniteNumber(parsed?.deadlineMs);
    if (deadlineMs === null || deadlineMs <= now) {
      sessionStorage.removeItem(temporaryLockoutKey(identifier));
      return null;
    }
    return {
      deadlineMs,
      tier: toFiniteNumber(parsed?.tier),
      durationMinutes: toFiniteNumber(parsed?.durationMinutes),
    };
  } catch {
    return null;
  }
}

/** Removes the stored temporary lockout for the identifier. */
export function clearTemporaryLockout(identifier: string): void {
  if (typeof window === 'undefined' || !identifier.trim()) return;
  try {
    sessionStorage.removeItem(temporaryLockoutKey(identifier));
  } catch {
    // sessionStorage unavailable
  }
}
