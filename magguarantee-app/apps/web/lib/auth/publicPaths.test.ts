// The public-path predicate shared by the middleware and the live-updates
// mount (docs/35 stage 3): the login flow is public, nothing else is.

import { describe, expect, it } from 'vitest';

import { isPublicPath } from './publicPaths';

describe('isPublicPath', () => {
  it.each(['/login', '/login/verify', '/login/change-password', '/login/anything'])(
    '%s is public',
    (path) => {
      expect(isPublicPath(path)).toBe(true);
    },
  );

  it.each(['/', '/loginx', '/employee', '/carrier/claims', '/eksport/delegations'])(
    '%s is not',
    (path) => {
      expect(isPublicPath(path)).toBe(false);
    },
  );
});
