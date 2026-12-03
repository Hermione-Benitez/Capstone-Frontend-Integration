import React, { useEffect } from 'react';
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import {
  ShieldAlert,
  Clock,
  UserX,
  Archive,
  ArrowLeft,
  Info,
  CheckCircle2,
} from 'lucide-react';
import AuthHeroLayout from '../components/AuthHeroLayout';
import {
  classifyLockoutReason,
  getLockoutContext,
  saveLockoutContext,
  clearLockoutContext,
  type LockoutCategory,
} from '../utils/rateLimiter';
import { clearAuthSession, getAvatarInitials } from '../utils/auth';
import './LockedAccountPage.css';

interface LockedLocationState {
  employeeId?: string;
  employeeName?: string;
  reason?: string;
  sourceSystem?: string;
}

const CATEGORY_ICON: Record<LockoutCategory, React.ReactNode> = {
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

  useEffect(() => {
    clearAuthSession();
    if (employeeId || reason) {
      saveLockoutContext({
        employeeId,
        employeeName,
        reason,
        sourceSystem,
      });
    }
  }, [employeeId, employeeName, reason, sourceSystem]);

  const classification = classifyLockoutReason(reason);
  const initials = getAvatarInitials(employeeName || employeeId || 'SP');

  const handleBackToLogin = () => {
    clearLockoutContext();
    navigate('/login', { replace: true });
  };

  return (
    <AuthHeroLayout>
      <div className="locked-account-panel">
        <div className={`locked-status-pill locked-status-pill--${classification.category}`}>
          {CATEGORY_ICON[classification.category]}
          <span>{classification.badgeText}</span>
        </div>

        <h1 className="login-title locked-title">Access Restricted</h1>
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

        {/* Reason Explanation Box */}
        <div className="locked-info-box" role="status">
          <div className="locked-info-header">
            <Info size={16} />
            <span>{classification.explanationTitle}</span>
          </div>
          <p className="locked-info-text">{classification.explanationText}</p>
        </div>

        {/* STARS 3-Step Manager Reactivation Guide */}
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

        <button
          type="button"
          className="login-submit-btn locked-back-btn"
          onClick={handleBackToLogin}
        >
          <ArrowLeft size={16} />
          <span>Back to Login</span>
        </button>
      </div>
    </AuthHeroLayout>
  );
}
