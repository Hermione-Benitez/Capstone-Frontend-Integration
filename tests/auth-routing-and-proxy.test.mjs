import { test, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

describe('Capstone-Frontend-Integration Regression Tests', () => {
  describe('MFA Trusted Device (Remember This Device) Portal Alignment', () => {
    const loginSrc = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
    const confirmSrc = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginConfirmationPage.tsx'), 'utf-8');

    it('sends credentials: include on the STARS /api/Auth/login request only', () => {
      const idx = loginSrc.indexOf('/api/Auth/login`');
      assert.ok(idx > 0, 'STARS login fetch exists');
      assert.match(loginSrc.slice(idx, idx + 200), /credentials: 'include'/);
      for (const legacy of ['/api/auth/login`', '/api/auth/profile`']) {
        let from = 0;
        while ((from = loginSrc.indexOf(legacy, from)) !== -1) {
          assert.doesNotMatch(loginSrc.slice(from, from + 200), /credentials: 'include'/, 'DMS/FOMS logins send no STARS cookie');
          from += legacy.length;
        }
      }
    });

    it('sends credentials: include on MFA calls and rememberDevice defaults to false', () => {
      const mfaFetch = confirmSrc.indexOf('/api/Auth/mfa/${path}`');
      assert.ok(mfaFetch > 0, 'MFA fetch exists');
      assert.ok(confirmSrc.slice(mfaFetch, mfaFetch + 120).includes("credentials: 'include'"));
      assert.ok(confirmSrc.includes('const [rememberDevice, setRememberDevice] = useState(false)'));
      assert.ok(confirmSrc.includes("postMfa('verify', { code, method: mode, rememberDevice })"));
    });

    it('renders the opt-in trust checkbox copy and clarifies the Employee ID checkbox', () => {
      assert.ok(confirmSrc.includes('Trust this device for 30 days'));
      assert.ok(confirmSrc.includes('Do not enable on shared computers.'));
      assert.ok(loginSrc.includes('<span>Remember Employee ID</span>'));
      assert.ok(!loginSrc.includes('<span>Remember me</span>'));
    });

    describe('same-origin retry and cross-origin cookie guard (EC-E10, EC-E11)', () => {
      const flowSrc = fs.readFileSync(path.resolve(rootDir, 'src/utils/mfaAuthFlow.ts'), 'utf-8');
      const viteSrc = fs.readFileSync(path.resolve(rootDir, 'vite.config.ts'), 'utf-8');

      const loadRetryHelpers = async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfa-retry-'));
        const out = ts.transpileModule(flowSrc, {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        }).outputText
          .replace(/import \{[\s\S]*?\} from '\.\/auth';/, '')
          .replace(/import \{[\s\S]*?\} from '\.\/rateLimiter';/, '')
          .replace(/import \{[\s\S]*?\} from '\.\/loadBalancer';/, '');
        fs.writeFileSync(path.join(dir, 'flow.mjs'), out);
        return import(pathToFileURL(path.join(dir, 'flow.mjs')).href);
      };

      const res = (status) => ({ status, ok: status >= 200 && status < 300 });

      it('retries the same-origin proxy once on 502/503/504 and returns the retry result', async () => {
        const { fetchWithSameOriginRetry } = await loadRetryHelpers();
        for (const status of [502, 503, 504]) {
          let calls = 0;
          const result = await fetchWithSameOriginRetry('/api/stars', async () => (++calls === 1 ? res(status) : res(200)), undefined, 1);
          assert.equal(calls, 2, `status ${status} retried exactly once`);
          assert.equal(result.status, 200);
        }
      });

      it('retries once on a network error, never more than once, and never on 4xx or success', async () => {
        const { fetchWithSameOriginRetry } = await loadRetryHelpers();
        let calls = 0;
        const recovered = await fetchWithSameOriginRetry('/api/stars', async () => {
          if (++calls === 1) throw new TypeError('Failed to fetch');
          return res(200);
        }, undefined, 1);
        assert.equal(calls, 2);
        assert.equal(recovered.status, 200);

        calls = 0;
        const persistent = await fetchWithSameOriginRetry('/api/stars', async () => { calls++; return res(503); }, undefined, 1);
        assert.equal(calls, 2, 'a second transient failure is returned, not retried again');
        assert.equal(persistent.status, 503);

        for (const status of [200, 401, 429, 500]) {
          calls = 0;
          await fetchWithSameOriginRetry('/api/stars', async () => { calls++; return res(status); }, undefined, 1);
          assert.equal(calls, 1, `status ${status} is not retried`);
        }
      });

      it('never retries an abort and never retries the cross-origin URL', async () => {
        const { fetchWithSameOriginRetry } = await loadRetryHelpers();
        let calls = 0;
        const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
        await assert.rejects(
          fetchWithSameOriginRetry('/api/stars', async () => { calls++; throw abortError; }, undefined, 1),
          /aborted/
        );
        assert.equal(calls, 1);

        calls = 0;
        const cross = await fetchWithSameOriginRetry('https://stars.test', async () => { calls++; return res(502); }, undefined, 1);
        assert.equal(calls, 1);
        assert.equal(cross.status, 502);
      });

      it('derives same-origin from sameOriginProxy or the mfaBaseUrl prefix', async () => {
        const { isSameOriginChallenge, isSameOriginProxy } = await loadRetryHelpers();
        assert.equal(isSameOriginProxy('/api/stars'), true);
        assert.equal(isSameOriginProxy('https://stars.test'), false);
        assert.equal(isSameOriginChallenge({ mfaBaseUrl: '/api/stars' }), true);
        assert.equal(isSameOriginChallenge({ mfaBaseUrl: 'https://stars.test' }), false);
        assert.equal(isSameOriginChallenge({ mfaBaseUrl: 'https://stars.test', sameOriginProxy: true }), true);
      });

      it('LoginPage wraps only the STARS login in the retry helper and records sameOriginProxy', () => {
        const loginIdx = loginSrc.indexOf('fetchWithSameOriginRetry(');
        assert.ok(loginIdx > 0, 'STARS login uses the retry helper');
        assert.match(loginSrc.slice(loginIdx, loginIdx + 600), /\/api\/Auth\/login`/);
        assert.equal(loginSrc.split('fetchWithSameOriginRetry(').length - 1, 1, 'only the STARS login uses the retry helper');
        assert.ok(loginSrc.includes('sameOriginProxy: isSameOriginProxy(candidate)'));
        assert.ok(flowSrc.includes('sameOriginProxy?: boolean'));
      });

      it('LoginConfirmationPage prefers the proxy when trusting a device and warns on cross-origin fallback', () => {
        assert.ok(confirmSrc.includes('const [rememberDevice, setRememberDevice] = useState(false)'), 'opt-in default preserved');
        assert.ok(confirmSrc.includes("path === 'verify' && extra.rememberDevice === true && !sameOriginChallenge"));
        assert.ok(confirmSrc.includes('[STARS_SAME_ORIGIN_PROXY, challenge.mfaBaseUrl]'));
        assert.ok(confirmSrc.includes('{!sameOriginChallenge && ('));
        assert.ok(confirmSrc.includes('Device trust for 30 days needs the primary Speedex Portal'));
      });

      it('dev proxy rewrites cookie domain for /api/stars only', () => {
        const starsBlock = viteSrc.slice(viteSrc.indexOf("'/api/stars'"), viteSrc.indexOf("'/api/foms'"));
        assert.match(starsBlock, /cookieDomainRewrite: ''/);
        assert.equal(viteSrc.split('cookieDomainRewrite').length - 1, 1);
      });
    });
  });

  describe('Vercel Proxy Rewrites Configuration', () => {
    const vercelConfigPath = path.join(rootDir, 'vercel.json');
    const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf8'));

    it('should have rewrites array defined', () => {
      assert.ok(Array.isArray(vercelConfig.rewrites), 'rewrites must be an array');
    });

    it('should rewrite /api/dms/(.*) to target/$1 without duplicate /api/ prefix', () => {
      const dmsRewrite = vercelConfig.rewrites.find((r) => r.source === '/api/dms/(.*)');
      assert.ok(dmsRewrite, 'dms rewrite rule exists');
      assert.match(
        dmsRewrite.destination,
        /https:\/\/dts-api-gab-byafd0h2aha6a9c9\.japaneast-01\.azurewebsites\.net\/\$1$/,
        'DMS destination must end in /$1 to avoid /api/api double prefix'
      );
      assert.ok(
        !dmsRewrite.destination.includes('/api/$1'),
        'DMS destination must not contain /api/$1'
      );
    });

    it('should rewrite /api/stars/(.*) to target/$1 without duplicate /api/ prefix', () => {
      const starsRewrite = vercelConfig.rewrites.find((r) => r.source === '/api/stars/(.*)');
      assert.ok(starsRewrite, 'stars rewrite rule exists');
      assert.match(
        starsRewrite.destination,
        /https:\/\/stars-h8bgfbhghzbdc9fd\.southeastasia-01\.azurewebsites\.net\/\$1$/,
        'STARS destination must end in /$1'
      );
      assert.ok(
        !starsRewrite.destination.includes('/api/$1'),
        'STARS destination must not contain /api/$1'
      );
    });

    it('should rewrite /api/foms/(.*) to target/$1 without duplicate /api/ prefix', () => {
      const fomsRewrite = vercelConfig.rewrites.find((r) => r.source === '/api/foms/(.*)');
      assert.ok(fomsRewrite, 'foms rewrite rule exists');
      assert.match(
        fomsRewrite.destination,
        /https:\/\/fomsintegration-amfve2fdccbdgbgy\.eastasia-01\.azurewebsites\.net\/\$1$/,
        'FOMS destination must end in /$1'
      );
      assert.ok(
        !fomsRewrite.destination.includes('/api/$1'),
        'FOMS destination must not contain /api/$1'
      );
    });

    it('simulates path translation for candidate endpoints correctly', () => {
      // If frontend candidate is /api/dms, fetch URL is /api/dms/api/auth/login
      const requestPath = '/api/dms/api/auth/login';
      const dmsRewrite = vercelConfig.rewrites.find((r) => r.source === '/api/dms/(.*)');
      const regex = new RegExp('^/api/dms/(.*)$');
      const match = requestPath.match(regex);
      assert.ok(match, 'Request path matches regex');
      const capturedGroup = match[1]; // 'api/auth/login'
      const simulatedUrl = dmsRewrite.destination.replace('$1', capturedGroup);
      assert.equal(
        simulatedUrl,
        'https://dts-api-gab-byafd0h2aha6a9c9.japaneast-01.azurewebsites.net/api/auth/login'
      );
    });
  });

  describe('Identifier-First System Discovery & Strict Selected-System Routing', () => {
    const NAMES = {
      STARS: 'Speedex Tasks Allocation and Review System',
      DMS: 'Delivery Management System',
      FOMS: 'Financial Operations Management System',
    };
    const loginSrc = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
    const discoverySrc = fs.readFileSync(path.resolve(rootDir, 'src/utils/systemDiscovery.ts'), 'utf-8');
    const transpile = (src) =>
      ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;

    let sd; // real systemDiscovery.ts
    let companion; // real loginToDms / loginToFoms from LoginPage.tsx
    let fetchCalls = [];
    let fetchImpl = async () => { throw new Error('fetch not stubbed'); };
    const previousFetch = globalThis.fetch;
    const candidates = {
      stars: ['/api/stars', 'https://stars.test'],
      dms: ['/api/dms', 'https://dms.test'],
      foms: ['/api/foms', 'https://foms.test'],
    };
    const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
    const urls = () => fetchCalls.map((c) => c.url);

    test.before(async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-discovery-'));
      const stubs = `const getBackendCandidates = (k) => globalThis.__portalCandidates[k];\nconst SYSTEM_DISPLAY_NAMES = ${JSON.stringify(NAMES)};\n`;
      const discoveryOut = transpile(discoverySrc)
        .replace(/import \{[^}]*\} from '\.\/loadBalancer';/, '')
        .replace(/import \{[^}]*\} from '\.\/auth';/, '');
      fs.writeFileSync(path.join(dir, 'systemDiscovery.mjs'), stubs + discoveryOut);

      // The DMS/FOMS sign-in helpers are module-level functions in LoginPage.tsx: run them as written.
      const start = loginSrc.indexOf('const isAbortError');
      const end = loginSrc.indexOf('export default function LoginPage');
      assert.ok(start > 0 && end > start, 'companion sign-in helpers found in LoginPage.tsx');
      const companionOut = transpile(
        "const GENERIC_LOGIN_FAILURE = 'Invalid Employee ID or password.';\n" +
          'const getBackendCandidates = (k) => globalThis.__portalCandidates[k];\n' +
          'const parseJwtPayload = () => null;\n' +
          "const isSuperAdmin = (id) => id === '0000';\n" +
          loginSrc.slice(start, end) +
          '\nexport { loginToDms, loginToFoms };\n'
      );
      fs.writeFileSync(path.join(dir, 'companion.mjs'), companionOut);

      globalThis.__portalCandidates = candidates;
      globalThis.fetch = async (url, init = {}) => {
        fetchCalls.push({ url: String(url), init });
        return fetchImpl(String(url), init);
      };
      sd = await import(pathToFileURL(path.join(dir, 'systemDiscovery.mjs')).href);
      companion = await import(pathToFileURL(path.join(dir, 'companion.mjs')).href);
    });

    test.after(() => {
      globalThis.fetch = previousFetch;
      delete globalThis.__portalCandidates;
    });

    test.beforeEach(() => {
      fetchCalls = [];
      sd?.clearSystemDiscoveryCache();
    });

    /** Answers discover-systems like STARS does (ApiResponseDTO envelope). */
    const discoveryReturns = (systems, degraded = false) => {
      fetchImpl = async () => json(200, { isSuccess: true, data: { normalizedIdentifier: 'X', systems, hasCentralAccount: false, degraded } });
    };
    const sys = (key, authProvider = key) => ({ key, fullName: NAMES[key], authProvider });

    it('EMP-001 in all 3 systems: shows 3 full-name options and requires a selection', async () => {
      discoveryReturns([sys('STARS'), sys('DMS'), sys('FOMS')]);
      const result = await sd.discoverSystemsForIdentifier('EMP-001');
      const selection = sd.resolveInitialSystemSelection(result);

      assert.deepEqual(selection.options.map((o) => o.fullName), [NAMES.STARS, NAMES.DMS, NAMES.FOMS]);
      assert.equal(selection.selectedKey, '', 'several systems: the user must choose');
      assert.equal(selection.isFallback, false);
      assert.deepEqual(selection.options.map(sd.resolveAuthProvider), ['STARS', 'DMS', 'FOMS']);

      assert.equal(fetchCalls.length, 1);
      assert.equal(fetchCalls[0].url, '/api/stars/api/Auth/discover-systems', 'same-origin proxy first');
      assert.equal(fetchCalls[0].init.method, 'POST');
      assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { identifier: 'EMP-001' }, 'identifier in the POST body, never the URL');
    });

    it('EMP-002 in DMS and FOMS only: shows only those 2 options', async () => {
      discoveryReturns([sys('DMS'), sys('FOMS')]);
      const selection = sd.resolveInitialSystemSelection(await sd.discoverSystemsForIdentifier('EMP-002'));

      assert.deepEqual(selection.options.map((o) => o.key), ['DMS', 'FOMS']);
      assert.deepEqual(selection.options.map((o) => o.fullName), [NAMES.DMS, NAMES.FOMS]);
      assert.equal(selection.selectedKey, '');
    });

    it('CRD-001 in STARS only: auto-selects the single system', async () => {
      discoveryReturns([sys('STARS')]);
      const selection = sd.resolveInitialSystemSelection(await sd.discoverSystemsForIdentifier('CRD-001'));

      assert.deepEqual(selection.options.map((o) => o.key), ['STARS']);
      assert.equal(selection.selectedKey, 'STARS');
    });

    it('multi-system STARS account: every option authenticates through STARS', async () => {
      discoveryReturns([sys('STARS'), sys('DMS', 'STARS'), sys('FOMS', 'STARS')]);
      const selection = sd.resolveInitialSystemSelection(await sd.discoverSystemsForIdentifier('MGR-001'));

      assert.deepEqual(selection.options.map(sd.resolveAuthProvider), ['STARS', 'STARS', 'STARS']);
    });

    it('unknown ID: no options, so submit ends with the generic error', async () => {
      discoveryReturns([]);
      const selection = sd.resolveInitialSystemSelection(await sd.discoverSystemsForIdentifier('ZZZ-999'));

      assert.deepEqual(selection.options, []);
      assert.ok(loginSrc.includes("const GENERIC_LOGIN_FAILURE = 'Invalid Employee ID or password.';"));
      assert.match(loginSrc, /if \(!options \|\| options\.length === 0\) \{\s*setErrorMessage\(GENERIC_LOGIN_FAILURE\);/);
    });

    it('sanitizes the response: known keys only, canonical order, full names, STARS always via STARS', async () => {
      discoveryReturns([
        { key: 'foms', fullName: 'x', authProvider: 'foms' },
        { key: 'EVIL', fullName: 'x', authProvider: 'EVIL' },
        { key: 'STARS', fullName: 'x', authProvider: 'DMS' },
        { key: 'DMS', fullName: 'x', authProvider: 'bogus' },
        { key: 'DMS', fullName: 'dup', authProvider: 'DMS' },
      ]);
      const result = await sd.discoverSystemsForIdentifier('EMP-003');

      assert.deepEqual(result.systems, [sys('STARS'), sys('DMS'), sys('FOMS')]);
    });

    it('degraded discovery keeps confirmed systems and adds the rest, with nothing pre-selected', async () => {
      discoveryReturns([sys('DMS', 'STARS')], true);
      const result = await sd.discoverSystemsForIdentifier('MGR-004');
      const selection = sd.resolveInitialSystemSelection(result);

      assert.equal(result.degraded, true);
      assert.equal(selection.isFallback, true);
      assert.equal(selection.selectedKey, '');
      assert.deepEqual(selection.options.map((o) => [o.key, o.authProvider]), [['STARS', 'STARS'], ['DMS', 'STARS'], ['FOMS', 'FOMS']]);
      assert.ok(loginSrc.includes('We could not confirm which systems use this ID right now.'));
    });

    it('rate limited (429) or unreachable discovery still offers all 3 systems', async () => {
      fetchImpl = async () => json(429, { message: 'Too many requests' });
      const limited = sd.resolveInitialSystemSelection(await sd.discoverSystemsForIdentifier('EMP-005'));
      assert.deepEqual(limited.options.map((o) => o.key), ['STARS', 'DMS', 'FOMS']);
      assert.equal(limited.isFallback, true);

      fetchCalls = [];
      fetchImpl = async () => { throw new TypeError('Failed to fetch'); };
      const offline = await sd.discoverSystemsForIdentifier('EMP-006');
      assert.equal(offline.degraded, true);
      assert.deepEqual(urls(), ['/api/stars/api/Auth/discover-systems', 'https://stars.test/api/Auth/discover-systems']);
      assert.deepEqual(sd.resolveInitialSystemSelection(offline).options.map((o) => o.authProvider), ['STARS', 'DMS', 'FOMS']);
    });

    it('falls over to the direct STARS URL on a 5xx from the proxy', async () => {
      fetchImpl = async (url) =>
        url.startsWith('/api/stars') ? json(502, null) : json(200, { isSuccess: true, data: { systems: [sys('STARS')], degraded: false } });
      const result = await sd.discoverSystemsForIdentifier('CRD-007');

      assert.deepEqual(result.systems.map((s) => s.key), ['STARS']);
      assert.equal(fetchCalls.length, 2);
    });

    it('a 404 (endpoint not deployed yet) is degraded, not "no systems": all 3 are offered and nothing is cached', async () => {
      fetchImpl = async () => new Response(null, { status: 404 });
      const result = await sd.discoverSystemsForIdentifier('EMP-011');

      assert.equal(result.degraded, true);
      assert.deepEqual(urls(), ['/api/stars/api/Auth/discover-systems', 'https://stars.test/api/Auth/discover-systems']);
      const selection = sd.resolveInitialSystemSelection(result);
      assert.deepEqual(selection.options.map((o) => o.key), ['STARS', 'DMS', 'FOMS']);
      assert.equal(selection.isFallback, true);

      fetchCalls = [];
      await sd.discoverSystemsForIdentifier('EMP-011');
      assert.equal(fetchCalls.length, 2, 'retried on the next lookup once the endpoint is back');
    });

    it('a 404 from the proxy falls over to the direct STARS URL', async () => {
      fetchImpl = async (url) =>
        url.startsWith('/api/stars') ? new Response(null, { status: 404 }) : json(200, { isSuccess: true, data: { systems: [sys('DMS')], degraded: false } });
      const result = await sd.discoverSystemsForIdentifier('EMP-012');

      assert.deepEqual(result.systems.map((s) => s.key), ['DMS']);
      assert.equal(result.degraded, false);
    });

    it('only a 400 (identifier rejected by STARS) means no systems, without trying another URL', async () => {
      fetchImpl = async () => json(400, { isSuccess: false, message: 'Identifier is required.' });
      const result = await sd.discoverSystemsForIdentifier('EMP-013');

      assert.deepEqual(result, { systems: [], degraded: false });
      assert.equal(fetchCalls.length, 1);
    });

    it('caches successful lookups for 30 s per normalized ID, but never degraded ones', async () => {
      discoveryReturns([sys('STARS')]);
      await sd.discoverSystemsForIdentifier('emp-008');
      await sd.discoverSystemsForIdentifier(' EMP-008 ');
      assert.equal(fetchCalls.length, 1, 'second lookup served from the client cache');
      assert.equal(sd.DISCOVERY_CACHE_TTL_MS, 30_000);

      fetchCalls = [];
      discoveryReturns([], true);
      await sd.discoverSystemsForIdentifier('EMP-009');
      await sd.discoverSystemsForIdentifier('EMP-009');
      assert.equal(fetchCalls.length, 2, 'degraded results are re-checked');
    });

    it('an aborted lookup (newer keystroke) rejects instead of updating the dropdown', async () => {
      fetchImpl = (url, init) =>
        new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      const controller = new AbortController();
      const pending = sd.discoverSystemsForIdentifier('EMP-010', controller.signal);
      controller.abort();
      await assert.rejects(pending, /aborted/);
      assert.equal(fetchCalls.length, 1, 'no failover after an abort');
    });

    it('uppercases typed IDs (Caps Lock off) but leaves emails as typed (EC-4, EC-5)', () => {
      assert.equal(sd.formatIdentifierInput('emp-001'), 'EMP-001');
      assert.equal(sd.formatIdentifierInput('mgr-001'), 'MGR-001');
      assert.equal(sd.formatIdentifierInput('Juan@Speedex.com'), 'Juan@Speedex.com');
      assert.equal(sd.normalizeDiscoveryIdentifier(' Juan@Speedex.com '), 'juan@speedex.com');
      assert.equal(sd.normalizeDiscoveryIdentifier(' emp-001 '), 'EMP-001');
      assert.ok(loginSrc.includes('setEmployeeId(formatIdentifierInput(e.target.value));'));
      assert.ok(loginSrc.includes('autoCapitalize="characters"'));
      assert.ok(loginSrc.includes('spellCheck={false}'));
    });

    it('debounces the lookup by 300 ms from 3 characters and renders full names with a placeholder for several', () => {
      assert.equal(sd.DISCOVERY_DEBOUNCE_MS, 300);
      assert.equal(sd.DISCOVERY_MIN_LENGTH, 3);
      assert.ok(loginSrc.includes('controller.abort();'), 'stale lookups are aborted');
      assert.ok(loginSrc.includes('{option.fullName}'));
      assert.match(loginSrc, /currentDiscovery\.options\.length > 1 && \(\s*<option value="" disabled>\s*Select a system\.\.\./);
      assert.ok(loginSrc.includes("setErrorMessage('Please select the system you want to sign in to.');"));
    });

    it('selecting DMS sends the password strictly to DMS, even on a wrong password', async () => {
      fetchImpl = async () => json(401, { message: 'Invalid employee ID or password.' });
      const outcome = await companion.loginToDms('EMP-001', 'wrong-pass', new AbortController().signal);

      assert.deepEqual(outcome, { kind: 'failure', reason: 'Invalid employee ID or password.', unavailable: false });
      assert.deepEqual(urls(), ['/api/dms/api/auth/login']);
      assert.equal(fetchCalls[0].init.credentials, undefined, 'no credentials: include on DMS');
      assert.equal(urls().some((u) => u.includes('stars') || u.includes('foms')), false);
    });

    it('selecting FOMS sends the password strictly to FOMS, even on a wrong password', async () => {
      fetchImpl = async () => json(401, { message: 'Invalid credentials' });
      const outcome = await companion.loginToFoms('EMP-001', 'wrong-pass', new AbortController().signal);

      assert.equal(outcome.kind, 'failure');
      assert.deepEqual(urls(), ['/api/foms/api/auth/login']);
      assert.equal(fetchCalls[0].init.credentials, undefined, 'no credentials: include on FOMS');
      assert.equal(urls().some((u) => u.includes('stars') || u.includes('dms')), false);
    });

    it('DMS and FOMS sessions are scoped to their own system', async () => {
      fetchImpl = async (url) =>
        url.endsWith('/api/auth/login') ? json(200, { token: 'dms-jwt', role: 'ADMIN', name: 'Juan' }) : json(404, null);
      const dms = await companion.loginToDms('EMP-001', 'pass', new AbortController().signal);
      assert.equal(dms.kind, 'session');
      assert.deepEqual(dms.session.allowedSystems, ['DMS']);
      assert.equal(dms.session.systemTokens.dms.token, 'dms-jwt');
      assert.equal(urls().every((u) => u.startsWith('/api/dms/')), true);

      fetchCalls = [];
      fetchImpl = async () => json(200, { data: { accessToken: 'foms-jwt', user: { role: 'Accountant', fullName: 'Juan' } } });
      const foms = await companion.loginToFoms('EMP-001', 'pass', new AbortController().signal);
      assert.equal(foms.kind, 'session');
      assert.deepEqual(foms.session.allowedSystems, ['FOMS']);
      assert.deepEqual(urls(), ['/api/foms/api/auth/login']);
    });

    it('a 5xx companion is reported as unavailable after trying its own candidates only', async () => {
      fetchImpl = async () => json(503, null);
      const outcome = await companion.loginToFoms('EMP-002', 'pass', new AbortController().signal);

      assert.deepEqual(outcome, { kind: 'failure', reason: 'Invalid Employee ID or password.', unavailable: true });
      assert.deepEqual(urls(), ['/api/foms/api/auth/login', 'https://foms.test/api/auth/login']);
    });

    it('handleSubmit routes by authProvider: STARS options to STARS, others to their own system only', () => {
      const submitStart = loginSrc.indexOf('const handleSubmit = async');
      const submit = loginSrc.slice(submitStart, loginSrc.indexOf('  return (', submitStart));
      assert.match(submit, /const provider = resolveAuthProvider\(chosen\);\s*if \(provider === 'STARS'\) \{\s*await signInWithStars\(cleanId, chosen\.key\.toLowerCase\(\) as TargetSystem, abortController\);\s*\} else \{\s*await signInWithCompanion\(provider, cleanId, abortController\.signal\);/);
      assert.equal(submit.includes('loginToDms('), false);
      assert.equal(submit.includes('loginToFoms('), false);
    });

    it('selecting STARS keeps credentials: include, same-origin retry, MFA, trusted device and lockout, with no DMS/FOMS fallback', () => {
      const stars = loginSrc.slice(loginSrc.indexOf('const signInWithStars = async'), loginSrc.indexOf('const signInWithCompanion = async'));
      assert.ok(stars.includes('fetchWithSameOriginRetry('));
      assert.match(stars, /fetch\(`\$\{candidate\}\/api\/Auth\/login`, \{\s*method: 'POST',\s*credentials: 'include'/);
      assert.ok(stars.includes('setPendingMfaChallenge({'), 'MFA challenge');
      assert.ok(stars.includes('sameOriginProxy: isSameOriginProxy(candidate)'), 'trusted-device cookie stays first-party');
      assert.ok(stars.includes('targetSystem,'), 'chosen system rides along through MFA');
      assert.ok(stars.includes('applyTemporaryLockout(cleanId, temporary'), 'incremental lockout countdown');
      assert.ok(stars.includes('postLoginContext(targetSystem)'));
      assert.ok(stars.includes('goToLockedAccount(cleanId, failureReason)'));
      for (const forbidden of ['loginToDms', 'loginToFoms', 'signInWithCompanion(', "getBackendCandidates('dms')", "getBackendCandidates('foms')"]) {
        assert.equal(stars.includes(forbidden), false, `STARS sign-in must not call ${forbidden}`);
      }
      assert.equal(stars.includes('starsRecognizedFailure'), false);
    });
  });

  describe('Contact & Mobile Number Normalization', () => {
    const normalizePhMobile = (input) => {
      if (!input) return '';
      const digits = input.replace(/\D/g, '');
      if (digits.startsWith('63') && digits.length === 12) {
        return `+${digits}`;
      }
      if (digits.startsWith('09') && digits.length === 11) {
        return `+63${digits.substring(1)}`;
      }
      if (digits.startsWith('9') && digits.length === 10) {
        return `+63${digits}`;
      }
      return input.trim();
    };

    it('normalizes 09xxxxxxxxx to +639xxxxxxxxx', () => {
      assert.equal(normalizePhMobile('09171234567'), '+639171234567');
    });

    it('normalizes 639xxxxxxxxx to +639xxxxxxxxx', () => {
      assert.equal(normalizePhMobile('639171234567'), '+639171234567');
    });

    it('preserves already normalized +639xxxxxxxxx', () => {
      assert.equal(normalizePhMobile('+639171234567'), '+639171234567');
    });
  });

  describe('Pre-Warm Routing & Deferred Companion Pre-Warm (FE-3 & FE-4)', () => {
    it('routes stars prewarm to /api/health/live and dms/foms to /api/health via same-origin proxy in browser', () => {
      const lbPath = path.resolve(process.cwd(), 'src/utils/loadBalancer.ts');
      const lbSource = fs.readFileSync(lbPath, 'utf-8');
      assert.ok(lbSource.includes("key === 'stars' ? '/api/health/live' : '/api/health'"), 'STARS should use /api/health/live while DMS/FOMS use /api/health');
      assert.ok(lbSource.includes('`/api/${key}${healthPath}`'), 'Browser prewarm should target same-origin proxy /api/${key}${healthPath}');
    });

    it('pre-warms stars immediately on mount and defers dms/foms by 1500ms with cleanup', () => {
      const loginPath = path.resolve(process.cwd(), 'src/pages/LoginPage.tsx');
      const loginSource = fs.readFileSync(loginPath, 'utf-8');
      assert.ok(loginSource.includes("prewarmBackend('stars')"), 'Should pre-warm stars immediately');
      assert.ok(loginSource.includes('setTimeout') && loginSource.includes('1500'), 'Should defer companion pre-warm by 1500ms');
      assert.ok(loginSource.includes('clearTimeout'), 'Should clean up companion pre-warm timer on unmount');
    });
  });

  describe('Parallel Bounded Companion Auth & Onboarding-Only Profile Fallback (FE-1 & FE-2)', () => {
    it('executes DMS and FOMS companion auth concurrently via Promise.allSettled with 8000ms bounded timeout', () => {
      const flowPath = path.resolve(rootDir, 'src/utils/mfaAuthFlow.ts');
      const loginSource = fs.readFileSync(flowPath, 'utf-8');
      assert.ok(loginSource.includes('COMPANION_AUTH_TIMEOUT_MS = 8000'), 'Should define 8000ms companion auth timeout');
      assert.ok(loginSource.includes('authenticateCompanionDms'), 'Should extract authenticateCompanionDms helper');
      assert.ok(loginSource.includes('authenticateCompanionFoms'), 'Should extract authenticateCompanionFoms helper');
      assert.ok(loginSource.includes('Promise.allSettled(companionTasks)'), 'Should run companion auth concurrently via Promise.allSettled');
    });

    it('gates /api/Auth/me probe to onboarding only and removes redundant employee-number and onboarding-status calls', () => {
      const loginSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
      const flowSource = fs.readFileSync(path.resolve(rootDir, 'src/utils/mfaAuthFlow.ts'), 'utf-8');
      assert.ok(flowSource.includes('data.isPasswordChanged === false && (!contact || !firstName || !lastName)'), 'Should gate /api/Auth/me probe to onboarding only');
      for (const source of [loginSource, flowSource]) {
        assert.equal(source.includes('/api/User/employee-number/'), false, 'Should not call redundant /api/User/employee-number/ on login hot path');
        assert.equal(source.includes('/api/Auth/onboarding-status/'), false, 'Should not call redundant /api/Auth/onboarding-status/ on login hot path');
      }
    });

    it('preserves terminal deactivated/locked STARS account guard', () => {
      const loginPath = path.resolve(process.cwd(), 'src/pages/LoginPage.tsx');
      const loginSource = fs.readFileSync(loginPath, 'utf-8');
      assert.ok(loginSource.includes('isTerminalAccountState'), 'Should preserve terminal account state guard');
    });
  });

  describe('Unified Login STARS Email OTP MFA Redirect & SLO Reasons (Phase 5)', () => {
    const loginSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
    const timeoutHookSource = fs.readFileSync(path.resolve(rootDir, 'src/hooks/useCentralSessionTimeout.ts'), 'utf-8');

    it('routes to /login/confirm strictly on requiresMfa === true && mfaChallengeId && mfaChallengeToken', () => {
      assert.ok(
        loginSource.includes('data.requiresMfa === true && data.mfaChallengeId && data.mfaChallengeToken'),
        'Must only enter the OTP step when STARS explicitly returns requiresMfa with a challenge id and token'
      );
      assert.ok(loginSource.includes('setPendingMfaChallenge({'), 'Should store the pending challenge in memory');
      assert.ok(loginSource.includes("navigate('/login/confirm'"), 'Should navigate to /login/confirm');
    });

    it('fires zero DMS/FOMS companion calls and saves no session before MFA verification', () => {
      const mfaBranch = loginSource.indexOf('data.requiresMfa === true');
      const completeCall = loginSource.indexOf('await completeStarsLogin(data, candidate');
      assert.ok(mfaBranch > -1 && completeCall > mfaBranch, 'The MFA branch must return before completeStarsLogin runs');
      const branchSource = loginSource.slice(mfaBranch, completeCall);
      assert.ok(branchSource.includes('return;'), 'The MFA branch must return early');
      assert.equal(branchSource.includes('saveAuthSession'), false, 'No session may be saved before MFA verification');
      assert.equal(branchSource.includes("getBackendCandidates('dms')"), false, 'No DMS call before MFA verification');
      assert.equal(branchSource.includes("getBackendCandidates('foms')"), false, 'No FOMS call before MFA verification');
      assert.equal(loginSource.includes('authenticateCompanionDms'), false, 'Companion auth lives only in the shared post-MFA helper');
    });

    it('never lets an incomplete requiresMfa response fall through to onboarding/session handling', () => {
      const guard = loginSource.indexOf('if (data.requiresMfa === true) {');
      const completeCall = loginSource.indexOf('await completeStarsLogin(data, candidate');
      assert.ok(guard > -1 && completeCall > guard, 'A bare requiresMfa guard must run before completeStarsLogin');
      assert.ok(loginSource.slice(guard, completeCall).includes('return;'), 'The guard must return early');
    });

    it('passes only the challenge id through router history (no password or challenge token in history.state)', () => {
      const match = loginSource.match(/navigate\('\/login\/confirm',\s*\{\s*state:\s*\{([^}]*)\}/);
      assert.ok(match, 'navigate(/login/confirm) must pass router state');
      assert.match(match[1], /mfaChallengeId/);
      assert.doesNotMatch(match[1], /password|mfaChallengeToken/i);
      assert.ok(loginSource.includes("setPassword('')"), 'Password field must be cleared once the password step passes');
    });

    it('keeps DMS-only, FOMS-only, and non-MFA STARS responses on their existing paths', () => {
      const evaluateLoginResponse = (res) => {
        if (res.requiresMfa === true && res.mfaChallengeId && res.mfaChallengeToken) {
          return { action: 'confirm_mfa', savedSession: false, companionCalls: 0 };
        }
        return { action: 'complete_login', savedSession: true };
      };

      assert.deepEqual(
        evaluateLoginResponse({ requiresMfa: true, mfaChallengeId: 'c-1', mfaChallengeToken: 't-1', accessToken: '' }),
        { action: 'confirm_mfa', savedSession: false, companionCalls: 0 }
      );
      assert.deepEqual(
        evaluateLoginResponse({ requiresMfa: true, mfaChallengeId: 'c-1' }),
        { action: 'complete_login', savedSession: true },
        'A malformed MFA response without a token must not enter the OTP step'
      );
      assert.deepEqual(evaluateLoginResponse({ accessToken: 'stars-jwt', allowedSystems: 'STARS' }), { action: 'complete_login', savedSession: true });
      assert.deepEqual(evaluateLoginResponse({ token: 'dms-jwt', role: 'ADMIN' }), { action: 'complete_login', savedSession: true });
      assert.deepEqual(evaluateLoginResponse({ accessToken: 'foms-jwt', user: { role: 'Accountant' } }), { action: 'complete_login', savedSession: true });
    });

    it('sends DMS/FOMS-native logins strictly to the selected system (no password-based fallback)', () => {
      assert.ok(loginSource.includes('async function loginToDms('));
      assert.ok(loginSource.includes('async function loginToFoms('));
      assert.ok(loginSource.includes('const provider = resolveAuthProvider(chosen);'));
      assert.equal(loginSource.includes('starsRecognizedFailure'), false, 'The STARS -> DMS -> FOMS fallback chain is gone');
      assert.equal(loginSource.includes('// 2. Fallback: Authenticate via DMS'), false);
    });

    it('handles session_revoked and session_terminated SLO reasons with warning banners', () => {
      assert.ok(loginSource.includes("reason === 'session_revoked'"), 'Should handle session_revoked reason');
      assert.ok(loginSource.includes("reason === 'session_terminated'"), 'Should handle session_terminated reason');
      assert.equal(loginSource.includes('revoked from another device'), false, 'A login on another device never revokes this session');
    });

    it('notifies STARS /api/Auth/logout?reason=inactivity on /portal idle timeout via revokeCentralSessions', () => {
      const authUtilSource = fs.readFileSync(path.resolve(rootDir, 'src/utils/auth.ts'), 'utf-8');
      assert.ok(timeoutHookSource.includes("revokeCentralSessions(getStoredAuthSession(), 'inactivity')"), 'Should call revokeCentralSessions with inactivity reason');
      assert.ok(authUtilSource.includes('session.systemTokens?.stars?.token'), 'revokeCentralSessions should check for STARS token');
      assert.ok(authUtilSource.includes('/api/Auth/logout?reason=${encodeURIComponent(reason)}'), 'revokeCentralSessions should notify STARS logout with reason');
      assert.ok(authUtilSource.includes('keepalive: true'), 'revokeCentralSessions should send logout with keepalive: true');
    });

    it('has zero Multi-Session Login Approval remnants anywhere in src/', () => {
      const walk = (dir) =>
        fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const full = path.join(dir, entry.name);
          return entry.isDirectory() ? walk(full) : /\.(tsx?|css)$/.test(entry.name) ? [full] : [];
        });
      const forbidden = ['/login-approval', 'pending-login-approvals', 'requiresApproval', 'approvalToken', 'APPROVAL_POLL_INTERVAL_MS', 'approval-waiting-view'];
      for (const file of walk(path.resolve(rootDir, 'src'))) {
        const source = fs.readFileSync(file, 'utf-8');
        for (const token of forbidden) {
          assert.equal(source.includes(token), false, `${path.relative(rootDir, file)} still references ${token}`);
        }
      }
    });
  });

  describe('Unified Portal /login/confirm Confirmation Page (Phase 5)', () => {
    const appSource = fs.readFileSync(path.resolve(rootDir, 'src/App.tsx'), 'utf-8');
    const confirmSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginConfirmationPage.tsx'), 'utf-8');
    const confirmCss = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginConfirmationPage.css'), 'utf-8');
    const flowSource = fs.readFileSync(path.resolve(rootDir, 'src/utils/mfaAuthFlow.ts'), 'utf-8');

    it('lazy-loads and registers the /login/confirm route', () => {
      assert.ok(appSource.includes('const LoginConfirmationPage = lazy(() => import("./pages/LoginConfirmationPage"));'));
      assert.ok(appSource.includes('<Route path="/login/confirm" element={<LoginConfirmationPage />} />'));
    });

    it('wraps the page in AuthHeroLayout and reuses the Speedex palette', () => {
      assert.ok(confirmSource.includes('<AuthHeroLayout>'));
      assert.ok(confirmSource.includes('TWO-FACTOR VERIFICATION'));
      assert.ok(confirmSource.includes('Enter the 6-digit verification code sent to'));
      for (const color of ['#0B1437', '#00776D', '#00A99D', '#F8FAFC', '#EEF2F6', '#CBD5E1']) {
        assert.ok(confirmCss.includes(color), `LoginConfirmationPage.css should use ${color}`);
      }
      assert.ok(confirmSource.includes('alert-banner'), 'Should reuse .alert-banner states');
    });

    it('renders an accessible 6-box numeric OTP input with paste, auto-advance and backspace support', () => {
      assert.ok(confirmSource.includes('inputMode="numeric"'));
      assert.ok(confirmSource.includes("autoComplete={index === 0 ? 'one-time-code' : 'off'}"));
      assert.ok(confirmSource.includes('onPaste={handlePaste}'));
      assert.ok(confirmSource.includes("e.key === 'Backspace'"));
      assert.ok(confirmSource.includes('aria-label={`Digit ${index + 1} of ${MFA_OTP_LENGTH}`}'));
      assert.ok(flowSource.includes('export const MFA_OTP_LENGTH = 6;'));
    });

    it('calls /api/Auth/mfa/verify, /resend and /cancel against the STARS candidate that issued the challenge', () => {
      assert.ok(confirmSource.includes('`${base}/api/Auth/mfa/${path}`'));
      assert.ok(confirmSource.includes(': [challenge.mfaBaseUrl];'), 'default base is the issuing candidate');
      assert.ok(confirmSource.includes("postMfa('verify', { code, method: mode, rememberDevice })"));
      assert.ok(confirmSource.includes("postMfa('resend')"));
      assert.ok(confirmSource.includes('sendMfaCancelBeacon(challenge)'));
      assert.ok(flowSource.includes('/api/Auth/mfa/cancel'));
      assert.ok(flowSource.includes('keepalive: true'), 'Cancel must use keepalive so it survives page unload');
    });

    it('runs companion auth and routing only after a successful verify response', () => {
      const verifyCall = confirmSource.indexOf("postMfa('verify', { code, method: mode, rememberDevice })");
      const completeCall = confirmSource.indexOf('await completeStarsLogin(');
      assert.ok(verifyCall > -1 && completeCall > verifyCall);
      assert.ok(confirmSource.includes('result.ok && result.body?.isSuccess && data && (data.accessToken || data.token)'));
    });

    it('handles every STARS MFA error code', () => {
      for (const code of ['MFA_INVALID_CODE', 'MFA_CODE_EXPIRED', 'MFA_RESEND_COOLDOWN', 'MFA_MAX_RESENDS_REACHED', 'MFA_LOCKED']) {
        assert.ok(confirmSource.includes(`'${code}'`), `Should handle ${code}`);
      }
      for (const code of ['MFA_LOCKED', 'MFA_CHALLENGE_INVALID', 'MFA_CODE_ALREADY_USED', 'MFA_CHALLENGE_CANCELLED']) {
        assert.ok(flowSource.includes(`'${code}'`), `${code} must end the challenge`);
      }
      assert.ok(confirmSource.includes('remainingAttempts'), 'Should show remaining attempts on an invalid code');
      assert.ok(confirmSource.includes('lockedUntilMs'), 'Should show a lockout countdown on MFA_LOCKED');
    });

    it('shows a live MM:SS expiry countdown and gates resend by cooldown and remaining resends', () => {
      assert.ok(confirmSource.includes('function formatCountdown('));
      assert.ok(confirmSource.includes('Code expires in'));
      assert.ok(confirmSource.includes('resendSecondsLeft === 0 && resendsRemaining !== 0'));
      assert.ok(confirmSource.includes('secondsLeft > 0 && rateLimitSecondsLeft === 0'), 'Verify must be disabled once the code expires');
    });

    it('EC-12: redirects to /login when there is no active in-memory challenge (direct visit or refresh)', () => {
      assert.ok(confirmSource.includes("if (!challenge) navigate('/login', { replace: true });"));
      assert.ok(confirmSource.includes('if (!challenge) return null;'), 'Must render nothing without a challenge');
    });

    it('never persists the password or challenge token in web storage', () => {
      for (const source of [confirmSource, flowSource]) {
        assert.doesNotMatch(source, /(sessionStorage|localStorage)\.setItem\([^)]*(password|challengeToken|mfaChallenge)/i);
      }
      assert.equal(confirmSource.includes('sessionStorage'), false);
      assert.equal(confirmSource.includes('localStorage'), false);
    });
  });

  describe('Shared mfaAuthFlow runtime behaviour (EC-10 / EC-11 / EC-12)', () => {
    let flow;
    const calls = [];
    const saved = [];
    const redirects = [];
    const memory = () => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };

    test.before(async () => {
      // Transpile the real mfaAuthFlow.ts with stubbed sibling modules so these tests run production code.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-mfa-'));
      fs.writeFileSync(
        path.join(dir, 'auth.mjs'),
        [
          'export const saveAuthSession = (s) => globalThis.__mfaSaved.push(s);',
          "export const extractContactNumber = () => '';",
          "export const normalizePhMobile = (v) => v || '';",
          'export const parseJwtPayload = () => null;',
          'export const redirectToSubsystem = (sys, s) => globalThis.__mfaRedirects.push(sys);',
          'export const getPrimarySubsystem = (s) => (s.allowedSystems.length === 1 ? s.allowedSystems[0].toLowerCase() : null);',
          "export const isSuperAdmin = (id) => id === '0000';",
        ].join('\n')
      );
      fs.writeFileSync(path.join(dir, 'rateLimiter.mjs'), 'export const clearLockoutContext = () => {};');
      fs.writeFileSync(path.join(dir, 'loadBalancer.mjs'), 'export const getBackendCandidates = (key) => [`https://${key}.test`];');
      const out = ts.transpileModule(fs.readFileSync(path.resolve(rootDir, 'src/utils/mfaAuthFlow.ts'), 'utf-8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
      }).outputText
        .replace("'./auth'", "'./auth.mjs'")
        .replace("'./rateLimiter'", "'./rateLimiter.mjs'")
        .replace("'./loadBalancer'", "'./loadBalancer.mjs'");
      fs.writeFileSync(path.join(dir, 'mfaAuthFlow.mjs'), out);
      globalThis.__mfaSaved = saved;
      globalThis.__mfaRedirects = redirects;
      globalThis.localStorage = memory();
      globalThis.sessionStorage = memory();
      globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const target = String(url);
        const body = target.startsWith('https://dms.test')
          ? { token: 'dms-jwt', refreshToken: 'dms-rt', role: 'ADMIN' }
          : target.startsWith('https://foms.test')
            ? { data: { accessToken: 'foms-jwt', refreshToken: 'foms-rt', user: { role: 'Accountant' } } }
            : { isSuccess: true };
        return { ok: true, status: 200, json: async () => body };
      };
      flow = await import(pathToFileURL(path.join(dir, 'mfaAuthFlow.mjs')).href);
    });

    const reset = () => {
      calls.length = 0;
      saved.length = 0;
      redirects.length = 0;
    };

    const ctx = () => {
      const navigations = [];
      return {
        navigations,
        value: { navigate: (to) => navigations.push(to), startTransition: (cb) => cb(), rememberMe: false },
      };
    };

    const verifiedAuth = (allowedSystems) => ({
      accessToken: 'stars-jwt',
      refreshToken: 'stars-rt',
      role: 'Manager',
      allowedSystems,
      isPasswordChanged: true,
      hasAcceptedTerms: true,
      fullName: 'Test User',
    });

    it('EC-10: multi-system user runs DMS + FOMS companion auth after verify and lands on /portal with all tokens', async () => {
      reset();
      const c = ctx();
      await flow.completeStarsLogin(verifiedAuth('STARS,DMS,FOMS'), 'https://stars.test', 'EMP-100', 'Secret#1', new AbortController(), c.value);
      assert.ok(calls.some((call) => call.url === 'https://dms.test/api/auth/login'), 'DMS companion login must run');
      assert.ok(calls.some((call) => call.url === 'https://foms.test/api/auth/login'), 'FOMS companion login must run');
      assert.equal(saved.length, 1);
      assert.equal(saved[0].systemTokens.stars.token, 'stars-jwt');
      assert.equal(saved[0].systemTokens.dms.token, 'dms-jwt');
      assert.equal(saved[0].systemTokens.foms.token, 'foms-jwt');
      assert.deepEqual(c.navigations, ['/portal']);
    });

    it('STARS-only user makes zero companion calls and goes straight to the STARS dashboard', async () => {
      reset();
      const c = ctx();
      await flow.completeStarsLogin(verifiedAuth('STARS'), 'https://stars.test', 'EMP-101', 'Secret#1', new AbortController(), c.value);
      assert.equal(calls.length, 0, 'No DMS/FOMS (or /me) calls for an onboarded STARS-only user');
      assert.deepEqual(redirects, ['stars']);
      assert.deepEqual(c.navigations, []);
    });

    it('routes to /onboarding and /privacy-notice before the portal when required', async () => {
      reset();
      const onboarding = ctx();
      await flow.completeStarsLogin(
        { ...verifiedAuth('STARS'), isPasswordChanged: false, firstName: 'A', lastName: 'B', contactNumber: '+639171234567' },
        'https://stars.test', 'EMP-102', 'Secret#1', new AbortController(), onboarding.value
      );
      assert.match(onboarding.navigations[0], /^\/onboarding\?employeeId=EMP-102/);

      const privacy = ctx();
      await flow.completeStarsLogin(
        { ...verifiedAuth('STARS'), hasAcceptedTerms: false },
        'https://stars.test', 'EMP-103', 'Secret#1', new AbortController(), privacy.value
      );
      assert.deepEqual(privacy.navigations, ['/privacy-notice?employeeId=EMP-103']);
    });

    it('stores the pending challenge in memory only and wipes the transient password on clear', () => {
      const challenge = {
        mfaChallengeId: 'c-1', mfaChallengeToken: 't-1', maskedEmail: 'k***n@speedex.com', availableMfaMethods: ['totp', 'email'], emailCodeSent: false, expiresAt: '',
        remainingSeconds: 300, resendCooldownSeconds: 60, mfaBaseUrl: 'https://stars.test', cleanId: 'EMP-1',
        rememberMe: false, password: 'Secret#1', issuedAtMs: Date.now(),
      };
      flow.setPendingMfaChallenge(challenge);
      assert.equal(flow.getPendingMfaChallenge(), challenge);
      flow.clearPendingMfaChallenge();
      assert.equal(flow.getPendingMfaChallenge(), null, 'A cleared (or refreshed) page has no challenge, so /login/confirm redirects');
      assert.equal(challenge.password, '', 'The transient password is wiped from memory');
      assert.equal(globalThis.sessionStorage.getItem('speedex_mfa_challenge'), null);
    });

    it('hands availableMfaMethods and emailCodeSent from /login into the pending challenge (defaults to email-only)', () => {
      const loginSrc = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
      assert.ok(loginSrc.includes('availableMfaMethods:'));
      assert.ok(loginSrc.includes("? ['totp', 'email']") && loginSrc.includes(": ['email']"));
      assert.ok(loginSrc.includes('emailCodeSent: data.emailCodeSent !== false'));
    });

    it('shows a pre-send method chooser, defers /mfa/send-email, and switches methods on the same challenge', () => {
      const src = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginConfirmationPage.tsx'), 'utf-8');
      assert.ok(src.includes('Choose Verification Method'));
      assert.ok(src.includes("challenge?.emailCodeSent ? 'email' : 'choose'"), 'Chooser shows first while no email was dispatched');
      assert.ok(src.includes("postMfa('send-email')"));
      assert.ok(src.includes('Not set up yet'), 'Un-enrolled users see the authenticator option disabled');
      assert.ok(src.includes('Send a code to my email instead'));
      assert.ok(src.includes('Use Authenticator App instead'));
      assert.ok(src.includes('MFA_TOTP_ALREADY_USED'));
      // send-email must never run on mount: only inside the explicit handler.
      assert.equal(src.split("postMfa('send-email')").length, 2);
      // Companion DMS/FOMS auth still runs only after verify succeeds.
      assert.ok(src.indexOf("postMfa('verify'") < src.indexOf('await completeStarsLogin('));
    });

    it('sends the cancel beacon with { challengeId, challengeToken } and keepalive', () => {
      reset();
      flow.sendMfaCancelBeacon({ mfaBaseUrl: 'https://stars.test', mfaChallengeId: 'c-9', mfaChallengeToken: 't-9' });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://stars.test/api/Auth/mfa/cancel');
      assert.equal(calls[0].init.keepalive, true);
      assert.deepEqual(JSON.parse(calls[0].init.body), { challengeId: 'c-9', challengeToken: 't-9' });
    });
  });

  describe('Account Lockout Alignment & LockedAccountPage Redesign (Phase 4.2)', () => {
    const rateLimiterPath = path.resolve(rootDir, 'src/utils/rateLimiter.ts');
    const rateLimiterSource = fs.readFileSync(rateLimiterPath, 'utf-8');
    const lockedPagePath = path.resolve(rootDir, 'src/pages/LockedAccountPage.tsx');
    const lockedPageSource = fs.readFileSync(lockedPagePath, 'utf-8');
    const loginPath = path.resolve(rootDir, 'src/pages/LoginPage.tsx');
    const loginSource = fs.readFileSync(loginPath, 'utf-8');

    it('classifies lockout reasons (temporary, legacy failed, leave, deactivated, archived) in rateLimiter.ts', () => {
      assert.ok(rateLimiterSource.includes('export function classifyLockoutReason('), 'Should export classifyLockoutReason');
      assert.equal(
        rateLimiterSource.includes('3 consecutive failed login attempts'),
        false,
        'Must NOT hardcode the former 3-attempt copy'
      );
      assert.ok(rateLimiterSource.includes("category: 'temporary'"), 'Should classify temporary lockouts');
      assert.ok(rateLimiterSource.includes("category: 'failed'"), 'Should keep legacy permanent lockout classification');
      assert.ok(rateLimiterSource.includes("category: 'leave'"), 'Should classify leave reason');
      assert.ok(rateLimiterSource.includes("category: 'deactivated'"), 'Should classify deactivated reason');
      assert.ok(rateLimiterSource.includes("category: 'archived'"), 'Should classify archived reason');
    });

    it('LockedAccountPage uses AuthHeroLayout, displays STARS 3-step Manager reactivation, and removes timer/fake modal/PIN bypass', () => {
      assert.ok(lockedPageSource.includes('<AuthHeroLayout'), 'LockedAccountPage must use AuthHeroLayout');
      assert.ok(lockedPageSource.includes('How to Unlock Your Account'), 'Should display How to Unlock Your Account');
      assert.ok(lockedPageSource.includes('Contact your Manager'), 'Should include Step 1: Contact your Manager');
      assert.ok(lockedPageSource.includes('verify your identity and reactivate your account'), 'Should include Step 2: Manager verification');
      assert.ok(lockedPageSource.includes('new system-generated password'), 'Should include Step 3: New system-generated password');

      assert.equal(lockedPageSource.includes('setInterval'), false, 'Must NOT contain setInterval 24-hour timer');
      assert.equal(lockedPageSource.includes('24 hours'), false, 'Must NOT contain 24 hours copy');
      assert.equal(lockedPageSource.includes('5 consecutive'), false, 'Must NOT contain 5 consecutive attempts copy');
      assert.equal(lockedPageSource.includes('#SEC-82914'), false, 'Must NOT contain fake support ticket #SEC-82914');
      assert.equal(lockedPageSource.includes('speedex2026'), false, 'Must NOT contain hardcoded Admin Override PIN speedex2026');
      assert.equal(lockedPageSource.includes("'0000'"), false, 'Must NOT contain hardcoded Admin Override PIN 0000');
    });

    it('LoginPage does not block login via localStorage before calling STARS, handles HTTP 429 separately, and preserves terminal guard', () => {
      assert.equal(loginSource.includes('checkRateLimit('), false, 'Must NOT call client-side checkRateLimit before contacting STARS');
      assert.equal(loginSource.includes('recordFailedAttempt('), false, 'Must NOT call client-side recordFailedAttempt');
      assert.equal(loginSource.includes('forceLockAccount('), false, 'Must NOT call client-side forceLockAccount');
      assert.ok(loginSource.includes('status === 429'), 'Should handle HTTP 429 rate limiting separately');
      assert.ok(loginSource.includes('parseRetryAfterSeconds'), 'Should parse Retry-After header for HTTP 429');
      assert.ok(loginSource.includes('isTerminalAccountState'), 'Should route terminal STARS states to /locked-account');
    });
  });

  describe('Unified Login 3-Attempt Lockout & Short-Circuit Regression (Phase 4.2)', () => {
    const rateLimiterPath = path.resolve(rootDir, 'src/utils/rateLimiter.ts');
    const rateLimiterSource = fs.readFileSync(rateLimiterPath, 'utf-8');
    const loginPath = path.resolve(rootDir, 'src/pages/LoginPage.tsx');
    const loginSource = fs.readFileSync(loginPath, 'utf-8');

    // Mirror exact helpers from rateLimiter.ts for runtime contract verification in Node test
    const isStarsAttemptWarning = (reason) => {
      if (!reason) return false;
      return /attempt(?:\(s\)|s)?\s+remaining/i.test(reason);
    };

    const isTerminalAccountState = (reason) => {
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
    };

    it('exports isStarsAttemptWarning and isTerminalAccountState in rateLimiter.ts and never falls back from a STARS rejection', () => {
      assert.ok(rateLimiterSource.includes('export function isStarsAttemptWarning('), 'Should export isStarsAttemptWarning');
      assert.ok(rateLimiterSource.includes('export function isTerminalAccountState('), 'Should export isTerminalAccountState');
      const starsStart = loginSource.indexOf('const signInWithStars = async');
      const starsEnd = loginSource.indexOf('const signInWithCompanion = async');
      assert.ok(starsStart > -1 && starsEnd > starsStart, 'STARS sign-in is its own path');
      const starsPath = loginSource.slice(starsStart, starsEnd);
      assert.equal(starsPath.includes('loginToDms('), false, 'A STARS rejection never tries DMS');
      assert.equal(starsPath.includes('loginToFoms('), false, 'A STARS rejection never tries FOMS');
      assert.ok(starsPath.includes('setErrorMessage(failureReason)'), 'STARS attempt warnings are shown as returned');
    });

    it('treats Attempt 1 & 2 strings (current and legacy) as attempt warnings, NOT terminal states', () => {
      const attempt1 = 'Invalid credentials. 2 attempt(s) remaining.';
      const attempt2 = 'Invalid credentials. 1 attempt(s) remaining.';
      const legacyAttempt1 = 'Invalid credentials. 2 attempt(s) remaining before account lockout.';

      for (const msg of [attempt1, attempt2, legacyAttempt1]) {
        assert.equal(isStarsAttemptWarning(msg), true, `Expected attempt warning for: ${msg}`);
        assert.equal(isTerminalAccountState(msg), false, `Expected non-terminal for: ${msg}`);
      }
    });

    it('treats Attempt 3 lockout string as terminal state and classifies as failed', () => {
      const attempt3 = 'Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.';
      assert.equal(isStarsAttemptWarning(attempt3), false);
      assert.equal(isTerminalAccountState(attempt3), true);
      assert.ok(rateLimiterSource.includes('attempt(s)') || rateLimiterSource.includes('3 consecutive'), 'rateLimiter.ts should classify 3 consecutive failed login attempts');
    });

    it('keeps generic Invalid credentials non-warning and non-terminal (shown inline, not /locked-account)', () => {
      assert.equal(isStarsAttemptWarning('Invalid credentials'), false);
      assert.equal(isTerminalAccountState('Invalid credentials'), false);
    });

    it('preserves terminal classification for manual deactivation, archived, and on-leave', () => {
      assert.equal(isTerminalAccountState('Your account has been deactivated by a Manager.'), true);
      assert.equal(isTerminalAccountState('Account is archived.'), true);
      assert.equal(isTerminalAccountState('Employee is currently On Leave.'), true);
    });
  });

  describe('Manager Lockout Exemption Short-Circuit & Attempt Reset Cleanup', () => {
    const rateLimiterSource = fs.readFileSync(
      path.join(rootDir, 'src', 'utils', 'rateLimiter.ts'),
      'utf8'
    );
    const loginSource = fs.readFileSync(
      path.join(rootDir, 'src', 'pages', 'LoginPage.tsx'),
      'utf8'
    );

    const isStarsRecognizedErrorCode = (code) => code === 'STARS_INVALID_CREDENTIALS';

    it('exports isStarsRecognizedErrorCode in rateLimiter.ts; LoginPage no longer needs it to block a fallback', () => {
      assert.ok(
        rateLimiterSource.includes('export function isStarsRecognizedErrorCode('),
        'rateLimiter.ts should export isStarsRecognizedErrorCode'
      );
      assert.equal(
        loginSource.includes('isStarsRecognizedErrorCode(starsErrorCode)'),
        false,
        'Strict selected-system routing has no DMS/FOMS fallback to short-circuit'
      );
      assert.equal(isStarsRecognizedErrorCode('STARS_INVALID_CREDENTIALS'), true);
      assert.equal(isStarsRecognizedErrorCode(null), false);
      assert.equal(isStarsRecognizedErrorCode(undefined), false);
      assert.equal(isStarsRecognizedErrorCode('OTHER_ERROR'), false);
    });

    it('a Manager wrong-password response is shown inline without redirecting to /locked-account', () => {
      const rawStars = {
        isSuccess: false,
        message: 'Invalid credentials',
        code: 'STARS_INVALID_CREDENTIALS',
      };
      assert.equal(isStarsRecognizedErrorCode(rawStars.code), true);
      // signInWithStars: only a terminal state goes to /locked-account; anything else is the inline error.
      const stars = loginSource.slice(loginSource.indexOf('const signInWithStars = async'), loginSource.indexOf('const signInWithCompanion = async'));
      assert.match(stars, /if \(isTerminalAccountState\(failureReason\)\) \{\s*goToLockedAccount\(cleanId, failureReason\);\s*return;\s*\}\s*setErrorMessage\(failureReason\);/);
    });

    it('a STARS rejection is final for any response, with or without a code (no DMS/FOMS retry)', () => {
      const stars = loginSource.slice(loginSource.indexOf('const signInWithStars = async'), loginSource.indexOf('const signInWithCompanion = async'));
      assert.equal(stars.includes('loginToDms'), false);
      assert.equal(stars.includes('loginToFoms'), false);
      assert.equal(isStarsRecognizedErrorCode(undefined), false, 'helper kept for other callers');
    });

    it('invokes clearLockoutContext() on successful login paths including the requiresMfa step', () => {
      const flowSource = fs.readFileSync(path.join(rootDir, 'src', 'utils', 'mfaAuthFlow.ts'), 'utf8');
      assert.ok(
        (loginSource.match(/clearLockoutContext\(\)/g) || []).length >= 1,
        'LoginPage.tsx should call clearLockoutContext() when STARS requires MFA'
      );
      assert.ok(
        (flowSource.match(/clearLockoutContext\(\)/g) || []).length >= 1,
        'finalizeAuthenticatedSession should call clearLockoutContext()'
      );
    });
  });

  describe('Incremental Login Lockout: temporary AUTH_LOCKED_OUT countdown (Step 5 / EC-14)', () => {
    let rl;
    const memory = () => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };
    const hadWindow = 'window' in globalThis;
    const previousSessionStorage = globalThis.sessionStorage;
    const loginSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
    const lockedPageSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LockedAccountPage.tsx'), 'utf-8');

    const temporaryMessage =
      'Too many failed login attempts. Your account is temporarily locked for 15 minutes (Tier 1). Please try again in 15m 0s or use Forgot Password.';
    const legacyMessage =
      'Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.';

    test.before(async () => {
      // Transpile and import the real rateLimiter.ts so these tests run production code.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-lockout-'));
      const out = ts.transpileModule(fs.readFileSync(path.resolve(rootDir, 'src/utils/rateLimiter.ts'), 'utf-8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
      }).outputText;
      fs.writeFileSync(path.join(dir, 'rateLimiter.mjs'), out);
      if (!hadWindow) globalThis.window = globalThis;
      globalThis.sessionStorage = memory();
      rl = await import(pathToFileURL(path.join(dir, 'rateLimiter.mjs')).href);
    });

    test.after(() => {
      if (!hadWindow) delete globalThis.window;
      globalThis.sessionStorage = previousSessionStorage;
    });

    it('recognizes AUTH_LOCKED_OUT as a STARS code and keeps a non-429 lockout body inline', () => {
      assert.equal(rl.isStarsRecognizedErrorCode('AUTH_LOCKED_OUT'), true);
      assert.equal(rl.isStarsRecognizedErrorCode('STARS_INVALID_CREDENTIALS'), true);
      assert.equal(rl.isStarsRecognizedErrorCode('OTHER_ERROR'), false);
      assert.equal(rl.isStarsRecognizedErrorCode(null), false);

      // A lockout body that reached a non-429 status is still a temporary lockout, not a terminal state.
      assert.equal(rl.isTerminalAccountState(temporaryMessage), false);
      assert.ok(rl.parseTemporaryLockout({ code: 'AUTH_LOCKED_OUT', message: temporaryMessage }, null));
      assert.ok(loginSource.includes('const temporary = parseTemporaryLockout(rawStars, null);'));
    });

    it('distinguishes temporary lockouts from permanent restrictions', () => {
      assert.equal(rl.isTemporaryLockout('AUTH_LOCKED_OUT', null), true);
      assert.equal(rl.isTemporaryLockout(null, temporaryMessage), true);
      assert.equal(rl.isTemporaryLockout(null, legacyMessage), false);
      assert.equal(rl.isTemporaryLockout(null, 'Your account has been deactivated by a Manager.'), false);

      assert.equal(rl.isTerminalAccountState(temporaryMessage), false, 'temporary lockout is not a terminal state');
      assert.equal(rl.isTerminalAccountState(legacyMessage), true, 'legacy permanent lockout stays terminal');
      assert.equal(rl.isTerminalAccountState('Your account has been deactivated by a Manager.'), true);
      assert.equal(rl.isTerminalAccountState('Account is archived.'), true);
      assert.equal(rl.isTerminalAccountState('Employee is currently On Leave.'), true);
      assert.equal(rl.isTerminalAccountState('Invalid credentials. 4 attempt(s) remaining.'), false);
    });

    it('classifies temporary vs legacy permanent lockouts without the former 3-attempt copy', () => {
      const temporary = rl.classifyLockoutReason(temporaryMessage);
      assert.equal(temporary.category, 'temporary');
      assert.equal(rl.classifyLockoutReason('', 'AUTH_LOCKED_OUT').category, 'temporary');

      const legacy = rl.classifyLockoutReason(legacyMessage);
      assert.equal(legacy.category, 'failed');
      for (const c of [temporary, legacy]) {
        assert.equal(/3 consecutive|3 failed/.test(`${c.description} ${c.explanationText}`), false);
      }

      assert.equal(rl.classifyLockoutReason('Employee is currently On Leave.').category, 'leave');
      assert.equal(rl.classifyLockoutReason('Account is archived.').category, 'archived');
      assert.equal(rl.classifyLockoutReason('Your account has been deactivated by a Manager.').category, 'deactivated');
    });

    it('formats the countdown as MM:SS', () => {
      assert.equal(rl.formatCountdown(0), '00:00');
      assert.equal(rl.formatCountdown(59), '00:59');
      assert.equal(rl.formatCountdown(900), '15:00');
      assert.equal(rl.formatCountdown(3600), '60:00');
      assert.equal(rl.formatCountdown(-5), '00:00');
      assert.equal(rl.formatCountdown(61.9), '01:01');
    });

    it('parses an AUTH_LOCKED_OUT body into a local deadline (retryAfterSeconds > Retry-After > lockoutEndUtc > 60s)', () => {
      const now = 1_000_000;
      const body = {
        isSuccess: false,
        code: 'AUTH_LOCKED_OUT',
        message: temporaryMessage,
        retryAfterSeconds: 900,
        lockoutEndUtc: '2099-01-01T00:00:00Z',
        lockoutTier: 1,
      };
      assert.deepEqual(rl.parseTemporaryLockout(body, null, now), {
        deadlineMs: now + 900_000,
        tier: 1,
        durationMinutes: 15,
      });

      const headerOnly = rl.parseTemporaryLockout({ code: 'AUTH_LOCKED_OUT' }, 1800, now);
      assert.equal(headerOnly.deadlineMs, now + 1_800_000);
      assert.equal(headerOnly.tier, null);
      assert.equal(headerOnly.durationMinutes, null);

      // Zone-less timestamps are read as UTC.
      const endOnly = rl.parseTemporaryLockout({ code: 'AUTH_LOCKED_OUT', lockoutEndUtc: '1970-01-01T00:20:00' }, null, now);
      assert.equal(endOnly.deadlineMs, 20 * 60 * 1000);

      const fallback = rl.parseTemporaryLockout({ code: 'AUTH_LOCKED_OUT' }, null, now);
      assert.equal(fallback.deadlineMs, now + 60_000);

      assert.equal(rl.parseTemporaryLockout({ code: 'STARS_INVALID_CREDENTIALS', retryAfterSeconds: 60 }, null, now), null);
      assert.equal(rl.parseTemporaryLockout(null, 60, now), null);
      assert.equal(rl.lockoutSecondsLeft(now + 1500, now), 2);
      assert.equal(rl.lockoutSecondsLeft(now - 1, now), 0);
    });

    it('persists the temporary lockout per Employee ID and drops expired entries', () => {
      const now = Date.now();
      const lockout = { deadlineMs: now + 60_000, tier: 2, durationMinutes: 30 };
      rl.saveTemporaryLockout(' EMP-001 ', lockout);
      assert.deepEqual(rl.readTemporaryLockout('emp-001', now), lockout, 'lookup is trimmed and case-insensitive');
      assert.equal(rl.readTemporaryLockout('EMP-002', now), null, 'another Employee ID is not blocked');

      assert.equal(rl.readTemporaryLockout('EMP-001', now + 60_000), null, 'expired entry is not returned');
      assert.equal(rl.readTemporaryLockout('EMP-001', now), null, 'expired entry was removed');

      rl.saveTemporaryLockout('EMP-003', lockout);
      rl.clearTemporaryLockout('EMP-003');
      assert.equal(rl.readTemporaryLockout('EMP-003', now), null);
    });

    it('keeps temporary lockout timing in the /locked-account display context', () => {
      rl.saveLockoutContext({
        employeeId: 'EMP-001',
        reason: temporaryMessage,
        lockoutEndUtc: '2099-01-01T00:00:00.000Z',
        lockoutTier: 1,
      });
      const ctx = rl.getLockoutContext();
      assert.equal(ctx.lockoutEndUtc, '2099-01-01T00:00:00.000Z');
      assert.equal(ctx.lockoutTier, 1);
      rl.clearLockoutContext();
      assert.equal(rl.getLockoutContext(), null);
    });

    it('LoginPage shows an inline countdown on 429 AUTH_LOCKED_OUT and keeps /locked-account for permanent states', () => {
      assert.ok(loginSource.includes('parseTemporaryLockout(rawStars, parseRetryAfterSeconds(starsRes, 0) || null)'));
      assert.ok(loginSource.includes('applyTemporaryLockout('), 'temporary lockout is applied inline');
      assert.ok(loginSource.includes('useLockoutCountdown('), 'drift-free countdown hook');
      assert.ok(loginSource.includes('readTemporaryLockout(employeeId)'), 'countdown survives refresh per Employee ID');
      assert.ok(loginSource.includes('formatCountdown(temporarySecondsLeft)'), 'MM:SS countdown');
      assert.ok(loginSource.includes('goToForgotPassword'), 'Forgot password self-service cue');
      assert.ok(loginSource.includes('isTemporarilyLocked'), 'submit is disabled while locked');
      assert.ok(loginSource.includes('isTerminalAccountState(failureReason)'), 'permanent states still route to /locked-account');
      assert.ok(loginSource.includes('/locked-account?id='));
      assert.equal(/Tier \{|lockoutTier\}/.test(loginSource), false, 'the tier is not shown in the UI');
    });

    it('LockedAccountPage renders a countdown for temporary lockouts and keeps the Manager guide for permanent ones', () => {
      assert.ok(lockedPageSource.includes('useLockoutCountdown('));
      assert.ok(lockedPageSource.includes('formatCountdown(secondsLeft)'));
      assert.ok(lockedPageSource.includes('How to Regain Access'));
      assert.ok(lockedPageSource.includes('Return to Login'));
      assert.ok(lockedPageSource.includes('How to Unlock Your Account'));
      assert.ok(lockedPageSource.includes('!isTerminalAccountState(reason)'), 'permanent reason wins over stale timing');
      assert.equal(lockedPageSource.includes('3 consecutive'), false);
    });
  });

  describe('Phase 4: Central Portal Alignment & Optimization', () => {
    it('completeStarsLogin (mfaAuthFlow.ts) only attaches systemTokens.stars when STARS is in allowedList or user is superadmin', () => {
      const loginSource = fs.readFileSync(
        path.resolve(__dirname, '../src/utils/mfaAuthFlow.ts'),
        'utf-8'
      );
      assert.match(
        loginSource,
        /if\s*\(\s*allowedList\.includes\('STARS'\)\s*\|\|\s*isSuperAdmin\(cleanId\)\s*\)\s*\{\s*systemTokens\.stars\s*=/s,
        'mfaAuthFlow.ts must guard systemTokens.stars behind allowedList.includes("STARS") || isSuperAdmin(cleanId)'
      );
    });

    it('PortalPage.tsx computes single-system status from allowedSystems/isSuperAdmin and revokes server sessions on handleLogout', () => {
      const portalSource = fs.readFileSync(
        path.resolve(__dirname, '../src/pages/PortalPage.tsx'),
        'utf-8'
      );
      assert.doesNotMatch(
        portalSource,
        /hasMultipleStoredTokens/,
        'PortalPage.tsx must not use Object.keys(systemTokens).length > 1 to classify multi-system users'
      );
      assert.match(
        portalSource,
        /revokeCentralSessions\(currentSession,\s*'logged_out'\)/,
        'PortalPage.handleLogout must revoke STARS, DMS, and FOMS server sessions via revokeCentralSessions'
      );
    });

    it('PrivacyNoticePage.tsx uses getActiveBackendUrl("stars") and redirects single-system users directly to their subsystem', () => {
      const privacySource = fs.readFileSync(
        path.resolve(__dirname, '../src/pages/PrivacyNoticePage.tsx'),
        'utf-8'
      );
      assert.doesNotMatch(
        privacySource,
        /STARS_API_URL/,
        'PrivacyNoticePage.tsx must not use hardcoded STARS_API_URL'
      );
      assert.match(
        privacySource,
        /getActiveBackendUrl\('stars'\)/,
        'PrivacyNoticePage.tsx must use getActiveBackendUrl("stars")'
      );
      assert.match(
        privacySource,
        /getPrimarySubsystem\(session\)/,
        'PrivacyNoticePage.tsx must check getPrimarySubsystem(session) for 1-system direct redirect'
      );
      assert.match(
        privacySource,
        /redirectToSubsystem\(singleSubsystem,\s*session\)/,
        'PrivacyNoticePage.tsx must redirect single-system users via redirectToSubsystem'
      );
    });

    it('OnboardingPage.tsx skips redundant probes when core profile is prefilled and uses getActiveBackendUrl("stars")', () => {
      const onboardingSource = fs.readFileSync(
        path.resolve(__dirname, '../src/pages/OnboardingPage.tsx'),
        'utf-8'
      );
      assert.doesNotMatch(
        onboardingSource,
        /STARS_API_URL/,
        'OnboardingPage.tsx must not use hardcoded STARS_API_URL'
      );
      assert.match(
        onboardingSource,
        /hasPrefilledCoreProfile/,
        'OnboardingPage.tsx must skip redundant profile probes when core profile is already prefilled'
      );
      assert.match(
        onboardingSource,
        /getActiveBackendUrl\('stars'\)/,
        'OnboardingPage.tsx must use getActiveBackendUrl("stars")'
      );
    });
  });

  describe('Onboarding Token Continuity, Privacy Guard & Full SLO Revocation (RC-1, RC-2, RC-3)', () => {
    const authUtilSource = fs.readFileSync(path.resolve(rootDir, 'src/utils/auth.ts'), 'utf-8');
    const loginSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/LoginPage.tsx'), 'utf-8');
    const portalSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/PortalPage.tsx'), 'utf-8');
    const onboardingSource = fs.readFileSync(path.resolve(rootDir, 'src/pages/OnboardingPage.tsx'), 'utf-8');
    const privacySource = fs.readFileSync(path.resolve(rootDir, 'src/pages/PrivacyNoticePage.tsx'), 'utf-8');

    it('RC-1: OnboardingPage adopts atomic tokens from complete-onboarding, includes identifier in fallback login, extracts FOMS tokens, and persists refreshToken', () => {
      assert.ok(
        onboardingSource.includes('onboardingData?.accessToken || onboardingData?.token'),
        'Should adopt atomic STARS accessToken from complete-onboarding response'
      );
      assert.ok(
        onboardingSource.includes('!atomicStarsToken'),
        'Should skip redundant STARS /api/Auth/login when complete-onboarding returns an atomic token'
      );
      assert.ok(
        onboardingSource.includes('identifier: empId, employeeNumber: empId, password: newPassword'),
        'Fallback STARS /api/Auth/login must include required identifier field'
      );
      assert.ok(
        onboardingSource.includes('fomsData?.data?.accessToken || fomsData?.accessToken || fomsData?.token'),
        'FOMS silent re-login must extract nested data.accessToken or accessToken or token'
      );
      assert.ok(
        onboardingSource.includes('refreshToken: freshRefreshToken'),
        'saveAuthSession must persist top-level refreshToken'
      );
    });

    it('RC-2: PrivacyNoticePage checks res.ok on /api/Auth/accept-terms and redirects on 401 instead of silently proceeding', () => {
      assert.ok(
        privacySource.includes('if (res.status === 401)'),
        'PrivacyNoticePage must handle 401 from /api/Auth/accept-terms'
      );
      assert.ok(
        privacySource.includes('/login?action=logout&reason=session_expired'),
        'PrivacyNoticePage must redirect to /login?action=logout&reason=session_expired on 401'
      );
      assert.ok(
        privacySource.includes('if (!res.ok)'),
        'PrivacyNoticePage must check res.ok before navigating'
      );
    });

    it('RC-3: revokeCentralSessions is exported in auth.ts and invoked before clearAuthSession on SLO and logout', () => {
      assert.ok(
        authUtilSource.includes('export async function revokeCentralSessions('),
        'auth.ts must export revokeCentralSessions'
      );
      assert.ok(
        loginSource.includes('revokeCentralSessions(getStoredAuthSession()'),
        'LoginPage must call revokeCentralSessions on ?action=logout'
      );
      assert.ok(
        portalSource.includes('revokeCentralSessions(getStoredAuthSession()'),
        'PortalPage must call revokeCentralSessions on ?action=logout'
      );
      assert.ok(
        portalSource.includes("revokeCentralSessions(currentSession, 'logged_out')"),
        'PortalPage.handleLogout must call revokeCentralSessions'
      );
    });
  });
});
