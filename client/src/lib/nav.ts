/**
 * Where to go after sign-in. Only same-site paths are accepted, so a crafted
 * `?next=https://evil.example` or `//evil.example` link cannot redirect off-site.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}

/** The login URL that brings the user back to `path` afterwards. */
export const loginUrl = (path: string): string => (path && path !== '/' ? `/login?next=${encodeURIComponent(path)}` : '/login');
