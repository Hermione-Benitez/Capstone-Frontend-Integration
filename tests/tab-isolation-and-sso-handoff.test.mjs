import { describe, it, beforeEach, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

const shared = new MemoryStorage(); // origin-wide localStorage
let tabA = new MemoryStorage(); // per-tab sessionStorage
let tabB = new MemoryStorage();

const useTab = (tab) => {
  globalThis.window = {
    localStorage: shared,
    sessionStorage: tab,
    location: { origin: 'https://portal.test' },
  };
};

let auth;

before(async () => {
  // Transpile the real auth.ts so the tests exercise production code, not a copy.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-auth-'));
  fs.mkdirSync(path.join(dir, 'utils'));
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(
    path.join(dir, 'config', 'env.mjs'),
    "export const STARS_URL='https://stars.test';export const SUBSYSTEM_URLS={stars:'https://stars.test',dms:'https://dms.test',foms:'https://foms.test'};"
  );
  fs.writeFileSync(path.join(dir, 'utils', 'loadBalancer.mjs'), "export const getActiveBackendUrl=()=>'https://api.test';");
  const out = ts.transpileModule(read('src/utils/auth.ts'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
  }).outputText
    .replace("'../config/env'", "'../config/env.mjs'")
    .replace("'./loadBalancer'", "'./loadBalancer.mjs'");
  fs.writeFileSync(path.join(dir, 'utils', 'auth.mjs'), out);
  useTab(tabA);
  auth = await import(pathToFileURL(path.join(dir, 'utils', 'auth.mjs')).href);
});

beforeEach(() => {
  shared.clear();
  tabA = new MemoryStorage();
  tabB = new MemoryStorage();
  useTab(tabA);
});

const manager = { authToken: 'stars-mgr', refreshToken: 'r-mgr', userRole: 'Manager', employeeId: 'EMP-1001', employeeName: 'Mgr One', allowedSystems: ['STARS', 'DMS'] };
const encoder = { authToken: 'stars-enc', refreshToken: 'r-enc', userRole: 'Encoder', employeeId: 'EMP-2002', employeeName: 'Enc Two', allowedSystems: ['STARS', 'DMS'] };

describe('Phase 3.1 - per-tab session isolation in auth.ts', () => {
  it('saveAuthSession writes sessionStorage (primary) and localStorage (fallback)', () => {
    auth.saveAuthSession(manager);
    assert.equal(tabA.getItem('authToken'), 'stars-mgr');
    assert.equal(shared.getItem('authToken'), 'stars-mgr');
  });

  it('a second tab logging in as another account does not change the first tab', () => {
    auth.saveAuthSession(manager);
    useTab(tabB);
    auth.saveAuthSession(encoder);
    assert.equal(auth.getStoredAuthSession().employeeId, 'EMP-2002');
    useTab(tabA);
    const s = auth.getStoredAuthSession();
    assert.equal(s.employeeId, 'EMP-1001');
    assert.equal(s.authToken, 'stars-mgr');
  });

  it('a different account login does not inherit the other account tokens or metadata', () => {
    auth.saveAuthSession({ ...manager, contactNumber: '09171234567', systemTokens: { dms: { token: 'dms-mgr' } } });
    useTab(tabB);
    auth.saveAuthSession({ ...encoder, systemTokens: { stars: { token: 'stars-enc' } } });
    const s = auth.getStoredAuthSession();
    assert.equal(s.contactNumber, '');
    assert.equal(s.systemTokens.dms, undefined);
    assert.equal(s.systemTokens.stars.token, 'stars-enc');
  });

  it('a fresh tab adopts (snapshots) the shared session into its own sessionStorage', () => {
    auth.saveAuthSession(manager);
    useTab(tabB);
    assert.equal(tabB.getItem('authToken'), null);
    assert.equal(auth.getStoredAuthSession().employeeId, 'EMP-1001');
    assert.equal(tabB.getItem('authToken'), 'stars-mgr');
  });

  it("logging out Account B never clears Account A's shared localStorage copy", () => {
    auth.saveAuthSession(manager);
    useTab(tabB);
    auth.saveAuthSession(encoder); // last login wins the shared copy
    auth.clearAuthSession();
    assert.equal(auth.getStoredAuthSession(), null);
    useTab(tabA);
    assert.equal(auth.getStoredAuthSession().employeeId, 'EMP-1001');
  });

  it('clearAuthSession keeps localStorage when it belongs to a different account', () => {
    auth.saveAuthSession(manager);
    useTab(tabB);
    auth.saveAuthSession(encoder);
    // Another tab re-establishes the manager as the shared account
    useTab(tabA);
    auth.saveAuthSession({ ...manager, authToken: 'stars-mgr-2' });
    useTab(tabB);
    auth.clearAuthSession();
    assert.equal(shared.getItem('employeeId'), 'EMP-1001');
    assert.equal(shared.getItem('authToken'), 'stars-mgr-2');
    assert.equal(tabB.getItem('authToken'), null);
  });

  it('same-account logout clears both stores', () => {
    auth.saveAuthSession(manager);
    auth.clearAuthSession();
    assert.equal(shared.getItem('authToken'), null);
    assert.equal(tabA.getItem('authToken'), null);
  });

  it('systemTokens entries set to undefined remove stale subsystem tokens', () => {
    auth.saveAuthSession({ ...manager, systemTokens: { stars: { token: 's' }, dms: { token: 'stale' } } });
    auth.saveAuthSession({ systemTokens: { dms: undefined } });
    const s = auth.getStoredAuthSession();
    assert.equal(s.systemTokens.dms, undefined);
    assert.equal(s.systemTokens.stars.token, 's');
  });
});

describe('Phase 3.1 - dual-token handoff (ssoToken)', () => {
  const params = (url) => new URL(url).searchParams;

  it('adds the live STARS token as ssoToken when DMS has its own (possibly stale) token', () => {
    const url = auth.getSubsystemRedirectUrl('dms', {
      ...manager,
      systemTokens: { stars: { token: 'stars-live' }, dms: { token: 'dms-old', refreshToken: 'dr' } },
      authToken: 'stars-live',
    });
    const p = params(url);
    assert.equal(p.get('token'), 'dms-old');
    assert.equal(p.get('ssoToken'), 'stars-live');
  });

  it('also applies to FOMS', () => {
    const url = auth.getSubsystemRedirectUrl('foms', {
      ...manager,
      authToken: 'stars-live',
      systemTokens: { foms: { token: 'foms-tok' } },
    });
    assert.equal(params(url).get('ssoToken'), 'stars-live');
  });

  it('omits ssoToken when the token sent is already the STARS token', () => {
    const url = auth.getSubsystemRedirectUrl('dms', { ...manager, authToken: 'stars-live' });
    assert.equal(params(url).get('token'), 'stars-live');
    assert.equal(params(url).get('ssoToken'), null);
  });

  it('never adds ssoToken for STARS and routes directly to /dashboard', () => {
    const url = auth.getSubsystemRedirectUrl('stars', {
      ...manager,
      authToken: 'a',
      systemTokens: { stars: { token: 'b' } },
    });
    assert.equal(new URL(url).pathname, '/dashboard');
    assert.equal(params(url).get('ssoToken'), null);
  });
});

describe('Phase 3.2 - companion auth failover and onboarding refresh (source checks)', () => {
  // Companion auth moved from LoginPage.tsx into the shared post-MFA helper.
  const login = read('src/utils/mfaAuthFlow.ts');
  const onboarding = read('src/pages/OnboardingPage.tsx');

  it('raises the companion auth timeout to 8000ms', () => {
    assert.match(login, /COMPANION_AUTH_TIMEOUT_MS = 8000/);
    assert.doesNotMatch(login, /COMPANION_AUTH_TIMEOUT_MS = 4000/);
  });

  it('only fails over to the next candidate on network/timeout/5xx', () => {
    assert.match(login, /isDefinitiveResponse = \(res: Response \| null\): boolean => !!res && res\.status < 500/);
    assert.equal((login.match(/if \(isDefinitiveResponse\(lastResponse\)\) return null;/g) || []).length, 4);
  });

  it('simulated failover: a 401 stops retries, a 503 or network error continues', async () => {
    const isDefinitive = (res) => !!res && res.status < 500;
    const run = async (responses) => {
      let calls = 0;
      for (const r of responses) {
        calls++;
        if (isDefinitive(r)) break;
      }
      return calls;
    };
    assert.equal(await run([{ status: 401 }, { status: 200 }]), 1);
    assert.equal(await run([{ status: 503 }, { status: 200 }]), 2);
    assert.equal(await run([null, { status: 200 }]), 2);
  });

  it('onboarding refreshes DMS/FOMS tokens via login with sso-exchange fallback using the fresh STARS token', () => {
    assert.match(onboarding, /needsDms = allowedUpper\.has\('DMS'\)/);
    assert.match(onboarding, /needsFoms = allowedUpper\.has\('FOMS'\)/);
    assert.match(onboarding, /\/api\/auth\/sso-exchange`, \{ token: freshAuthToken \}/);
    assert.match(onboarding, /updatedSystemTokens\.dms = undefined/);
  });
});

describe('Phase 3.3 - PortalPage logout and tab ownership (source checks)', () => {
  const portal = read('src/pages/PortalPage.tsx');

  it('reads stored identity through the per-tab accessor instead of raw localStorage', () => {
    assert.doesNotMatch(portal, /localStorage\.getItem/);
    assert.match(portal, /getAuthStorageItem\('employeeId'\)/);
  });

  it('?action=logout revokes and clears only this tab session', () => {
    assert.match(portal, /revokeCentralSessions\(getStoredAuthSession\(\), reason/);
    assert.match(portal, /clearAuthSession\(\);\s*\n\s*navigate\(`\/login\?action=logout/);
  });

  it('does not inherit another account subsystem tokens on return', () => {
    assert.match(portal, /isSameUser \? existingStoredSession\?\.systemTokens/);
  });
});

describe('Employee ID canonicalization keeps prefixes (AAA-NNN) for per-tab isolation (EC-13)', () => {
  it('normalizeEmployeeId uppercases and trims but never strips EMP-', () => {
    assert.equal(auth.normalizeEmployeeId('emp-001'), 'EMP-001');
    assert.equal(auth.normalizeEmployeeId('  mgr-001 '), 'MGR-001');
    assert.equal(auth.normalizeEmployeeId('001'), '001');
    assert.equal(auth.normalizeEmployeeId(''), '');
    assert.equal(auth.normalizeEmployeeId(null), '');
  });

  it('keeps EMP-001, MGR-001 and a legacy 001 as different accounts', () => {
    const ids = ['EMP-001', 'MGR-001', '001'].map(auth.normalizeEmployeeId);
    assert.equal(new Set(ids).size, 3);
  });

  it('superadmin 0000 stays recognized and canonical', () => {
    assert.equal(auth.isSuperAdmin('0000'), true);
    assert.equal(auth.normalizeEmployeeId('0000'), '0000');
    assert.equal(auth.normalizeEmployeeId('emp-0000'), '0000');
    assert.equal(auth.isSuperAdmin('EMP-001'), false);
    assert.equal(auth.isSuperAdmin('MGR-001'), false);
  });

  it('exports the full system names used by the Unified Login dropdown', () => {
    assert.deepEqual({ ...auth.SYSTEM_DISPLAY_NAMES }, {
      STARS: 'Speedex Tasks Allocation and Review System',
      DMS: 'Delivery Management System',
      FOMS: 'Financial Operations Management System',
    });
  });

  for (const [first, second] of [['EMP-001', '001'], ['EMP-001', 'MGR-001']]) {
    it(`tabs signed in as ${first} and ${second} keep separate sessions`, () => {
      auth.saveAuthSession({ ...manager, employeeId: first, authToken: `tok-${first}`, systemTokens: { dms: { token: `dms-${first}` } } });
      useTab(tabB);
      auth.saveAuthSession({ ...encoder, employeeId: second, authToken: `tok-${second}` });

      const b = auth.getStoredAuthSession();
      assert.equal(b.employeeId, second);
      assert.equal(b.systemTokens?.dms, undefined, `${second} must not inherit ${first}'s DMS token`);

      useTab(tabA);
      const a = auth.getStoredAuthSession();
      assert.equal(a.employeeId, first);
      assert.equal(a.authToken, `tok-${first}`);
    });
  }
});
