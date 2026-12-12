// Test factory for `AuthUser` (docs/25 §3 B2.0).
//
// `AuthUser.permissions` is required and, in production, only
// `JwtAccessStrategy.validate` fills it (`permissionsFor(role, lider)`). Specs
// build users here so the set is derived the same way — never hand-written,
// never stale after `role` changes. Pass `permissions` explicitly only to model
// an exotic user (e.g. a B6 override, or the guard's fail-closed branch).
//
// Not a spec file and imports nothing from Jest: usable from any test helper.

import { permissionsFor, type Permission, type Role } from '@magguarantee/shared';

import type { AuthUser } from '../../modules/auth/decorators/current-user.decorator';

/**
 * Everything but `role`: the role is the first argument, and the permission set
 * is derived from it — overriding one without the other would build a user the
 * strategy can never produce.
 */
export type AuthUserOverrides = Partial<Omit<AuthUser, 'role'>>;

/**
 * A user as `JwtAccessStrategy.validate` would attach it to `req.user`.
 * Defaults: `sub` `u-<role>`, `login`/`name` `<role>`, `email`
 * `<role>@example.com`, `mustChangePassword` false, `teamIds` `[]` (no team);
 * `lider` stays absent unless given (its "none" meaning).
 * `permissions` = `permissionsFor(role, overrides.lider ?? false)` unless given.
 */
export function makeAuthUser(role: Role, overrides: AuthUserOverrides = {}): AuthUser {
  const { permissions, ...rest } = overrides;
  return {
    sub: `u-${role}`,
    login: role,
    email: `${role}@example.com`,
    name: role,
    mustChangePassword: false,
    teamIds: [],
    ...rest,
    // After the spread: a stray `role` in an untyped overrides object cannot
    // desynchronise the role from its permission set.
    role,
    permissions: permissions ?? new Set(permissionsFor(role, overrides.lider ?? false)),
  };
}

/**
 * The same person under another role — replaces `{ ...user, role: 'admin' }`,
 * which would keep the OLD role's permission set. `role` and `permissions` of
 * `base` are dropped and re-derived (`lider` and every other field are kept);
 * `overrides` apply on top, as in {@link makeAuthUser}.
 */
export function withRole(base: AuthUser, role: Role, overrides: AuthUserOverrides = {}): AuthUser {
  const { role: _previousRole, permissions: _previousPermissions, ...person } = base;
  return makeAuthUser(role, { ...person, ...overrides });
}

/**
 * The same user with one permission revoked and the role kept — the shape a
 * B6 `deniedPermissions` entry produces. Lets a spec prove that a service
 * capability is decided by `can()` and not by `role` (docs/25 §3 B3).
 * `base` is not mutated.
 */
export function withoutPermission(base: AuthUser, permission: Permission): AuthUser {
  const permissions = new Set(base.permissions);
  permissions.delete(permission);
  return { ...base, permissions };
}
