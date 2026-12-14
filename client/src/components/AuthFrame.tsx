'use client';

import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';

/** Simple stand-in for the Figma "employee folder and verification" illustration. */
export function AuthIllustration() {
  return (
    <svg width="224" height="192" viewBox="0 0 224 192" role="img" aria-label="Employee records illustration">
      <rect x="70" y="42" width="66" height="74" rx="6" fill="#fff" stroke="#c5c6d2" />
      <circle cx="74" cy="44" r="9" fill="#0b1c30" />
      <path d="M70 44l3 3 6-6" stroke="#d97707" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      <rect x="96" y="60" width="62" height="34" rx="4" fill="#2563eb" />
      <circle cx="110" cy="77" r="5" fill="#fff" />
      <rect x="120" y="74" width="28" height="5" rx="2.5" fill="#fff" />
      <rect x="62" y="88" width="104" height="66" rx="8" fill="#e8eeff" stroke="#b9c6ee" />
      <circle cx="86" cy="113" r="8" fill="#fff" />
      <rect x="100" y="110" width="50" height="6" rx="3" fill="#fff" />
      <rect x="86" y="128" width="62" height="5" rx="2.5" fill="#fff" />
      <circle cx="32" cy="96" r="10" fill="#618bff" />
      <path d="M20 124a12 12 0 0 1 24 0z" fill="#0b1c30" />
      <rect x="26" y="124" width="4" height="30" rx="2" fill="#2563eb" />
      <rect x="34" y="124" width="4" height="30" rx="2" fill="#2563eb" />
    </svg>
  );
}

export default function AuthFrame({ title = 'PeopleCore Workspace', lead, children, wide = true }: { title?: string; lead?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="auth">
      <header className="auth-top">
        <div className="brand" style={{ padding: 0 }}>
          <img src="/icons/logo.svg" alt="" />
          <div>
            <div className="brand-name">PeopleCore</div>
            <div className="brand-sub">DataPollex HRMS</div>
          </div>
        </div>
        <span className="tag">Internal Workspace · MFA Ready</span>
      </header>
      <main className="auth-body">
        <div className="auth-card" style={wide ? undefined : { maxWidth: 460 }}>
          <span className="auth-badge"><ShieldCheck size={22} /></span>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
          {children}
        </div>
        <footer className="auth-foot">
          <a href="#release-notes" onClick={(e) => e.preventDefault()}>Release Notes</a>
          <div>version 1.0 · DP-PC-SRS-001</div>
          <div>Copyright © 2026 DataPollex PeopleCore HRMS</div>
        </footer>
      </main>
    </div>
  );
}
