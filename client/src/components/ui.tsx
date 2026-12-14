'use client';

import { createContext, useCallback, useContext, useEffect, useId, useState, type ChangeEvent, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { label, tone, type Tone } from '@/lib/format';
import type { ApiError, ApiState } from '@/lib/api';
import { errorMessage, type FieldErrors } from '@/lib/forms';

/** Figma icon asset rendered as a mask so it follows the text colour. */
export function Icon({ name, size = 20, className = '' }: { name: string; size?: number; className?: string }) {
  const style = { width: size, height: size, '--icon': `url(/icons/${name}.svg)` } as CSSProperties;
  return <span aria-hidden="true" className={`icon ${className}`} style={style} />;
}

export function PageHeader({ title, subtitle, children, crumbs }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode; crumbs?: ReactNode }) {
  return (
    <>
      {crumbs}
      <div className="page-head">
        <div>
          <h1 className="page-title">{title}</h1>
          {subtitle && <p className="page-sub" style={{ margin: 0 }}>{subtitle}</p>}
        </div>
        {children}
      </div>
    </>
  );
}

export interface CountItem<K extends string = string> {
  key: K;
  label: string;
  count?: number | null;
}

/** "All 482 · Active 446 · ..." filter chips plus the More / grid / list tools. */
export function CountBar<K extends string>({ items, value, onChange, view, onView, onMore }: {
  items: CountItem<K>[];
  value: K;
  onChange?: (key: K) => void;
  view?: 'grid' | 'list';
  onView?: (view: 'grid' | 'list') => void;
  onMore?: () => void;
}) {
  return (
    <div className="countbar">
      <div className="counts" role="tablist">
        {items.map((it) => (
          <button key={it.key} role="tab" aria-selected={value === it.key} className={`count-btn ${value === it.key ? 'active' : ''}`} onClick={() => onChange?.(it.key)}>
            {it.label}
            <span className="num">{it.count ?? '–'}</span>
          </button>
        ))}
      </div>
      <div className="view-tools">
        <button className="chip-btn" onClick={onMore} type="button">
          <Icon name="filter" size={16} /> More
        </button>
        <button className={`icon-btn ${view !== 'list' ? 'active' : ''}`} aria-label="Grid view" aria-pressed={view !== 'list'} onClick={() => onView?.('grid')} type="button">
          <Icon name="grid" size={18} />
        </button>
        <button className={`icon-btn ${view === 'list' ? 'active' : ''}`} aria-label="List view" aria-pressed={view === 'list'} onClick={() => onView?.('list')} type="button">
          <Icon name="list" size={18} />
        </button>
      </div>
    </div>
  );
}

export type BadgeColor = 'blue' | 'green' | 'red' | 'amber' | 'navy' | 'brown';

/** KPI module card with the overlapping round icon badge. */
export function ModuleCard({ icon, iconNode, color = 'blue', title, subtitle, footLabel, value, valueClass = '', onClick, to }: {
  icon?: string;
  iconNode?: ReactNode;
  color?: BadgeColor;
  title: ReactNode;
  subtitle?: ReactNode;
  footLabel?: ReactNode;
  value?: ReactNode;
  valueClass?: string;
  onClick?: () => void;
  to?: string;
}) {
  const content = (
    <>
      <span className={`card-badge bg-${color}`}>{iconNode || (icon && <Icon name={icon} size={20} />)}</span>
      <div className="card-title">{title}</div>
      <div className="card-sub">{subtitle}</div>
      <div className="card-foot">
        <span>{footLabel}</span>
        <b className={valueClass}>{value ?? '–'}</b>
      </div>
    </>
  );
  if (onClick) return <button type="button" className="card" onClick={onClick}>{content}</button>;
  if (to) return <Link className="card" href={to}>{content}</Link>;
  return <div className="card">{content}</div>;
}

export interface TabItem<K extends string = string> {
  key: K;
  label: ReactNode;
}

export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: TabItem<K>[]; value: K; onChange: (key: K) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={value === t.key} className={`tab ${value === t.key ? 'active' : ''}`} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ status, children, kind }: { status?: string | null; children?: ReactNode; kind?: Tone | 'primary' }) {
  return <span className={`badge ${kind ?? tone(status)}`}>{children ?? label(status)}</span>;
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" style={{ height: 18 }} />
      ))}
    </div>
  );
}

export function Empty({ children = 'Nothing to show yet.' }: { children?: ReactNode }) {
  return <div className="state">{children}</div>;
}

export function ErrorState({ error, onRetry }: { error: ApiError | Error | null; onRetry?: () => void }) {
  if (error && 'status' in error && error.status === 403) return <div className="state">You don’t have access to this information. Ask an administrator if you need it.</div>;
  return (
    <div className="state error" role="alert">
      {error?.message || 'Something went wrong.'} {onRetry && <button className="link" onClick={onRetry}>Try again</button>}
    </div>
  );
}

/** Renders loading / error / empty / content states consistently (UI-04). */
export function Async<T>({ state, empty, children, rows }: {
  state: ApiState<T>;
  empty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
  rows?: number;
}) {
  if (state.loading && !state.data) return <Loading rows={rows} />;
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Loading rows={rows} />;
  if (empty?.(state.data)) return <Empty />;
  return <>{children(state.data)}</>;
}

export interface FieldControlProps {
  id: string;
  'aria-invalid': boolean;
  'aria-describedby'?: string;
}

export function Field({ label: text, required, error, children, hint }: {
  label: ReactNode;
  required?: boolean;
  error?: string;
  hint?: ReactNode;
  children: ReactNode | ((props: FieldControlProps) => ReactNode);
}) {
  const id = useId();
  const child = typeof children === 'function' ? children({ id, 'aria-invalid': !!error, 'aria-describedby': error ? `${id}-err` : undefined }) : children;
  return (
    <div className="field">
      <label htmlFor={id}>
        {text}
        {required && <span className="req" aria-hidden="true">*</span>}
      </label>
      {child}
      {hint && !error && <span className="muted" style={{ fontSize: 12 }}>{hint}</span>}
      {error && <span className="field-error" id={`${id}-err`}>{error}</span>}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close" type="button">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

/** Confirm destructive or irreversible actions (UI-04). */
export function useConfirm(): [(opts: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [pending, setPending] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((opts: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ ...opts, resolve })), []);
  const finish = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };
  const dialog = pending && (
    <Modal
      title={pending.title}
      onClose={() => finish(false)}
      footer={
        <>
          <button className="btn" onClick={() => finish(false)}>Cancel</button>
          <button className={`btn ${pending.danger ? 'danger' : 'primary'}`} onClick={() => finish(true)}>{pending.confirmLabel || 'Confirm'}</button>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 14 }}>{pending.message}</p>
    </Modal>
  );
  return [confirm, dialog];
}

type ToastKind = 'success' | 'error' | 'info';
type PushToast = (message: string, kind?: ToastKind) => void;

const ToastContext = createContext<PushToast>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Array<{ id: number; message: string; kind: ToastKind }>>([]);
  const push = useCallback<PushToast>((message, kind = 'success') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = (): PushToast => useContext(ToastContext);

export function Pager({ page, pages, onChange }: { page: number; pages?: number; onChange: (page: number) => void }) {
  if (!pages || pages <= 1) return null;
  const nums = Array.from({ length: Math.min(pages, 5) }, (_, i) => Math.min(Math.max(1, page - 2), Math.max(1, pages - 4)) + i);
  return (
    <div className="pager">
      <button disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
      {nums.map((n) => (
        <button key={n} className={n === page ? 'active' : ''} aria-current={n === page ? 'page' : undefined} onClick={() => onChange(n)}>{n}</button>
      ))}
      <button disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button>
    </div>
  );
}

type InputEvent = ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>;

/** Small helper for forms: tracks values, field errors from the API, and submitting state. */
export function useForm<V extends Record<string, unknown>>(initial: V) {
  const [values, setValues] = useState<V>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /** onChange handler for a field: accepts an input event or a raw value. */
  const set = (k: keyof V & string) => (e: InputEvent | V[keyof V]) => {
    const value = e && typeof e === 'object' && 'target' in e && e.target
      ? (e.target instanceof HTMLInputElement && e.target.type === 'checkbox' ? e.target.checked : e.target.value)
      : e;
    setValues((v) => ({ ...v, [k]: value }));
  };
  const submit = (fn: (values: V) => Promise<unknown> | unknown) => async (e?: FormEvent) => {
    e?.preventDefault();
    setSubmitting(true);
    setErrors({});
    setFormError('');
    try {
      await fn(values);
    } catch (err) {
      setErrors((err as { fields?: FieldErrors }).fields || {});
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };
  return { values, setValues, set, errors, formError, submitting, submit };
}
