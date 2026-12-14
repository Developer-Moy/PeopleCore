'use client';

import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * The page's query string plus a setter. Next's search params are read-only,
 * so changes are made on a copy and applied by navigating to the new URL.
 */
export function useQuery(): [URLSearchParams, (change: (params: URLSearchParams) => void, opts?: { replace?: boolean }) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const update = useCallback(
    (change: (p: URLSearchParams) => void, { replace = true }: { replace?: boolean } = {}) => {
      const next = new URLSearchParams(params.toString());
      change(next);
      const qs = next.toString();
      const url = qs ? `${pathname}?${qs}` : pathname;
      if (replace) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [params, router, pathname]
  );
  return [new URLSearchParams(params.toString()), update];
}
