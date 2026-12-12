// Routes that need no session: the login flow (`/login`, `/login/verify`,
// `/login/change-password`, any future `/login/*` step). One predicate for the
// edge middleware (skips the auth gate) and the live-updates mount in the root
// `Providers` (renders nothing there, so the login screens never call
// `/auth/me` and never trigger a refresh of a stale cookie).
//
// Dependency-free on purpose: `middleware.ts` runs on the edge runtime and must
// not pull the shared barrel (`lib/auth/edge-imports.test.ts`).

const PUBLIC_PATHS: ReadonlySet<string> = new Set(['/login', '/login/verify']);

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  // Nested login steps (`/login/change-password`, …) are public too.
  return pathname.startsWith('/login/');
}
