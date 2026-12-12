'use client';

// Live updates over SSE (docs/35 stage 3) — the mount in the root <Providers>.
//
// <Providers> wraps EVERY route, the login pages included, so the path is
// checked first: on `/login` and `/login/*` (verify, change-password) nothing
// renders and `useAuth` / `useCan` are never called. Calling them there would
// fire `GET /auth/me`, and its 401 would make `fetchWithRefresh` try
// `/auth/refresh` with whatever stale cookie the browser still holds.
// The predicate is the middleware's (`lib/auth/publicPaths.ts`).

import { usePathname } from 'next/navigation';

import { isPublicPath } from '@/lib/auth/publicPaths';

import { LiveUpdatesGate } from './LiveUpdatesGate';

export function LiveUpdates() {
  const pathname = usePathname();
  if (isPublicPath(pathname)) return null;
  return <LiveUpdatesGate />;
}
