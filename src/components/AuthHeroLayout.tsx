import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Home, Plane } from 'lucide-react';
import '../pages/LoginPage.css';

interface AuthHeroLayoutProps {
  children: React.ReactNode;
  footer?: React.ReactNode;
  navRight?: React.ReactNode;
}

/**
 * Shared full-bleed split hero layout used across Login, Forgot Password,
 * Reset/Set Password, and Email Verification pages.
 */
export default function AuthHeroLayout({ children, footer, navRight }: AuthHeroLayoutProps) {
  const navigate = useNavigate();

  return (
    <div className="login-page-container login-page--hero">
      {/* ── TOP NAV BAR ── */}
      <header className="speedex-system-header">
        <div className="speedex-header-inner">
          <a
            href="/"
            className="speedex-header-brand"
            title="Speedex Public Portal"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
          >
            <img src="/logo.png" alt="Speedex Logo" className="speedex-nav-logo" />
          </a>
          <nav className="speedex-nav-links" aria-label="Speedex System Navigation">
            {navRight ?? (
              <a
                href="/"
                className="speedex-nav-link speedex-nav-link-public"
                title="Back to Home"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                }}
              >
                <Home size={14} />
                <span>Back to Home</span>
              </a>
            )}
          </nav>
        </div>
      </header>

      {/* ── FULL-BLEED SPLIT HERO ── */}
      <main className="login-page-main login-hero">
        {/* LEFT: FORM PANEL */}
        <section className="login-hero-form-panel">
          <div className="login-hero-worldmap" aria-hidden="true" />
          <svg
            className="login-hero-flightpath"
            viewBox="0 0 420 120"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M4 104 C 90 20, 200 10, 300 52 S 380 70, 392 40"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeDasharray="3 7"
              strokeLinecap="round"
            />
          </svg>
          <Plane className="login-hero-plane" size={26} aria-hidden="true" />
          <svg
            className="login-hero-wave"
            viewBox="0 0 600 160"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M0,20 C160,110 340,150 580,160 L0,160 Z" className="wave-back" />
            <path d="M0,65 C150,130 310,155 520,160 L0,160 Z" className="wave-front" />
          </svg>

          <div className="login-card-form login-hero-form">
            {children}

            {footer !== undefined ? (
              footer
            ) : (
              <footer className="login-footer">
                <p className="login-footer-copy">
                  © 2026 <span className="login-footer-company">Speedex Courier &amp; Forwarder, Inc.</span> · All rights reserved.
                </p>
              </footer>
            )}
          </div>
        </section>

        {/* RIGHT: SPEEDEX 30 YEARS TEAM ILLUSTRATION */}
        <section className="login-card-visual login-hero-visual" aria-hidden="true">
          <img
            src="/login-background.jpg"
            alt=""
            className="login-visual-img"
          />
          <div className="login-hero-visual-tint" />
          <svg
            className="login-hero-visual-wave"
            viewBox="0 0 400 140"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M400,20 C300,90 160,120 0,140 L400,140 Z" />
          </svg>
          <span className="login-visual-credit" aria-label="Illustration credit">
            Illustrated by: riya
          </span>
        </section>
      </main>
    </div>
  );
}
