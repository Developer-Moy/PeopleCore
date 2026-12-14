'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';
import type { SessionUser } from './types';

interface AuthValue {
  user: SessionUser | null;
  ready: boolean;
  expired: boolean;
  /** True after the user signs out on purpose (as opposed to a lost session). */
  signedOut: boolean;
  login: (email: string, password: string) => Promise<SessionUser>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  can: (...perms: string[]) => boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [expired, setExpired] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    api<{ user: SessionUser }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setReady(true));
    const onUnauthorized = () => {
      setUser((u) => {
        if (u) setExpired(true);
        return null;
      });
    };
    window.addEventListener('pc:unauthorized', onUnauthorized);
    return () => window.removeEventListener('pc:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ user: SessionUser }>('/auth/login', { method: 'POST', body: { email, password } });
    setExpired(false);
    setSignedOut(false);
    setUser(r.user);
    return r.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setSignedOut(true);
      setUser(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await api('/auth/logout-all', { method: 'POST' });
    } finally {
      setSignedOut(true);
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthValue>(
    () => ({ user, ready, expired, signedOut, login, logout, logoutAll, can: (...perms) => !!user && perms.some((p) => user.permissions.includes(p)) }),
    [user, ready, expired, signedOut, login, logout, logoutAll]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** The signed-in user, for components rendered only inside the authenticated shell. */
export function useUser(): SessionUser {
  const { user } = useAuth();
  if (!user) throw new Error('useUser requires a signed-in user');
  return user;
}
