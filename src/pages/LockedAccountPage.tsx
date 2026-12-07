import React, { useEffect, useState } from 'react';
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import {
  ShieldAlert,
  Clock,
  UserX,
  Archive,
  ArrowLeft,
  Info,
  CheckCircle2,
  Timer,
} from 'lucide-react';
import AuthHeroLayout from '../components/AuthHeroLayout';
import {
  AUTH_LOCKED_OUT,
  classifyLockoutReason,
  computeLockoutDeadlineMs,
  formatCountdown,
  getLockoutContext,
  parseUtcTimestampMs,
  isTemporaryLockout,
  isTerminalAccountState,
  saveLockoutContext,
  clearLockoutContext,
  type LockoutCategory,
} from '../utils/rateLimiter';
import { useLockoutCountdown } from '../hooks/useLockoutCountdown';
import { clearAuthSession, getAvatarInitials } from '../utils/auth';
import './LockedAccountPage.css';

interface LockedLocationState {
  employeeId?: string;
  employeeName?: string;
  reason?: string;
  sourceSystem?: string;
  lockoutEndUtc?: string;
  lockoutTier?: number;
  retryAfterSeconds?: number;
}

const CATEGORY_ICON: Record<LockoutCategory, React.ReactNode> = {
  temporary: <Timer size={20} />,
  failed: <ShieldAlert size={20} />,
  leave: <Clock size={20} />,
  deactivated: <UserX size={20} />,
  archived: <Archive size={20} />,
};

export default function LockedAccountPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const state = (location.state as LockedLocationState | null) || null;
  const stored = getLockoutContext();

  const employeeId =
    state?.employeeId ||
    searchParams.get('id') ||
    searchParams.get('employeeId') ||
    stored?.employeeId ||
    '';

  const employeeName = state?.employeeName || stored?.employeeName || '';
  const reason = state?.reason || searchParams.get('reason') || stored?.reason || '';
  const sourceSystem = state?.sourceSystem || stored?.sourceSystem || '';

  // Temporary lockout timing comes from navigation state when present, otherwise from the stored context.
  // A permanent restriction reason always wins over any leftover temporary timing.
  // Resolved once so a relative retryAfterSeconds is not re-anchored to "now" on every countdown tick.
  const [rawLockoutEndUtc] = useState<string>(() =>
    state
      ? state.lockoutEndUtc ||
        (state.retryAfterSeconds ? new Date(computeLockoutDeadlineMs(state.retryAfterSeconds)).toISOString() : '')
      : stored?.lockoutEndUtc || ''
  );
  const lockoutTier = state ? state.lockoutTier : stored?.lockoutTier;
  const isTemporary =
    !isTerminalAccountState(reason) && isTemporaryLockout(rawLockoutEndUtc ? AUTH_LOCKED_OUT : null, reason);
  const lockoutEndUtc = isTemporary ? rawLockoutEndUtc : '';
  const deadlineMs = parseUtcTimestampMs(lockoutEndUtc);
  const secondsLeft = useLockoutCountdown(deadlineMs);
  const lockoutEnded = isTemporary && secondsLeft === 0;

  useEffect(() => {
    clearAuthSession();
    if (employeeId || reason) {
      saveLockoutContext({
        employeeId,
        employeeName,
        reason,
        sourceSystem,
        lockoutEndUtc: lockoutEndUtc || undefined,
        lockoutTier: isTemporary ? lockoutTier : undefined,
      });
    }
  }, [employeeId, employeeName, reason, sourceSystem, lockoutEndUtc, lockoutTier, isTemporary]);

  const classification = classifyLockoutReason(reason, isTemporary ? AUTH_LOCKED_OUT : null);
  const initials = getAvatarInitials(employeeName || employeeId || 'SP');

  const handleBackToLogin = () => {
    clearLockoutContext();
    const idQuery = isTemporary && employeeId ? `?id=${encodeURIComponent(employeeId)}` : '';
    navigate(`/login${idQuery}`, { replace: true });
  };

  const handleForgotPassword = () => {
    const idQuery = employeeId ? `?id=${encodeURIComponent(employeeId)}` : '';
    navigate(`/forgot-password${idQuery}`);
  };

  return (
    <AuthHeroLayout>
      <div className="locked-account-panel">
        <div className={`locked-status-pill locked-status-pill--${classification.category}`}>
          {CATEGORY_ICON[classification.category]}
          <span>{classification.badgeText}</span>
        </div>

        <h1 className="login-title locked-title">
          {isTemporary ? 'Sign-In Temporarily Paused' : 'Access Restricted'}
        </h1>
        <p className="login-subtitle locked-subtitle">{classification.description}</p>

        {/* Account Summary Card */}
        {(employeeId || employeeName) && (
          <div className="locked-account-card" aria-label="Restricted Account Summary">
            <div className="locked-account-avatar" aria-hidden="true">
              {initials}
            </div>
            <div className="locked-account-meta">
              {employeeName && <div className="locked-account-name">{employeeName}</div>}
              {employeeId && <div className="locked-account-id">Employee ID: {employeeId}</div>}
            </div>
            <span className={`locked-reason-tag locked-reason-tag--${classification.category}`}>
              {classification.eventTitle}
            </span>
          </div>
        )}

        {/* Temporary Lockout Countdown (local deadline, no polling) */}
        {isTemporary && (
          <div
            className={`locked-countdown${lockoutEnded ? ' locked-countdown--ended' : ''}`}
            role="timer"
            aria-live="polite"
          >
            {lockoutEnded ? (
              <span className="locked-countdown-label">Your lockout has ended. You can sign in again.</span>
            ) : (
              <>
                <span className="locked-countdown-label">You can sign in again in</span>
                <span className="locked-countdown-value">{formatCountdown(secondsLeft)}</span>
              </>
            )}
          </div>
        )}

        {/* Reason Explanation Box */}
        <div className="locked-info-box" role="status">
          <div className="locked-info-header">
            <Info size={16} />
            <span>{classification.explanationTitle}</span>
          </div>
          <p className="locked-info-text">{classification.explanationText}</p>
        </div>

        {isTemporary ? (
          /* Temporary lockout recovery options */
          <div className="locked-steps-card">
            <h2 className="locked-steps-title">How to Regain Access</h2>
            <ol className="locked-steps-list">
              <li className="locked-step-item">
                <span className="locked-step-badge">OPTION 1</span>
                <span className="locked-step-text">
                  Wait for the timer. You can sign in again automatically once it reaches 00:00.
                </span>
              </li>
              <li className="locked-step-item">
                <span className="locked-step-badge">OPTION 2</span>
                <span className="locked-step-text">
                  Reset your password with Forgot Password. This unlocks your account right away.
                </span>
              </li>
              <li className="locked-step-item">
                <span className="locked-step-badge">OPTION 3</span>
                <span className="locked-step-text">Ask your Manager to unlock your account early.</span>
              </li>
            </ol>
            <div className="locked-steps-note">
              <CheckCircle2 size={14} />
              <span>If you did not make these attempts, reset your password as soon as possible.</span>
            </div>
          </div>
        ) : (
          /* STARS 3-Step Manager Reactivation Guide (permanent restrictions) */
          <div className="locked-steps-card">
            <h2 className="locked-steps-title">How to Unlock Your Account</h2>
            <ol className="locked-steps-list">
              <li className="locked-step-item">
                <span className="locked-step-badge">STEP 1</span>
                <span className="locked-step-text">Contact your Manager.</span>
              </li>
              <li className="locked-step-item">
                <span className="locked-step-badge">STEP 2</span>
                <span className="locked-step-text">
                  A Manager will verify your identity and reactivate your account.
                </span>
              </li>
              <li className="locked-step-item">
                <span className="locked-step-badge">STEP 3</span>
                <span className="locked-step-text">
                  You will receive a new system-generated password.
                </span>
              </li>
            </ol>
            <div className="locked-steps-note">
              <CheckCircle2 size={14} />
              <span>Once reactivated by your Manager, you can sign in immediately.</span>
            </div>
          </div>
        )}

        {isTemporary && !lockoutEnded && (
          <button
            type="button"
            className="login-submit-btn locked-back-btn"
            onClick={handleForgotPassword}
          >
            <span>Reset Password</span>
          </button>
        )}

        <button
          type="button"
          className="login-submit-btn locked-back-btn"
          onClick={handleBackToLogin}
        >
          <ArrowLeft size={16} />
          <span>{lockoutEnded ? 'Return to Login' : 'Back to Login'}</span>
        </button>
      </div>
    </AuthHeroLayout>
  );
}
