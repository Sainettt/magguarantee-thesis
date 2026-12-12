import { createParamDecorator, ExecutionContext } from '@nestjs/common';

import type { Permission, Role } from '@magguarantee/shared';

/**
 * Shape attached to `req.user` by JwtAccessStrategy after a successful JWT
 * validation. Controllers consume this via `@CurrentUser()`.
 */
export interface AuthUser {
  sub: string; // userId
  login: string;
  email: string;
  name: string;
  role: Role;
  // Forced change-password gate (docs/15-auth-strategy.md). When true the
  // user has a valid session but must set a new password. DB-sourced — see
  // JwtAccessStrategy.validate.
  mustChangePassword: boolean;
  // The teams whose vehicles a dyspozytor sees (Phase 11; several since T3,
  // 2026-11-13): the ids of every team whose DISPATCHER roster he is in
  // (`team_members`, kind=dyspozytor), active or not. `[]` for every other
  // role — a planista's own membership is not about visibility — and for a
  // dyspozytor in no team, who sees an EMPTY fleet/km/delegation/GPS scope
  // (explicit empty set → 0 rows, never "all"). Resolved from the DB in
  // JwtAccessStrategy.validate on every request (like mustChangePassword), NOT
  // carried in the JWT payload. Replaces the single `teamId` (`User.teamId`,
  // DEPRECATED and unread since T3).
  //
  // Required on purpose (a forgotten value must not compile); tests build
  // users with `makeAuthUser`, which defaults it to `[]`. Read it through
  // `common/authz/dispatcher-scope.ts`.
  teamIds: readonly string[];
  // Leader flag over `role` (docs/28 §1). DB-sourced in
  // JwtAccessStrategy.validate like `teamIds` — NOT a JWT claim. Scope branches
  // still key on `role` alone; the permissions layer reads `(role, lider)` via
  // `permissions` below.
  //
  // Optional on the type so the existing `AuthUser` fixtures stay valid; the
  // strategy ALWAYS sets it. `undefined` means "not a leader".
  lider?: boolean;
  // Effective permissions of this request (docs/25 §3 B2, B6). Computed ONCE in
  // JwtAccessStrategy.validate from the same DB row as above —
  // `effectivePermissionsFor(role, lider, extraPermissions, deniedPermissions)`
  // — and read by PermissionsGuard and `can()` (common/authz/can.ts).
  //
  // Required on purpose: a user object without it would make every
  // `@RequirePermission` route answer 403 (the guard fails closed and never
  // recomputes from the role). Tests build users with
  // `common/testing/make-auth-user.ts#makeAuthUser`.
  permissions: ReadonlySet<Permission>;
  jti?: string; // present only on refresh tokens
  // `exp` of the access token this request came with (seconds since epoch),
  // copied from the verified payload by JwtAccessStrategy.validate — the same
  // for the `mt_access` cookie and the Bearer header. The live stream ends at
  // it (docs/35 decision 11). Optional: fixtures and a token without `exp`
  // (never minted by AuthService) leave it out.
  exp?: number;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    if (!req.user) {
      // This should be impossible — the global JwtAuthGuard runs first and
      // would have thrown 401 by now. Keep the assertion to surface bugs.
      throw new Error('CurrentUser decorator used on a route without JWT guard');
    }
    return req.user;
  },
);
