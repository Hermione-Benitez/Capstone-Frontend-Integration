/**
 * Identifier-first system discovery for the Unified Login.
 *
 * STARS answers POST /api/Auth/discover-systems with the systems that hold the typed Employee ID
 * (or email) and which system checks the password for each one (`authProvider`). The response
 * carries no PII. Results are cached for 30 seconds per identifier; degraded or failed lookups
 * are never cached.
 */
import { getBackendCandidates } from './loadBalancer';
import { SYSTEM_DISPLAY_NAMES, type SystemKey } from './auth';

export interface DiscoveredSystem {
  key: SystemKey;
  fullName: string;
  /** The system that receives the password: STARS for a STARS-provisioned account, else the system itself. */
  authProvider: SystemKey;
}

export interface SystemDiscoveryResult {
  systems: DiscoveredSystem[];
  /** True when a lookup failed, timed out or was rate limited: the list may be incomplete. */
  degraded: boolean;
}

export interface InitialSystemSelection {
  options: DiscoveredSystem[];
  /** Pre-selected system, or '' when the user must choose. */
  selectedKey: SystemKey | '';
  /** True when the options include systems discovery could not confirm. */
  isFallback: boolean;
}

export const SYSTEM_ORDER: readonly SystemKey[] = ['STARS', 'DMS', 'FOMS'];
export const DISCOVERY_CACHE_TTL_MS = 30_000;
export const DISCOVERY_DEBOUNCE_MS = 300;
export const DISCOVERY_MIN_LENGTH = 3;
const DISCOVERY_TIMEOUT_MS = 6000;

const cache = new Map<string, { result: SystemDiscoveryResult; expiresAt: number }>();

function isSystemKey(value: unknown): value is SystemKey {
  return typeof value === 'string' && (SYSTEM_ORDER as readonly string[]).includes(value);
}

/** Employee IDs are uppercased; an email (contains '@') is left as typed. */
export function formatIdentifierInput(value: string): string {
  return value.includes('@') ? value : value.toUpperCase();
}

/** Cache key: trimmed, emails lowercased, Employee IDs uppercased (matches the STARS normalization). */
export function normalizeDiscoveryIdentifier(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  return trimmed.includes('@') ? trimmed.toLowerCase() : trimmed.toUpperCase();
}

/** Keeps known systems only, one entry per key, in canonical STARS, DMS, FOMS order. */
export function sanitizeDiscoveredSystems(raw: unknown): DiscoveredSystem[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<SystemKey, DiscoveredSystem>();
  for (const item of raw) {
    const key = typeof item?.key === 'string' ? item.key.trim().toUpperCase() : '';
    if (!isSystemKey(key) || byKey.has(key)) continue;
    const provider = typeof item?.authProvider === 'string' ? item.authProvider.trim().toUpperCase() : '';
    byKey.set(key, {
      key,
      fullName: SYSTEM_DISPLAY_NAMES[key],
      authProvider: key === 'STARS' ? 'STARS' : isSystemKey(provider) ? provider : key,
    });
  }
  return SYSTEM_ORDER.filter((key) => byKey.has(key)).map((key) => byKey.get(key)!);
}

/** Adds every system discovery did not return, each authenticating against itself. */
export function withFallbackSystems(systems: DiscoveredSystem[]): DiscoveredSystem[] {
  return SYSTEM_ORDER.map(
    (key) => systems.find((s) => s.key === key) || { key, fullName: SYSTEM_DISPLAY_NAMES[key], authProvider: key }
  );
}

/**
 * One system: pre-selected. Two or three: the user must choose. Degraded or unreachable: all three
 * systems are offered so the user is never locked out. None found: no options.
 */
export function resolveInitialSystemSelection(result: SystemDiscoveryResult): InitialSystemSelection {
  if (result.degraded) {
    return { options: withFallbackSystems(result.systems), selectedKey: '', isFallback: true };
  }
  const options = result.systems;
  return { options, selectedKey: options.length === 1 ? options[0].key : '', isFallback: false };
}

/** The system that must receive the password for the chosen option. */
export function resolveAuthProvider(option: DiscoveredSystem): SystemKey {
  return option.key === 'STARS' ? 'STARS' : option.authProvider;
}

export function clearSystemDiscoveryCache(): void {
  cache.clear();
}

/**
 * Asks STARS which systems hold the identifier. Tries the same-origin proxy first, then the direct
 * URL on a network error, 404/405 or 5xx. Only a 400 means "no systems". Never throws except on
 * abort; failures return `degraded: true`.
 */
export async function discoverSystemsForIdentifier(
  identifier: string,
  signal?: AbortSignal
): Promise<SystemDiscoveryResult> {
  const normalized = normalizeDiscoveryIdentifier(identifier);
  if (!normalized) return { systems: [], degraded: false };

  const cached = cache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  if (cached) cache.delete(normalized);

  for (const candidate of getBackendCandidates('stars')) {
    const timeoutController = new AbortController();
    const onAbort = () => timeoutController.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => timeoutController.abort(), DISCOVERY_TIMEOUT_MS);
    try {
      const res = await fetch(`${candidate}/api/Auth/discover-systems`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: normalized }),
        signal: timeoutController.signal,
      });
      if (res.status === 429) return { systems: [], degraded: true };
      // 400 is STARS rejecting the identifier itself: no system holds it.
      if (res.status === 400) return { systems: [], degraded: false };
      // 404/405 (endpoint not deployed on this backend yet, e.g. mid-deploy) or 5xx: the answer is
      // unknown, not "no systems". Try the next candidate, then fall back to offering all systems.
      if (!res.ok) continue;

      const body = await res.json().catch(() => null);
      const data = body?.data ?? body;
      if (!data || !Array.isArray(data.systems)) continue;

      const result: SystemDiscoveryResult = {
        systems: sanitizeDiscoveredSystems(data.systems),
        degraded: data.degraded === true,
      };
      if (!result.degraded) cache.set(normalized, { result, expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS });
      return result;
    } catch (err) {
      if (signal?.aborted) throw err;
      // network error or timeout: try the next candidate
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return { systems: [], degraded: true };
}
