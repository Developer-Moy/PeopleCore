'use client';

import { Suspense, useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { loginUrl } from '@/lib/nav';
import Layout from '@/components/Layout';
import { Loading } from '@/components/ui';

/** Every page in this group needs a session; signed-out visitors go to the login page. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const { user, ready, signedOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (!ready || user) return;
    // After an explicit sign-out, start fresh; otherwise come back here (query string included) after login.
    router.replace(signedOut ? '/login' : loginUrl(pathname + window.location.search));
  }, [ready, user, signedOut, router, pathname]);
  if (!ready || !user) return <div style={{ padding: 48 }}><Loading /></div>;
  return (
    <Layout>
      <Suspense fallback={<Loading />}>{children}</Suspense>
    </Layout>
  );
}
