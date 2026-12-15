'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import { useAuth, useUser } from '@/lib/auth';
import { api, useApi } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import { fmtDateTime } from '@/lib/format';
import type { EmployeeSummary, Inbox, NotificationItem, Paged, PreferenceRow } from '@/lib/types';
import { Async, Badge, Icon, Modal, useToast } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: string;
  perm?: string[];
  badge?: boolean;
}

const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: 'nav-dashboard' },
  { to: '/organization', label: 'Organization', icon: 'nav-organization', perm: ['org.read'] },
  { to: '/employees', label: 'Employees', icon: 'nav-employees', perm: ['employee.read'] },
  { to: '/attendance', label: 'Attendance', icon: 'nav-attendance' },
  { to: '/leave', label: 'Leave & Holidays', icon: 'nav-leave' },
  { to: '/payroll', label: 'Payroll', icon: 'nav-payroll' },
  { to: '/approvals', label: 'Approvals', icon: 'nav-approvals', perm: ['approval.act'], badge: true },
  { to: '/reports', label: 'Reports & Audit', icon: 'nav-reports', perm: ['report.read', 'report.payroll', 'audit.read'] },
];
const NAV_R2: NavItem[] = [
  { to: '/recruitment', label: 'Recruitment (ATS)', icon: 'nav-recruitment' },
  { to: '/performance', label: 'Performance', icon: 'nav-performance' },
  { to: '/training', label: 'Training', icon: 'nav-training' },
  { to: '/assets', label: 'Assets', icon: 'nav-assets' },
];

const SEARCH_HINTS: Record<string, string> = {
  '/': 'Search employees, payroll runs, or policies...',
  '/organization': 'Search branches, departments, or positions...',
  '/employees': 'Search by Employee ID, name, or department...',
  '/attendance': 'Search attendance logs, shifts, or employees...',
  '/leave': 'Search leave requests, policies, or holidays...',
  '/payroll': 'Search payroll runs, payslips, or loans...',
  '/approvals': 'Search approvals, delegations, or templates...',
  '/reports': 'Search reports, audit events, or RBAC roles...',
  '/recruitment': 'Search requisitions, candidates, or interviews...',
  '/performance': 'Search appraisals, training courses, or assets...',
  '/training': 'Search courses, enrollments, or certificates...',
  '/assets': 'Search asset tags, serial numbers, or assignees...',
};

/** What the shell offers to the page inside it. */
interface ShellValue {
  refreshInbox: () => void;
}
const ShellContext = createContext<ShellValue>({ refreshInbox: () => {} });
export const useShell = (): ShellValue => useContext(ShellContext);

function GlobalSearch() {
  const { can } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<EmployeeSummary[]>([]);
  const section = `/${pathname.split('/')[1]}`;
  const hint = Object.hasOwn(SEARCH_HINTS, section) ? SEARCH_HINTS[section] : SEARCH_HINTS['/'];

  useEffect(() => {
    if (!can('employee.read') || q.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api<Paged<EmployeeSummary>>(`/employees?search=${encodeURIComponent(q.trim())}&limit=6`).then((r) => setResults(r.items)).catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, can]);

  return (
    <div className="search" role="search">
      <Icon name="search" size={18} />
      <input
        aria-label="Global search"
        placeholder={hint}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && can('employee.read')) {
            router.push(`/employees?search=${encodeURIComponent(q)}`);
            setQ('');
          }
          if (e.key === 'Escape') setQ('');
        }}
      />
      {results.length > 0 && (
        <div className="search-results">
          {results.map((r) => (
            <Link key={r.id} href={`/employees/${r.id}`} onClick={() => setQ('')}>
              <span><b>{r.name}</b> · {r.designation}</span>
              <span className="mono muted">{r.employeeId}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

type Channel = 'inApp' | 'email';

function PreferencesModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const prefs = useApi<{ events: PreferenceRow[] }>('/approvals/preferences');
  const [draft, setDraft] = useState<PreferenceRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  const rows = draft || prefs.data?.events || [];
  const toggle = (event: string, channel: Channel) => setDraft(rows.map((r) => (r.event === event ? { ...r, [channel]: !r[channel] } : r)));
  const save = async () => {
    setSaving(true);
    try {
      const preferences = Object.fromEntries(rows.filter((r) => !r.mandatory).map((r) => [r.event, { inApp: r.inApp, email: r.email }]));
      await api('/approvals/preferences', { method: 'PUT', body: { preferences } });
      toast('Notification preferences saved');
      onClose();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(false);
    }
  };
  const channels: Channel[] = ['inApp', 'email'];
  return (
    <Modal wide title="Notification Preferences" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={saving || !draft}>Save</button></>}>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Choose how PeopleCore tells you about each event. Critical notices are required by policy and cannot be turned off.</p>
      <Async state={prefs}>
        {() => (
          <table className="table dense">
            <thead><tr><th>Event</th><th style={{ textAlign: 'center' }}>In-app</th><th style={{ textAlign: 'center' }}>Email</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.event}>
                  <td>{r.label}{r.mandatory && <> <Badge kind="info">Required</Badge></>}</td>
                  {channels.map((ch) => (
                    <td key={ch} style={{ textAlign: 'center' }}>
                      <input type="checkbox" checked={r[ch]} disabled={r.mandatory} onChange={() => toggle(r.event, ch)} aria-label={`${r.label}: ${ch === 'inApp' ? 'in-app' : 'email'}`} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Async>
    </Modal>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const { data, reload } = useApi<{ unread: number; items: NotificationItem[] }>('/approvals/notifications');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const markRead = async () => {
    await api('/approvals/notifications/read', { method: 'POST' });
    reload();
  };
  const unread = data?.unread ?? 0;
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="bell" size={20} />
        {unread > 0 && <span className="dot" />}
      </button>
      {open && (
        <div className="popover">
          <div className="popover-head">
            Notifications
            <span style={{ display: 'flex', gap: 12 }}>
              {unread > 0 && <button className="link" onClick={markRead}>Mark all read</button>}
              <button className="link" onClick={() => { setOpen(false); setPrefsOpen(true); }}>Preferences</button>
            </span>
          </div>
          {!data?.items?.length && <div className="state">You’re all caught up.</div>}
          {data?.items?.map((n) => (
            <div key={n._id} className={`popover-item ${n.read ? '' : 'unread'}`}>
              <div style={{ fontWeight: 600 }}>{n.title}</div>
              {n.body && <div className="muted">{n.body}</div>}
              <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{fmtDateTime(n.createdAt)}</div>
            </div>
          ))}
        </div>
      )}
      {prefsOpen && <PreferencesModal onClose={() => setPrefsOpen(false)} />}
    </div>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  const { logout, logoutAll, can } = useAuth();
  const user = useUser();
  const router = useRouter();
  const pathname = usePathname();
  const inbox = useApi<Inbox>(can('approval.act') ? '/approvals/inbox' : null);
  const visible = NAV.filter((n) => !n.perm || can(...n.perm));
  const showR2 = can('r2.read');
  const roleLabel = user.roleLabels.find((r) => r !== 'Employee') || user.roleLabels[0];
  const pending = inbox.data?.counts?.all ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  const isActive = (to: string) => (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`));
  const link = (n: NavItem) => (
    <Link key={n.to} href={n.to} className={`nav-link ${isActive(n.to) ? 'active' : ''}`} aria-current={isActive(n.to) ? 'page' : undefined} onClick={() => setMenuOpen(false)}>
      <Icon name={n.icon} size={20} />
      {n.label}
      {n.badge && pending > 0 && <span className="count">{pending}</span>}
    </Link>
  );

  return (
    <div className="shell">
      {menuOpen && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`} aria-label="Primary">
        <div>
          <div className="brand-row">
            <Link href="/" className="brand" onClick={() => setMenuOpen(false)}>
              <img src="/icons/logo.svg" alt="" />
              <div>
                <div className="brand-name">PeopleCore</div>
                <div className="brand-sub">DataPollex HRMS</div>
              </div>
            </Link>
            <button type="button" className="icon-btn sidebar-close" aria-label="Close navigation" onClick={() => setMenuOpen(false)}>
              <X size={18} />
            </button>
          </div>
          <nav className="nav">
            {visible.map(link)}
            {showR2 && <div className="nav-section">Release 2 Modules</div>}
            {showR2 && NAV_R2.map(link)}
          </nav>
        </div>
        <div className="sidebar-foot">
          <button className="nav-link" onClick={async () => { await logout(); router.replace('/login'); }}>
            <Icon name="nav-signout" size={20} /> Sign Out
          </button>
          <button
            className="link"
            style={{ padding: '4px 8px', marginTop: 4 }}
            onClick={async () => {
              await logoutAll();
              router.replace('/login');
            }}
          >
            Sign out all devices
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" aria-label="Open navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
            <Menu size={20} />
          </button>
          <GlobalSearch />
          <div className="top-right">
            <Notifications />
            <div className="user-chip">
              <span className="avatar">{user.employee?.initials || user.email.slice(0, 2).toUpperCase()}</span>
              <div>
                <div className="user-name">{user.employee?.name || user.email}</div>
                <div className="user-role">{roleLabel}</div>
              </div>
            </div>
          </div>
        </header>
        <main className="workspace" id="main">
          <ShellContext.Provider value={{ refreshInbox: inbox.reload }}>{children}</ShellContext.Provider>
        </main>
      </div>
    </div>
  );
}
