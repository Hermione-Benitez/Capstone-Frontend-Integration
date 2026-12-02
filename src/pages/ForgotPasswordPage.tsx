import React, { useState, useEffect } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  Mail,
  User,
  ArrowRight,
  ArrowLeft,
  AlertTriangle,
  CheckCircle,
  Loader2,
  Clock,
  RotateCcw,
} from 'lucide-react';
import { STARS_API_URL } from '../config/env';
import AuthHeroLayout from '../components/AuthHeroLayout';
import './LoginPage.css';
import './ForgotPasswordPage.css';

export default function ForgotPasswordPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialId = searchParams.get('id') || searchParams.get('employeeId') || '';

  const [employeeNumber, setEmployeeNumber] = useState(initialId);
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'form' | 'sent'>('form');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  // Cooldown timer for resend
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const isValidEmail = (val: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanId = employeeNumber.trim();
    const cleanEmail = email.trim();

    if (!cleanId) {
      setErrorMessage('Please enter your Employee ID.');
      return;
    }
    if (!cleanEmail) {
      setErrorMessage('Please enter your registered corporate email address.');
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch(`${STARS_API_URL}/api/Auth/forgot-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': window.location.origin,
        },
        body: JSON.stringify({
          employeeNumber: cleanId,
          email: cleanEmail,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || (data && data.isSuccess === false)) {
        const errorMsg = data?.message || 'Unable to locate an active record with these credentials.';
        setErrorMessage(errorMsg);
        return;
      }

      // Success
      setStep('sent');
      setCooldown(60);
    } catch (err) {
      console.error('Forgot password request error:', err);
      setErrorMessage('Unable to reach authentication servers. Please verify your connection.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = () => {
    if (cooldown > 0) return;
    setStep('form');
  };

  const maskEmail = (val: string) => {
    const parts = val.split('@');
    if (parts.length !== 2) return val;
    const name = parts[0];
    const domain = parts[1];
    const maskedName = name.length > 2 ? `${name.slice(0, 2)}••••${name.slice(-1)}` : `${name}••`;
    return `${maskedName}@${domain}`;
  };

  return (
    <AuthHeroLayout
      footer={
        <footer className="login-footer forgot-footer">
          <p className="login-footer-copy">
            Need administrative assistance? Contact{' '}
            <a href="mailto:admin@myspeedex.net" style={{ color: '#00776D', fontWeight: 600 }}>
              admin@myspeedex.net
            </a>
          </p>
        </footer>
      }
    >
      <button
        type="button"
        className="forgot-back-link"
        onClick={() => navigate('/login')}
        aria-label="Back to Login"
      >
        <ArrowLeft size={14} />
        <span>Back to Login</span>
      </button>

      {step === 'form' ? (
        <>
          <div className="card-header forgot-card-header">
            <h1 className="card-title">Forgot Password?</h1>
            <p className="card-subtitle">
              Enter your Employee ID and corporate email to receive a password reset link.
            </p>
          </div>

          {errorMessage && (
            <div className="alert-banner danger">
              <AlertTriangle size={18} />
              <div>{errorMessage}</div>
            </div>
          )}

          <form className="login-form" onSubmit={handleSubmit} noValidate>
            {/* Employee ID */}
            <div className="field-group">
              <label htmlFor="recovery-id" className="field-label">
                Employee ID <span className="login-req-star">*</span>
              </label>
              <div className="field-wrapper">
                <span className="field-icon">
                  <User size={16} />
                </span>
                <input
                  id="recovery-id"
                  type="text"
                  className="field-input"
                  placeholder="Enter your Employee ID"
                  value={employeeNumber}
                  onChange={(e) => setEmployeeNumber(e.target.value)}
                  disabled={isSubmitting}
                  autoComplete="username"
                  required
                />
              </div>
            </div>

            {/* Corporate Email */}
            <div className="field-group">
              <label htmlFor="recovery-email" className="field-label">
                Registered Email Address <span className="login-req-star">*</span>
              </label>
              <div className="field-wrapper">
                <span className="field-icon">
                  <Mail size={16} />
                </span>
                <input
                  id="recovery-email"
                  type="email"
                  className="field-input"
                  placeholder="Enter your corporate email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isSubmitting}
                  autoComplete="email"
                  required
                />
              </div>
            </div>

            {/* Submit Button */}
            <button
              type="submit"
              className="submit-btn"
              disabled={isSubmitting}
              style={{ marginTop: '10px' }}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={18} className="spinner" />
                  <span>Verifying &amp; Sending Link...</span>
                </>
              ) : (
                <>
                  <span>Send Password Reset Link</span>
                  <ArrowRight size={18} />
                </>
              )}
            </button>
          </form>
        </>
      ) : (
        /* SENT CONFIRMATION STEP */
        <div className="recovery-sent-wrapper">
          <div className="recovery-success-icon-box">
            <CheckCircle size={40} />
          </div>
          <h2 className="recovery-sent-title">Check Your Email</h2>
          <p className="recovery-sent-desc">
            We've sent a password reset link to:
            <br />
            <strong className="recovery-masked-email">{maskEmail(email)}</strong>
          </p>
          <p className="recovery-sent-subtext">
            Please click the link in your email to choose a new password. The link will expire in 15 minutes.
          </p>

          <div className="recovery-actions">
            <button
              type="button"
              className="resend-btn"
              onClick={handleResend}
              disabled={cooldown > 0}
            >
              {cooldown > 0 ? (
                <>
                  <Clock size={16} />
                  <span>Resend available in {cooldown}s</span>
                </>
              ) : (
                <>
                  <RotateCcw size={16} />
                  <span>Resend Reset Link</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="submit-btn"
              onClick={() => navigate('/login')}
            >
              <span>Return to Login</span>
              <ArrowRight size={18} />
            </button>
          </div>
        </div>
      )}
    </AuthHeroLayout>
  );
}
