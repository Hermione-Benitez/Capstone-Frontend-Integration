import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';
import { DMS_TRACKING_URL } from '../config/env';
import { LegalDocumentModal, LegalDocType } from '../components/LegalDocumentModal';
import './PublicWebsite.css';

const SUBJECT_OPTIONS = [
  { value: 'General Inquiry', label: 'General Inquiry' },
  { value: 'Waybill Assistance', label: 'Waybill / Tracking Assistance' },
  { value: 'Corporate Account', label: 'Corporate Account / B2B Logistics' },
  { value: 'Courier Careers', label: 'Courier & Driver Careers' },
];

const ADVISORIES = [
  {
    id: 'adv-1',
    category: 'Weather Advisory',
    categoryType: 'weather' as const,
    date: 'Sept 10, 2026',
    title: 'Operations Advisory: DOST-PAGASA Southwest Monsoon Outlook',
    paragraphs: [
      'In line with the DOST-PAGASA heavy rainfall outlook caused by the Southwest Monsoon, pickups and deliveries may experience slight delays or temporary rescheduling in flood-prone areas across Luzon.',
      'All shipments in Speedex custody are stored securely inside climate-controlled regional sorting facilities. Normal transit operations will resume immediately as road and weather conditions clear.',
      'Expected rainfall today: 100 to 200 mm in Zambales, and 50 to 100 mm in Metro Manila, Bulacan, Cavite, Rizal, and neighboring provinces. (Source: PAGASA Weather Advisory No. 74).',
    ],
  },
  {
    id: 'adv-2',
    category: 'Holiday Schedule',
    categoryType: 'holiday' as const,
    date: 'Dec 8, 2025',
    title: 'Feast of the Immaculate Conception Operations Schedule',
    paragraphs: [
      'Speedex customer support desks and express courier linehaul will operate on standard holiday hours during the nationwide special non-working holiday.',
      'Corporate bulk pickups scheduled 24 hours in advance will proceed as arranged. Same-day express drops will be sorted for next business day delivery.',
    ],
  },
  {
    id: 'adv-3',
    category: 'Operations',
    categoryType: 'ops' as const,
    date: 'Aug 25, 2025',
    title: 'National Heroes Day Weekend Dispatch Schedule',
    paragraphs: [
      'Holiday operations notice for National Heroes Day. Air cargo cut-offs for Visayas and Mindanao shipments are adjusted to 12:00 NN.',
    ],
  },
  {
    id: 'adv-4',
    category: 'Weather Advisory',
    categoryType: 'weather' as const,
    date: 'July 21, 2025',
    title: 'Typhoon Season Maritime Cargo Safety Protocols',
    paragraphs: [
      'Inter-island sea freight schedules are coordinated closely with Philippine Coast Guard clearances to ensure vessel safety and cargo security.',
    ],
  },
  {
    id: 'adv-5',
    category: 'Holiday Schedule',
    categoryType: 'holiday' as const,
    date: 'June 12, 2025',
    title: 'Philippine Independence Day Service Hours',
    paragraphs: [
      'Standard holiday notice. Automated tracking and online portal services remain active 24/7.',
    ],
  },
];

export const PublicWebsite: React.FC = () => {
  const [alertVisible, setAlertVisible] = useState(true);
  const [openAdvisoryId, setOpenAdvisoryId] = useState<string | null>('adv-1');
  const [isScrolled, setIsScrolled] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('top');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalType, setLegalModalType] = useState<LegalDocType>('privacy');

  const openLegal = (type: LegalDocType) => {
    setLegalModalType(type);
    setLegalModalOpen(true);
  };

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  React.useEffect(() => {
    if (isMobileMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobileMenuOpen]);

  React.useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 15);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  React.useEffect(() => {
    const sectionIds = ['advisories', 'about', 'contact'];
    const handleActiveSection = () => {
      const scrollY = window.scrollY;
      const threshold = scrollY + window.innerHeight * 0.35;

      if (scrollY < 80) {
        setActiveSection('top');
        return;
      }

      let active = 'top';
      for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top + scrollY <= threshold) {
          active = id;
        }
      }
      setActiveSection(active);
    };

    window.addEventListener('scroll', handleActiveSection, { passive: true });
    handleActiveSection();
    return () => window.removeEventListener('scroll', handleActiveSection);
  }, []);

  // Contact Form State
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactSubject, setContactSubject] = useState('General Inquiry');
  const [subjectOpen, setSubjectOpen] = useState(false);
  const [contactMessage, setContactMessage] = useState('');
  const [contactSuccess, setContactSuccess] = useState(false);
  const subjectDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!subjectOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (subjectDropdownRef.current && !subjectDropdownRef.current.contains(e.target as Node)) {
        setSubjectOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSubjectOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [subjectOpen]);

  const selectedSubjectLabel =
    SUBJECT_OPTIONS.find((opt) => opt.value === contactSubject)?.label ?? contactSubject;

  const handleContactSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactName || !contactEmail || !contactMessage) return;
    setContactSuccess(true);
    setTimeout(() => {
      setContactName('');
      setContactEmail('');
      setContactMessage('');
    }, 1000);
  };

  const toggleAdvisory = (id: string) => {
    setOpenAdvisoryId((prev) => (prev === id ? null : id));
  };

  const scrollToSection = (sectionId: string) => {
    setIsMobileMenuOpen(false);
    if (sectionId === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      window.history.pushState(null, '', '#top');
      setActiveSection('top');
      return;
    }
    const el = document.getElementById(sectionId);
    if (el) {
      const navOffset = 66;
      const elementPosition = el.getBoundingClientRect().top + window.pageYOffset;
      const offsetPosition = elementPosition - navOffset;
      window.scrollTo({
        top: Math.max(0, offsetPosition),
        behavior: 'smooth',
      });
      window.history.pushState(null, '', `#${sectionId}`);
      setActiveSection(sectionId);
    }
  };

  React.useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash && hash !== 'top') {
      setTimeout(() => {
        scrollToSection(hash);
      }, 100);
    }
  }, []);

  return (
    <div className={`spx-pub-root${alertVisible ? ' has-alert' : ''}`} id="top">
      {/* Operations Advisory Banner */}
      {alertVisible && (
        <div className="spx-alert-bar" role="region" aria-label="Operations Advisory">
          <div className="spx-container spx-alert-inner">
            <div className="spx-alert-content">
              <span className="spx-alert-badge">
                <i className="ti ti-alert-triangle" aria-hidden="true" />
                <span>Advisory</span>
              </span>
              <p className="spx-alert-text">
                <strong>Sept 10, 2026:</strong> Southwest Monsoon rainfall may affect delivery schedules in selected areas. All hub parcels remain secure.
              </p>
            </div>
            <div className="spx-alert-actions">
              <a
                href="#advisories"
                className="spx-alert-link"
                onClick={(e) => {
                  e.preventDefault();
                  scrollToSection('advisories');
                }}
              >
                <span>Read advisories</span>
                <i className="ti ti-arrow-down" aria-hidden="true" />
              </a>
              <button
                type="button"
                className="spx-alert-dismiss"
                onClick={() => setAlertVisible(false)}
                aria-label="Dismiss advisory"
              >
                <i className="ti ti-x" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Navigation */}
      <header className={`spx-navbar ${isScrolled ? 'is-scrolled' : ''}`}>
        <div className="spx-nav-inner">
          <a
            href="#top"
            className="spx-logo-link"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('top');
            }}
            title="Speedex Home"
          >
            <img src="/logo.png" alt="Speedex Courier and Forwarder" className="spx-logo-img" />
          </a>

          <nav className="spx-nav-menu" aria-label="Main Navigation">
            <ul className="spx-nav-links">
              <li>
                <a
                  href="#top"
                  className={`spx-nav-link${activeSection === 'top' ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection('top');
                  }}
                >
                  Home
                </a>
              </li>
              <li>
                <a href={DMS_TRACKING_URL} className="spx-nav-link">
                  Track
                </a>
              </li>
              <li>
                <a
                  href="#advisories"
                  className={`spx-nav-link${activeSection === 'advisories' ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection('advisories');
                  }}
                >
                  Advisories
                </a>
              </li>
              <li>
                <a
                  href="#about"
                  className={`spx-nav-link${activeSection === 'about' ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection('about');
                  }}
                >
                  About Us
                </a>
              </li>
              <li>
                <a
                  href="#contact"
                  className={`spx-nav-link${activeSection === 'contact' ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection('contact');
                  }}
                >
                  Contact
                </a>
              </li>
            </ul>
          </nav>

          <div className="spx-nav-actions">
            <a
              href="/login"
              className="spx-btn-login"
              title="Staff Access"
            >
              <i className="ti ti-login" aria-hidden="true" />
              <span>Log In</span>
            </a>

            <button
              type="button"
              className="spx-menu-toggle"
              onClick={() => setIsMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <i className="ti ti-menu-2" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mobile Navigation Drawer */}
        {isMobileMenuOpen && (
          <div className="spx-mobile-drawer-backdrop" onClick={() => setIsMobileMenuOpen(false)}>
            <div className="spx-mobile-drawer" onClick={(e) => e.stopPropagation()}>
              <div className="spx-mobile-drawer-header">
                <img src="/logo.png" alt="Speedex" className="spx-drawer-logo" />
                <button
                  type="button"
                  className="spx-mobile-drawer-close"
                  onClick={() => setIsMobileMenuOpen(false)}
                  aria-label="Close menu"
                >
                  <i className="ti ti-x" aria-hidden="true" />
                </button>
              </div>
              <ul className="spx-mobile-nav-links">
                <li>
                  <a
                    href="#top"
                    className={`spx-mobile-nav-link ${activeSection === 'top' ? 'is-active' : ''}`}
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('top');
                    }}
                  >
                    <i className="ti ti-home" aria-hidden="true" />
                    <span>Home</span>
                  </a>
                </li>
                <li>
                  <a
                    href={DMS_TRACKING_URL}
                    className="spx-mobile-nav-link"
                    onClick={() => setIsMobileMenuOpen(false)}
                  >
                    <i className="ti ti-search" aria-hidden="true" />
                    <span>Track a Shipment</span>
                  </a>
                </li>
                <li>
                  <a
                    href="#advisories"
                    className={`spx-mobile-nav-link ${activeSection === 'advisories' ? 'is-active' : ''}`}
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('advisories');
                    }}
                  >
                    <i className="ti ti-bell-ringing" aria-hidden="true" />
                    <span>Advisories</span>
                  </a>
                </li>
                <li>
                  <a
                    href="#about"
                    className={`spx-mobile-nav-link ${activeSection === 'about' ? 'is-active' : ''}`}
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('about');
                    }}
                  >
                    <i className="ti ti-info-circle" aria-hidden="true" />
                    <span>About Us</span>
                  </a>
                </li>
                <li>
                  <a
                    href="#contact"
                    className={`spx-mobile-nav-link ${activeSection === 'contact' ? 'is-active' : ''}`}
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('contact');
                    }}
                  >
                    <i className="ti ti-mail" aria-hidden="true" />
                    <span>Contact</span>
                  </a>
                </li>
              </ul>
              <div className="spx-mobile-drawer-footer">
                <a href="/login" className="spx-btn-primary spx-btn-full">
                  <i className="ti ti-login" aria-hidden="true" />
                  <span>Staff Login</span>
                </a>
              </div>
            </div>
          </div>
        )}
      </header>

      <main className="spx-main">
        {/* Hero Section */}
        <section className="spx-hero-section">
          <div className="spx-container spx-hero-grid">
            <div className="spx-hero-content">
              <h1 className="spx-hero-title">
                Your parcels, across the Philippines,{' '}
                <span className="spx-hero-highlight">tracked at every stop.</span>
              </h1>

              <p className="spx-hero-lead">
                Speedex couriers and regional hubs are stationed nationwide to deliver documents, freight, and parcels quickly, safely, and at a fair price.
              </p>

              <div className="spx-hero-buttons">
                <a href={DMS_TRACKING_URL} className="spx-btn-primary">
                  <i className="ti ti-search" aria-hidden="true" />
                  <span>Track a Shipment</span>
                </a>
                <a
                  href="#contact"
                  className="spx-btn-secondary"
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection('contact');
                  }}
                >
                  <span>Talk to Us</span>
                </a>
              </div>
            </div>

            {/* Right Column: Original 3 Credibility Circles (Preserved) */}
            <div className="spx-hero-right">
              <div className="spx-stats-cluster" aria-label="Speedex Company Highlights">
                <div className="spx-stat-circle stat-c1">
                  <strong>31</strong>
                  <span>Years of Service</span>
                </div>
                <div className="spx-stat-circle stat-c2">
                  <strong>100%</strong>
                  <span>Filipino-Owned</span>
                </div>
                <div className="spx-stat-circle stat-c3">
                  <strong>70+</strong>
                  <span>Sorting Hubs</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Why Choose Speedex */}
        <section className="spx-section spx-section-white" id="why-us">
          <div className="spx-container">
            <div className="spx-section-header">
              <span className="spx-section-kicker">Why Choose Speedex</span>
              <h2 className="spx-section-title">Reliable, capable, and fairly priced</h2>
              <p className="spx-section-sub">
                What clients and enterprise partners can expect when they send with Speedex Courier and Forwarder.
              </p>
            </div>

            <div className="spx-pillars-grid">
              <article className="spx-pillar-card spx-pillar-card--teal">
                <div className="spx-pillar-icon-box spx-icon--teal">
                  <i className="ti ti-shield-check" aria-hidden="true" />
                </div>
                <h3 className="spx-pillar-title">Reliable</h3>
                <p className="spx-pillar-desc">
                  Seasoned, highly trained logistics personnel and couriers stationed across key municipal hubs with guaranteed confidentiality and handling standards.
                </p>
              </article>

              <article className="spx-pillar-card spx-pillar-card--navy">
                <div className="spx-pillar-icon-box spx-icon--navy">
                  <i className="ti ti-truck-delivery" aria-hidden="true" />
                </div>
                <h3 className="spx-pillar-title">Capable</h3>
                <p className="spx-pillar-desc">
                  Equipped with dedicated ground and inter-island air freight channels ready to deliver parcels in the quickest, safest time window possible.
                </p>
              </article>

              <article className="spx-pillar-card spx-pillar-card--blue">
                <div className="spx-pillar-icon-box spx-icon--blue">
                  <i className="ti ti-coin" aria-hidden="true" />
                </div>
                <h3 className="spx-pillar-title">Efficient</h3>
                <p className="spx-pillar-desc">
                  Transparent, cost-effective shipping rates tailored for businesses, eCommerce shops, and individual forwarders without hidden costs.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Advisories Section */}
        <section className="spx-section spx-section-canvas" id="advisories">
          <div className="spx-container">
            <div className="spx-section-header">
              <span className="spx-section-kicker">Service Bulletins</span>
              <h2 className="spx-section-title">Advisories &amp; Operational Notices</h2>
              <p className="spx-section-sub">
                Stay informed with official updates on weather forecasts, national holidays, port schedules, and dispatch protocols.
              </p>
            </div>

            <div className="spx-advisories-panel">
              <div className="spx-advisories-toolbar">
                <div className="spx-advisories-toolbar-title">
                  <i className="ti ti-bell-ringing" aria-hidden="true" />
                  <span>Operations Bulletin Board</span>
                </div>
                <span className="spx-advisories-count">{ADVISORIES.length} Active Notices</span>
              </div>

              <div className="spx-advisories-list">
                {ADVISORIES.map((adv) => {
                  const isOpen = openAdvisoryId === adv.id;
                  return (
                    <div key={adv.id} className={`spx-advisory-item ${isOpen ? 'is-open' : ''}`}>
                      <button
                        type="button"
                        className="spx-advisory-summary"
                        onClick={() => toggleAdvisory(adv.id)}
                        aria-expanded={isOpen}
                      >
                        <span className={`spx-adv-tag spx-adv-tag--${adv.categoryType}`}>
                          {adv.category}
                        </span>
                        <h3 className="spx-advisory-heading">{adv.title}</h3>
                        <span className="spx-advisory-date">{adv.date}</span>
                        <span className="spx-adv-chevron-box" aria-hidden="true">
                          <i className="ti ti-chevron-down spx-advisory-chevron" />
                        </span>
                      </button>

                      <div className="spx-advisory-body-wrap">
                        <div className="spx-advisory-body">
                          <div className="spx-advisory-body-inner">
                            {adv.paragraphs.map((p, idx) => (
                              <p key={idx}>{p}</p>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* About Us Section */}
        <section className="spx-section spx-section-white" id="about">
          <div className="spx-container spx-about-grid">
            <div className="spx-about-text">
              <span className="spx-section-kicker">Our Heritage</span>
              <h2 className="spx-section-title">A Filipino courier built on trust</h2>
              <p>
                Speedex Courier and Forwarder, Inc. is 100% Filipino-owned and has been registered with the Department of Trade and Industry since October 1993, and with the Securities and Exchange Commission (SEC) since October 6, 2009.
              </p>
              <p>
                We evaluate what each customer and corporate account needs, design optimized logistics workflows around it, rigorously train our operations team, and deliver packages promptly and securely. Every shipment is treated with strict confidentiality and meticulous care.
              </p>

              {/* Registration Credential Anchors */}
              <div className="spx-credentials-row">
                <div className="spx-credential-card">
                  <div className="spx-credential-icon">
                    <i className="ti ti-certificate" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-credential-label">DTI Registered</div>
                    <div className="spx-credential-value">Since October 1993</div>
                  </div>
                </div>
                <div className="spx-credential-card">
                  <div className="spx-credential-icon">
                    <i className="ti ti-building-bank" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-credential-label">SEC Registered</div>
                    <div className="spx-credential-value">Since October 6, 2009</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="spx-objectives-card">
              <div className="spx-objectives-header">
                <span className="spx-objectives-kicker">Company Standards</span>
                <h4>Our Core Objectives</h4>
              </div>
              <ul className="spx-obj-list">
                <li className="spx-obj-item">
                  <div className="spx-obj-icon">
                    <i className="ti ti-check" aria-hidden="true" />
                  </div>
                  <div className="spx-obj-text">
                    Deliver prompt, excellent, and dependable courier service to all our clients across Luzon, Visayas, and Mindanao.
                  </div>
                </li>
                <li className="spx-obj-item">
                  <div className="spx-obj-icon">
                    <i className="ti ti-check" aria-hidden="true" />
                  </div>
                  <div className="spx-obj-text">
                    Give employees and courier partners room to grow, develop technical expertise, and advance their careers.
                  </div>
                </li>
                <li className="spx-obj-item">
                  <div className="spx-obj-icon">
                    <i className="ti ti-check" aria-hidden="true" />
                  </div>
                  <div className="spx-obj-text">
                    Lead the Philippine freight and parcel delivery industry with unwavering integrity, reliability, and social responsibility.
                  </div>
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Contact Section */}
        <section className="spx-section spx-section-canvas" id="contact">
          <div className="spx-container spx-contact-grid">
            <div className="spx-contact-info">
              <span className="spx-section-kicker">Get in Touch</span>
              <h2 className="spx-section-title">We are here to assist you</h2>
              <p className="spx-contact-lead">
                Reach out to our customer support team or visit our administrative office for corporate logistics, rates, and parcel inquiries.
              </p>

              <div className="spx-contact-details">
                <div className="spx-contact-item">
                  <div className="spx-contact-icon-box">
                    <i className="ti ti-building" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-contact-item-title">Head Office</div>
                    <div className="spx-contact-item-val">ECF Building, Malate, Manila, Philippines</div>
                  </div>
                </div>

                <div className="spx-contact-item">
                  <div className="spx-contact-icon-box">
                    <i className="ti ti-mail" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-contact-item-title">Email Inquiries</div>
                    <a href="mailto:admin@myspeedex.net" className="spx-contact-item-val spx-contact-link">
                      admin@myspeedex.net
                    </a>
                  </div>
                </div>

                <div className="spx-contact-item">
                  <div className="spx-contact-icon-box">
                    <i className="ti ti-phone" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-contact-item-title">Telephone Numbers</div>
                    <a href="tel:0284004628" className="spx-contact-item-val spx-contact-link">
                      (02) 8400-4628 to 29
                    </a>
                  </div>
                </div>

                <div className="spx-contact-item">
                  <div className="spx-contact-icon-box">
                    <i className="ti ti-clock" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="spx-contact-item-title">Support Hours</div>
                    <div className="spx-contact-item-val">Monday to Friday, 8:00 AM &ndash; 5:00 PM</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="spx-contact-form-card">
              <div className="spx-form-card-header">
                <h3>Send an Inquiry</h3>
                <p>Fill out the form below and our team will respond to your email promptly.</p>
              </div>

              <form onSubmit={handleContactSubmit}>
                <div className="spx-form-row">
                  <div className="spx-form-group">
                    <label htmlFor="contact-name" className="spx-form-label">Your Full Name</label>
                    <input
                      id="contact-name"
                      type="text"
                      className="spx-form-input"
                      required
                      placeholder="Juan Dela Cruz"
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                    />
                  </div>

                  <div className="spx-form-group">
                    <label htmlFor="contact-email" className="spx-form-label">Email Address</label>
                    <input
                      id="contact-email"
                      type="email"
                      className="spx-form-input"
                      required
                      placeholder="juan@example.com"
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div className="spx-form-group">
                  <label htmlFor="contact-subject-trigger" className="spx-form-label">Subject</label>
                  <div className="spx-custom-select" ref={subjectDropdownRef}>
                    <button
                      id="contact-subject-trigger"
                      type="button"
                      role="combobox"
                      aria-expanded={subjectOpen}
                      aria-haspopup="listbox"
                      aria-controls="contact-subject-listbox"
                      className={`spx-custom-select-trigger${subjectOpen ? ' is-open' : ''}`}
                      onClick={() => setSubjectOpen((prev) => !prev)}
                    >
                      <span className="spx-custom-select-value">{selectedSubjectLabel}</span>
                      <ChevronDown
                        size={16}
                        className={`spx-custom-select-chevron${subjectOpen ? ' is-open' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                    {subjectOpen && (
                      <ul
                        id="contact-subject-listbox"
                        role="listbox"
                        aria-label="Subject"
                        className="spx-custom-select-list"
                      >
                        {SUBJECT_OPTIONS.map((opt) => {
                          const isSelected = opt.value === contactSubject;
                          return (
                            <li key={opt.value} role="presentation">
                              <button
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`spx-custom-select-option${isSelected ? ' is-selected' : ''}`}
                                onClick={() => {
                                  setContactSubject(opt.value);
                                  setSubjectOpen(false);
                                }}
                              >
                                {opt.label}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="spx-form-group">
                  <label htmlFor="contact-message" className="spx-form-label">Message</label>
                  <textarea
                    id="contact-message"
                    className="spx-form-textarea"
                    rows={4}
                    required
                    placeholder="How can Speedex help with your logistics needs?"
                    value={contactMessage}
                    onChange={(e) => setContactMessage(e.target.value)}
                  />
                </div>

                <button type="submit" className="spx-btn-primary spx-btn-full">
                  <i className="ti ti-send" aria-hidden="true" />
                  <span>Send Message</span>
                </button>

                {contactSuccess && (
                  <div className="spx-form-success" role="status">
                    <i className="ti ti-check" aria-hidden="true" />
                    <span>Message received! Our team will respond to your email promptly.</span>
                  </div>
                )}
              </form>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="spx-footer">
        <div className="spx-container">
          <div className="spx-footer-grid">
            <div>
              <div className="spx-footer-brand-logo">
                <img src="/logo.png" alt="Speedex Logo" className="spx-footer-logo-img" />
              </div>
              <p className="spx-footer-brand-desc">
                Nationwide express parcel delivery, freight forwarding, and supply chain logistics built on Filipino trust.
              </p>
              <div className="spx-footer-tagline">
                <i className="ti ti-shield-check" aria-hidden="true" />
                <span>SEC &amp; DTI Registered Since 1993</span>
              </div>
            </div>

            <div>
              <div className="spx-footer-col-title">Navigation</div>
              <ul className="spx-footer-links">
                <li>
                  <a
                    href="#top"
                    className="spx-footer-link"
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('top');
                    }}
                  >
                    Home
                  </a>
                </li>
                <li>
                  <a href={DMS_TRACKING_URL} className="spx-footer-link">
                    Track Delivery
                  </a>
                </li>
                <li>
                  <a
                    href="#advisories"
                    className="spx-footer-link"
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('advisories');
                    }}
                  >
                    Advisories
                  </a>
                </li>
                <li>
                  <a
                    href="#about"
                    className="spx-footer-link"
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('about');
                    }}
                  >
                    About Us
                  </a>
                </li>
                <li>
                  <a
                    href="#contact"
                    className="spx-footer-link"
                    onClick={(e) => {
                      e.preventDefault();
                      scrollToSection('contact');
                    }}
                  >
                    Contact
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <div className="spx-footer-col-title">Staff Access</div>
              <ul className="spx-footer-links">
                <li>
                  <a href="/login" className="spx-footer-link">
                    <i className="ti ti-login" aria-hidden="true" />
                    <span>Staff Login</span>
                  </a>
                </li>
                <li>
                  <a href={DMS_TRACKING_URL} className="spx-footer-link">
                    <i className="ti ti-package" aria-hidden="true" />
                    <span>Public Waybill Tracker</span>
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <div className="spx-footer-col-title">Contact &amp; Hub</div>
              <ul className="spx-footer-links spx-footer-contact-list">
                <li>ECF Building, Malate, Manila</li>
                <li>
                  <a href="mailto:admin@myspeedex.net" className="spx-footer-link">
                    admin@myspeedex.net
                  </a>
                </li>
                <li>
                  <a href="tel:0284004628" className="spx-footer-link">
                    (02) 8400-4628 to 29
                  </a>
                </li>
                <li>Monday to Friday, 8:00 AM &ndash; 5:00 PM</li>
              </ul>
            </div>
          </div>

          <div className="spx-footer-bottom">
            <div>&copy; {new Date().getFullYear()} Speedex Courier and Forwarder, Inc. All rights reserved.</div>
            <div className="spx-footer-bottom-links">
              <button
                type="button"
                className="spx-footer-link spx-footer-link-btn"
                onClick={() => openLegal('privacy')}
              >
                Privacy Policy
              </button>
              <span aria-hidden="true">&middot;</span>
              <button
                type="button"
                className="spx-footer-link spx-footer-link-btn"
                onClick={() => openLegal('terms')}
              >
                Terms of Use
              </button>
            </div>
          </div>
        </div>
      </footer>

      {/* Legal Modal */}
      <LegalDocumentModal
        isOpen={legalModalOpen}
        type={legalModalType}
        onClose={() => setLegalModalOpen(false)}
        onSwitchType={(t) => setLegalModalType(t)}
      />
    </div>
  );
};

export default PublicWebsite;
