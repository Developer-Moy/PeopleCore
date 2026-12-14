'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { safeNext } from '@/lib/nav';
import { useForm } from '@/components/ui';
import AuthFrame, { AuthIllustration } from '@/components/AuthFrame';

export function PasswordInput({ value, onChange, placeholder, invalid, autoComplete, label }: {
  value: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  placeholder: string;
  invalid?: boolean;
  autoComplete?: string;
  label?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="pw-wrap">
      <input className={`input pill-input ${invalid ? 'invalid' : ''}`} type={show ? 'text' : 'password'} value={value} onChange={onChange} placeholder={placeholder} aria-label={label || placeholder} autoComplete={autoComplete} />
      <button type="button" className="pw-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}>
        {show ? <Eye size={18} /> : <EyeOff size={18} />}
      </button>
    </div>
  );
}

const REMEMBER_KEY = 'pc_email';

function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const f = useForm({ email: '', password: '', remember: false });
  const { setValues } = f;

  // localStorage only exists in the browser, so read it after the first render.
  useEffect(() => {
    const remembered = localStorage.getItem(REMEMBER_KEY);
    if (remembered) setValues((v) => ({ ...v, email: remembered, remember: true }));
  }, [setValues]);

  const onSubmit = f.submit(async (v) => {
    await login(v.email, v.password);
    if (v.remember) localStorage.setItem(REMEMBER_KEY, v.email);
    else localStorage.removeItem(REMEMBER_KEY);
    router.replace(safeNext(params.get('next')));
  });

  return (
    <form onSubmit={onSubmit} noValidate>
      {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
      <div className="field">
        <input className={`input pill-input ${f.errors.email ? 'invalid' : ''}`} type="email" placeholder="Work email" aria-label="Work email" autoComplete="username" value={f.values.email} onChange={f.set('email')} />
        {f.errors.email && <span className="field-error">{f.errors.email}</span>}
      </div>
      <div className="field">
        <PasswordInput value={f.values.password} onChange={f.set('password')} placeholder="Password" autoComplete="current-password" invalid={!!f.errors.password} />
        {f.errors.password && <span className="field-error">{f.errors.password}</span>}
      </div>
      <div className="auth-row">
        <label>
          <input type="checkbox" checked={f.values.remember} onChange={f.set('remember')} /> Remember
        </label>
        <Link href="/forgot-password" className="link">Forgot Password?</Link>
      </div>
      <button className="btn primary block pill" disabled={f.submitting}>{f.submitting ? 'Signing in…' : 'Login'}</button>
    </form>
  );
}

type AuthTab = 'login' | 'mfa';

export default function Login() {
  const { user, ready, expired } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<AuthTab>('login');
  useEffect(() => {
    if (ready && user) router.replace(safeNext(params.get('next')));
  }, [ready, user, router, params]);
  if (user) return null;
  return (
    <AuthFrame lead="Sign in to your DataPollex employee account">
      <div className="auth-grid">
        <div className="auth-illus">
          <AuthIllustration />
        </div>
        <div>
          <div className="auth-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'login'} className={tab === 'login' ? 'active' : ''} onClick={() => setTab('login')}>Login</button>
            <button role="tab" aria-selected={tab === 'mfa'} className={`mfa ${tab === 'mfa' ? 'active' : ''}`} onClick={() => setTab('mfa')}>MFA</button>
          </div>
          {expired && tab === 'login' && <div className="alert info">Your session ended after a period of inactivity. Please sign in again.</div>}
          {tab === 'login' && <LoginForm />}
          {tab === 'mfa' && (
            <div className="alert info">
              Multi-factor authentication for privileged roles is planned (FR-AUTH-05). The method and mandatory role list are pending the security decision OD-10, so MFA enrolment is not enabled yet.
            </div>
          )}
        </div>
      </div>
    </AuthFrame>
  );
}
