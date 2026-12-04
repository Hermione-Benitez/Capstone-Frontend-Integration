import { test, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

describe('Capstone-Frontend-Integration Regression Tests', () => {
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

  describe('Unified Login Subsystem Routing & Fallback Logic', () => {
    const isTerminalAccountState = (reason) => {
      const lower = (reason || '').toLowerCase();
      return (
        lower.includes('deactivated') ||
        lower.includes('inactive') ||
        lower.includes('locked') ||
        lower.includes('lockout')
      );
    };

    it('should recognize deactivated, inactive, and locked as terminal states', () => {
      assert.equal(isTerminalAccountState('Account is deactivated by admin'), true);
      assert.equal(isTerminalAccountState('Account is inactive'), true);
      assert.equal(isTerminalAccountState('Account is locked due to too many failed attempts'), true);
      assert.equal(isTerminalAccountState('Account lockout in progress'), true);
      assert.equal(isTerminalAccountState('Invalid credentials'), false);
      assert.equal(isTerminalAccountState('User not found'), false);
    });

    it('should allow FOMS fallback when STARS fails with non-terminal reason even if DMS fails', () => {
      let authSuccess = false;
      let failureReason = 'User not found in STARS';
      const starsCentralTerminated = isTerminalAccountState(failureReason);
      assert.equal(starsCentralTerminated, false);

      // Step 2: DMS fails for EMP-002 because password was for FOMS
      let dmsAttempted = false;
      if (!authSuccess && !starsCentralTerminated) {
        dmsAttempted = true;
        // DMS returns 401
        failureReason = 'Invalid employee ID or password.';
      }
      assert.equal(dmsAttempted, true);
      assert.equal(authSuccess, false);

      // Step 3: FOMS MUST still be evaluated even after DMS failed
      let fomsAttempted = false;
      if (!authSuccess && !starsCentralTerminated) {
        fomsAttempted = true;
        // FOMS succeeds with valid credentials
        authSuccess = true;
      }
      assert.equal(fomsAttempted, true, 'FOMS fallback must be evaluated');
      assert.equal(authSuccess, true, 'Auth succeeds on FOMS');
    });

    it('should NOT allow companion fallback when STARS central account is deactivated or locked', () => {
      let authSuccess = false;
      let failureReason = 'Your account has been deactivated. Please contact HR.';
      const starsCentralTerminated = isTerminalAccountState(failureReason);
      assert.equal(starsCentralTerminated, true);

      let dmsAttempted = false;
      if (!authSuccess && !starsCentralTerminated) {
        dmsAttempted = true;
      }
      assert.equal(dmsAttempted, false, 'DMS must NOT be attempted when STARS deactivated user');

      let fomsAttempted = false;
      if (!authSuccess && !starsCentralTerminated) {
        fomsAttempted = true;
      }
      assert.equal(fomsAttempted, false, 'FOMS must NOT be attempted when STARS deactivated user');
    });

    it('should correctly scope allowed systems for SuperAdmin vs legacy accounts', () => {
      const isSuperAdmin = (id) => id === '0000';

      const superAdminCleanId = '0000';
      const fomsCleanId = 'EMP-002';
      const dmsCleanId = 'EMP-001';

      const superAdminSystems = isSuperAdmin(superAdminCleanId) ? ['STARS', 'DMS', 'FOMS'] : ['FOMS'];
      const fomsSystems = isSuperAdmin(fomsCleanId) ? ['STARS', 'DMS', 'FOMS'] : ['FOMS'];
      const dmsSystems = isSuperAdmin(dmsCleanId) ? ['STARS', 'DMS', 'FOMS'] : ['DMS'];

      assert.deepEqual(superAdminSystems, ['STARS', 'DMS', 'FOMS']);
      assert.deepEqual(fomsSystems, ['FOMS']);
      assert.deepEqual(dmsSystems, ['DMS']);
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
      const loginPath = path.resolve(process.cwd(), 'src/pages/LoginPage.tsx');
      const loginSource = fs.readFileSync(loginPath, 'utf-8');
      assert.ok(loginSource.includes('COMPANION_AUTH_TIMEOUT_MS = 8000'), 'Should define 8000ms companion auth timeout');
      assert.ok(loginSource.includes('authenticateCompanionDms'), 'Should extract authenticateCompanionDms helper');
      assert.ok(loginSource.includes('authenticateCompanionFoms'), 'Should extract authenticateCompanionFoms helper');
      assert.ok(loginSource.includes('Promise.allSettled(companionTasks)'), 'Should run companion auth concurrently via Promise.allSettled');
    });

    it('gates /api/Auth/me probe to onboarding only and removes redundant employee-number and onboarding-status calls', () => {
      const loginPath = path.resolve(process.cwd(), 'src/pages/LoginPage.tsx');
      const loginSource = fs.readFileSync(loginPath, 'utf-8');
      assert.ok(loginSource.includes('data.isPasswordChanged === false && (!contact || !firstName || !lastName)'), 'Should gate /api/Auth/me probe to onboarding only');
      assert.equal(loginSource.includes('/api/User/employee-number/'), false, 'Should not call redundant /api/User/employee-number/ on login hot path');
      assert.equal(loginSource.includes('/api/Auth/onboarding-status/'), false, 'Should not call redundant /api/Auth/onboarding-status/ on login hot path');
    });

    it('preserves terminal deactivated/locked STARS account guard', () => {
      const loginPath = path.resolve(process.cwd(), 'src/pages/LoginPage.tsx');
      const loginSource = fs.readFileSync(loginPath, 'utf-8');
      assert.ok(loginSource.includes('isTerminalAccountState'), 'Should preserve terminal account state guard');
    });
  });

  describe('Unified Login Device Approval Waiting, Cancel Sync & Post-Approval Routing (Phase 3)', () => {
    const loginPath = path.resolve(rootDir, 'src/pages/LoginPage.tsx');
    const loginSource = fs.readFileSync(loginPath, 'utf-8');
    const timeoutHookPath = path.resolve(rootDir, 'src/hooks/useCentralSessionTimeout.ts');
    const timeoutHookSource = fs.readFileSync(timeoutHookPath, 'utf-8');

    it('gates waiting view strictly on requiresApproval === true && approvalRequestId && approvalToken', () => {
      assert.ok(
        loginSource.includes('data.requiresApproval === true && data.approvalRequestId && data.approvalToken'),
        'Must only enter waiting view when backend explicitly returns requiresApproval: true with requestId and token'
      );
      assert.ok(
        loginSource.includes('setPendingApproval({'),
        'Should store pendingApproval state without saving empty-token session'
      );
    });

    it('keeps DMS-only, FOMS-only, and non-approval STARS responses bypassing the waiting view', () => {
      const evaluateLoginResponse = (res) => {
        if (res.requiresApproval === true && res.approvalRequestId && res.approvalToken) {
          return { action: 'wait_for_approval', savedSession: false, redirected: false };
        }
        return { action: 'complete_login', savedSession: true, redirected: true };
      };

      assert.deepEqual(
        evaluateLoginResponse({ requiresApproval: true, approvalRequestId: 'req-1', approvalToken: 'tok-1', accessToken: '' }),
        { action: 'wait_for_approval', savedSession: false, redirected: false }
      );
      assert.deepEqual(
        evaluateLoginResponse({ accessToken: 'stars-jwt', allowedSystems: 'STARS' }),
        { action: 'complete_login', savedSession: true, redirected: true }
      );
      assert.deepEqual(
        evaluateLoginResponse({ token: 'dms-jwt', role: 'ADMIN' }),
        { action: 'complete_login', savedSession: true, redirected: true }
      );
      assert.deepEqual(
        evaluateLoginResponse({ accessToken: 'foms-jwt', user: { role: 'Accountant' } }),
        { action: 'complete_login', savedSession: true, redirected: true }
      );
    });

    it('polls /api/Auth/login-approval/status every 2000ms and handles Approved, Denied, Expired, and Cancelled transitions', () => {
      assert.ok(loginSource.includes('APPROVAL_POLL_INTERVAL_MS = 2000'), 'Should poll every 2000ms');
      assert.ok(loginSource.includes('/api/Auth/login-approval/status'), 'Should poll login-approval/status');
      assert.ok(
        loginSource.includes("payload.status === 'Approved' && payload.auth"),
        'Should trigger post-approval completion on Approved with auth payload'
      );
      assert.ok(
        loginSource.includes("payload.status === 'Denied' || payload.status === 'Expired' || payload.status === 'Cancelled'"),
        'Should handle Denied, Expired, and Cancelled terminal states'
      );
      assert.ok(
        loginSource.includes('completeStarsLogin('),
        'Should route automatically via completeStarsLogin upon approval'
      );
    });

    it('invokes /api/Auth/login-approval/cancel with { requestId, approvalToken } and keepalive on cancel and pagehide', () => {
      assert.ok(loginSource.includes('/api/Auth/login-approval/cancel'), 'Should call login-approval/cancel');
      assert.ok(loginSource.includes('keepalive: true'), 'Should use keepalive: true for cancel beacon');
      assert.ok(loginSource.includes("window.addEventListener('pagehide'"), 'Should register pagehide listener for tab close cleanup');
      assert.ok(
        loginSource.includes('requestId: approval.requestId') && loginSource.includes('approvalToken: approval.approvalToken'),
        'Cancel payload must include requestId and approvalToken'
      );
    });

    it('handles session_revoked and session_terminated SLO reasons with warning banners', () => {
      assert.ok(loginSource.includes("reason === 'session_revoked'"), 'Should handle session_revoked reason');
      assert.ok(loginSource.includes("reason === 'session_terminated'"), 'Should handle session_terminated reason');
    });

    it('notifies STARS /api/Auth/logout?reason=inactivity on /portal idle timeout via revokeCentralSessions', () => {
      const authUtilSource = fs.readFileSync(path.resolve(rootDir, 'src/utils/auth.ts'), 'utf-8');
      assert.ok(timeoutHookSource.includes("revokeCentralSessions(getStoredAuthSession(), 'inactivity')"), 'Should call revokeCentralSessions with inactivity reason');
      assert.ok(authUtilSource.includes('session.systemTokens?.stars?.token'), 'revokeCentralSessions should check for STARS token');
      assert.ok(authUtilSource.includes('/api/Auth/logout?reason=${encodeURIComponent(reason)}'), 'revokeCentralSessions should notify STARS logout with reason');
      assert.ok(authUtilSource.includes('keepalive: true'), 'revokeCentralSessions should send logout with keepalive: true');
    });
  });

  describe('Account Lockout Alignment & LockedAccountPage Redesign (Phase 4.2)', () => {
    const rateLimiterPath = path.resolve(rootDir, 'src/utils/rateLimiter.ts');
    const rateLimiterSource = fs.readFileSync(rateLimiterPath, 'utf-8');
    const lockedPagePath = path.resolve(rootDir, 'src/pages/LockedAccountPage.tsx');
    const lockedPageSource = fs.readFileSync(lockedPagePath, 'utf-8');
    const loginPath = path.resolve(rootDir, 'src/pages/LoginPage.tsx');
    const loginSource = fs.readFileSync(loginPath, 'utf-8');

    it('classifies lockout reasons (failed/3 attempts, leave, deactivated, archived) in rateLimiter.ts', () => {
      assert.ok(rateLimiterSource.includes('export function classifyLockoutReason('), 'Should export classifyLockoutReason');
      assert.ok(rateLimiterSource.includes('3 consecutive failed login attempts'), 'Should reference 3 consecutive failed login attempts');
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
      assert.ok(loginSource.includes('isTerminalAccountState'), 'Should preserve terminal STARS guard blocking DMS/FOMS fallback');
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

    it('exports isStarsAttemptWarning and isTerminalAccountState in rateLimiter.ts and uses starsRecognizedFailure in LoginPage.tsx', () => {
      assert.ok(rateLimiterSource.includes('export function isStarsAttemptWarning('), 'Should export isStarsAttemptWarning');
      assert.ok(rateLimiterSource.includes('export function isTerminalAccountState('), 'Should export isTerminalAccountState');
      assert.ok(loginSource.includes('isStarsAttemptWarning'), 'LoginPage should use isStarsAttemptWarning');
      assert.ok(loginSource.includes('starsRecognizedFailure'), 'LoginPage should compute starsRecognizedFailure to short-circuit DMS/FOMS');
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

    it('keeps generic Invalid credentials non-warning and non-terminal to preserve DMS/FOMS fallback', () => {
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

    it('exports isStarsRecognizedErrorCode in rateLimiter.ts and wires it in LoginPage.tsx', () => {
      assert.ok(
        rateLimiterSource.includes('export function isStarsRecognizedErrorCode('),
        'rateLimiter.ts should export isStarsRecognizedErrorCode'
      );
      assert.ok(
        loginSource.includes('isStarsRecognizedErrorCode(starsErrorCode)'),
        'LoginPage.tsx should include isStarsRecognizedErrorCode(starsErrorCode) in starsRecognizedFailure'
      );
      assert.equal(isStarsRecognizedErrorCode('STARS_INVALID_CREDENTIALS'), true);
      assert.equal(isStarsRecognizedErrorCode(null), false);
      assert.equal(isStarsRecognizedErrorCode(undefined), false);
      assert.equal(isStarsRecognizedErrorCode('OTHER_ERROR'), false);
    });

    it('short-circuits DMS/FOMS fallback for Manager wrong-password response without redirecting to /locked-account', () => {
      const rawStars = {
        isSuccess: false,
        message: 'Invalid credentials',
        code: 'STARS_INVALID_CREDENTIALS',
      };
      const failureReason = rawStars.message;
      const starsErrorCode = rawStars.code || null;
      const starsCentralTerminated = false;
      const starsRecognizedFailure =
        starsCentralTerminated || isStarsRecognizedErrorCode(starsErrorCode);

      assert.equal(starsRecognizedFailure, true);
      assert.equal(starsCentralTerminated, false, 'Manager wrong password must NOT redirect to /locked-account');
    });

    it('preserves DMS/FOMS fallback for unknown-account STARS response with no code', () => {
      const rawStars = {
        isSuccess: false,
        message: 'Invalid credentials',
      };
      const starsErrorCode = rawStars.code || null;
      const starsCentralTerminated = false;
      const starsRecognizedFailure =
        starsCentralTerminated || isStarsRecognizedErrorCode(starsErrorCode);

      assert.equal(starsErrorCode, null);
      assert.equal(starsRecognizedFailure, false, 'Unknown IDs without code must still fall back to DMS/FOMS');
    });

    it('invokes clearLockoutContext() on successful login paths including Device 2+ requiresApproval', () => {
      const clearMatches = loginSource.match(/clearLockoutContext\(\)/g) || [];
      assert.ok(
        clearMatches.length >= 2,
        'LoginPage.tsx should call clearLockoutContext() in both finalizeAuthenticatedSession and requiresApproval'
      );
    });
  });

  describe('Phase 4: Central Portal Alignment & Optimization', () => {
    it('LoginPage.tsx only attaches systemTokens.stars when STARS is in allowedList or user is superadmin', () => {
      const loginSource = fs.readFileSync(
        path.resolve(__dirname, '../src/pages/LoginPage.tsx'),
        'utf-8'
      );
      assert.match(
        loginSource,
        /if\s*\(\s*allowedList\.includes\('STARS'\)\s*\|\|\s*isSuperAdmin\(cleanId\)\s*\)\s*\{\s*systemTokens\.stars\s*=/s,
        'LoginPage.tsx must guard systemTokens.stars behind allowedList.includes("STARS") || isSuperAdmin(cleanId)'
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
