'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { useForm } from '@/components/ui';
import AuthFrame from '@/components/AuthFrame';
import { PasswordInput } from './Login';

export function ForgotPassword() {
  const f = useForm({ email: '' });
  const [sent, setSent] = useState('');
  const onSubmit = f.submit(async (v) => {
    const r = await api<{ message: string }>('/auth/forgot-password', { method: 'POST', body: v });
    setSent(r.message);
  });
  return (
    <AuthFrame title="Reset your password" lead="We’ll email a single-use link that expires in 30 minutes." wide={false}>
      <div style={{ marginTop: 24 }}>
        {sent ? (
          <div className="alert success" role="status">{sent}</div>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
            <div className="field">
              <input className="input pill-input" type="email" placeholder="Work email" aria-label="Work email" value={f.values.email} onChange={f.set('email')} />
              {f.errors.email && <span className="field-error">{f.errors.email}</span>}
            </div>
            <button className="btn primary block pill" disabled={f.submitting}>Send reset link</button>
          </form>
        )}
        <p style={{ textAlign: 'center', marginTop: 16 }}><Link className="link" href="/login">Back to sign in</Link></p>
      </div>
    </AuthFrame>
  );
}

export function ResetPassword() {
  const params = useSearchParams();
  const f = useForm({ password: '', confirm: '' });
  const [done, setDone] = useState(false);
  const onSubmit = f.submit(async (v) => {
    if (v.password !== v.confirm) throw Object.assign(new Error('Passwords do not match'), { fields: { confirm: 'Passwords do not match' } });
    await api('/auth/reset-password', { method: 'POST', body: { token: params.get('token') || '', password: v.password } });
    setDone(true);
  });
  return (
    <AuthFrame title="Choose a new password" lead="Signing in again will be required on your other devices." wide={false}>
      <div style={{ marginTop: 24 }}>
        {done ? (
          <div className="alert success" role="status">Password updated. <Link className="link" href="/login">Sign in</Link></div>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
            <div className="field">
              <PasswordInput value={f.values.password} onChange={f.set('password')} placeholder="New password" autoComplete="new-password" />
              {f.errors.password ? <span className="field-error">{f.errors.password}</span> : <span className="muted" style={{ fontSize: 11 }}>At least 12 characters, with a letter and a number.</span>}
            </div>
            <div className="field">
              <PasswordInput value={f.values.confirm} onChange={f.set('confirm')} placeholder="Re-enter new password" autoComplete="new-password" />
              {f.errors.confirm && <span className="field-error">{f.errors.confirm}</span>}
            </div>
            <button className="btn primary block pill" disabled={f.submitting}>Update password</button>
          </form>
        )}
      </div>
    </AuthFrame>
  );
}

export function Activate() {
  const params = useSearchParams();
  const f = useForm({ password: '', confirm: '' });
  const [done, setDone] = useState(false);
  const onSubmit = f.submit(async (v) => {
    if (v.password !== v.confirm) throw Object.assign(new Error('Passwords do not match'), { fields: { confirm: 'Passwords do not match' } });
    await api('/auth/activate/confirm', { method: 'POST', body: { token: params.get('token') || '', password: v.password } });
    setDone(true);
  });
  return (
    <AuthFrame title="Account activation" lead="Set your password to activate your DataPollex account." wide={false}>
      <div style={{ marginTop: 24 }}>
        {done ? (
          <div className="alert success" role="status">Your account is active. <Link className="link" href="/login">Sign in</Link></div>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            {f.formError && <div className="alert error" role="alert">{f.formError}</div>}
            <div className="field">
              <PasswordInput value={f.values.password} onChange={f.set('password')} placeholder="Password" autoComplete="new-password" invalid={!!f.errors.password} />
              {f.errors.password ? <span className="field-error">{f.errors.password}</span> : <span className="muted" style={{ fontSize: 11 }}>At least 12 characters, with a letter and a number.</span>}
            </div>
            <div className="field">
              <PasswordInput value={f.values.confirm} onChange={f.set('confirm')} placeholder="Re-enter password" autoComplete="new-password" invalid={!!f.errors.confirm} />
              {f.errors.confirm && <span className="field-error">{f.errors.confirm}</span>}
            </div>
            <button className="btn primary block pill" disabled={f.submitting}>{f.submitting ? 'Activating…' : 'Activate Account'}</button>
          </form>
        )}
      </div>
    </AuthFrame>
  );
}
