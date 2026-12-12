// Phase 1 — auth DTO contracts shared between api and web.
//
// These Zod schemas are the single source of truth for request/response
// shapes per docs/13-api-design.md and docs/15-auth-strategy.md.
//
// The api side validates incoming bodies via ZodValidationPipe; the web side
// imports the same schemas for React Hook Form / TanStack Query typing.

import { z } from 'zod';

import { PermissionSchema } from './common';
import { TeamRefSchema } from './teams';
import { PasswordSchema } from './users';

// ─── Roles ────────────────────────────────────────────────

// Mirrors the `Role` enum in packages/database/prisma/schema.prisma. We
// cannot import the enum here without dragging the Prisma client into the
// shared package, so we keep a string-literal duplicate and rely on the
// database-level FK to keep them in sync.
export const Role = z.enum([
  'admin',
  'pracownik',
  'opiekun',
  'planista',
  'dyspozytor',
  'przewoznik',
  'eksport',
  'weryfikator',
]);
export type Role = z.infer<typeof Role>;

// ─── Permissions ──────────────────────────────────────────

/**
 * One catalog permission (docs/25 §2) — declared in `./common` since B6 (the
 * per-user overrides in `./users` need it, and `./users` must not import this
 * file); re-exported here, where it lived before.
 */
export { PermissionSchema } from './common';

// ─── Login flow ───────────────────────────────────────────

// POST /auth/login
export const LoginRequest = z.object({
  login: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const LoginResponse = z.object({
  sessionToken: z.string().length(64), // 32-byte hex
  maskedEmail: z.string(),
});
export type LoginResponse = z.infer<typeof LoginResponse>;

// POST /auth/verify-code
export const VerifyCodeRequest = z.object({
  sessionToken: z.string().length(64),
  code: z.string().regex(/^\d{6}$/),
});
export type VerifyCodeRequest = z.infer<typeof VerifyCodeRequest>;

// POST /auth/resend-code
export const ResendCodeRequest = z.object({
  sessionToken: z.string().length(64),
});
export type ResendCodeRequest = z.infer<typeof ResendCodeRequest>;

export const ResendCodeResponse = z.object({
  ok: z.literal(true),
  cooldownSec: z.number().int().nonnegative(),
});
export type ResendCodeResponse = z.infer<typeof ResendCodeResponse>;

// ─── Password reset (forgot-password) flow ────────────────
//
// Anti-enumeration (docs/15-auth-strategy.md#account-enumeration): keyed by
// `login`, always returns 200 with the SAME shape whether or not the account
// exists. Mirror of the 2FA decoy path.

// POST /auth/forgot-password
export const ForgotPasswordRequest = z.object({
  login: z.string().min(1).max(64),
});
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequest>;

export const ForgotPasswordResponse = z.object({
  // 64-char hex (32-byte) — same shape as the 2FA sessionToken, but lives in
  // the `pwreset:*` Redis namespace.
  sessionToken: z.string().length(64),
  maskedEmail: z.string(),
});
export type ForgotPasswordResponse = z.infer<typeof ForgotPasswordResponse>;

// POST /auth/reset-password (confirm with code + new password)
export const ResetPasswordRequest = z.object({
  sessionToken: z.string().length(64),
  code: z.string().regex(/^\d{6}$/),
  newPassword: PasswordSchema,
});
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequest>;

// POST /auth/resend-reset-code
export const ResendResetCodeRequest = z.object({
  sessionToken: z.string().length(64),
});
export type ResendResetCodeRequest = z.infer<typeof ResendResetCodeRequest>;

// ─── Change password (forced / self-service, authenticated) ─
//
// No current-password — the JWT session already proves identity (2FA gated
// the login). Callable while `mustChangePassword=true`.
export const ChangePasswordRequest = z.object({
  newPassword: PasswordSchema,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

// ─── Client-only form schemas (confirm-password pair) ─────
//
// The wire DTOs above carry only the fields the API needs. The web forms add a
// `confirm` field validated by a cross-field refine so the user sees a
// "passwords don't match" message before submit. These never hit the API —
// callers strip `confirm` (and `code` where relevant) before posting.
//
// The refine `path` is `['confirm']` so the error attaches to the confirm
// field's <FormMessage>. The literal `passwords-mismatch` message is replaced
// at render time with the i18n string (`passwordPolicy.mismatch`).

export const SetPasswordFormSchema = z
  .object({
    password: PasswordSchema,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    message: 'passwords-mismatch',
    path: ['confirm'],
  });
export type SetPasswordForm = z.infer<typeof SetPasswordFormSchema>;

/** Screen 2 (reset) — adds the 6-digit code to the password pair. */
export const ResetPasswordFormSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
    password: PasswordSchema,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    message: 'passwords-mismatch',
    path: ['confirm'],
  });
export type ResetPasswordForm = z.infer<typeof ResetPasswordFormSchema>;

// ─── User DTO ─────────────────────────────────────────────

// The session profile (`GET /auth/me` and the `{ user }` of every auth
// response). `carrierId` landed with docs/25 B6; a `vehicles` list was never
// added (the carrier panel loads its fleet itself). `alternateRoles`
// (multi-role) — не планируется, см. docs/03 §Multi-role.
export const UserDto = z.object({
  id: z.string().uuid(),
  login: z.string(),
  email: z.string().email(),
  name: z.string(),
  role: Role,
  /**
   * Forced-change gate. When true the user has a real session (2FA passed) but
   * must set a new password before doing anything else. The web middleware
   * decodes the `mt_access` claim and the `/auth/me` surface to enforce the
   * gate. Cleared by change-password / reset-password.
   */
  mustChangePassword: z.boolean(),
  /**
   * Leader flag over `role` (docs/28): "lider_planista" = `role: 'planista'` +
   * `lider: true`. Read from the database like `teams` — NOT a JWT claim, the
   * edge gating never depends on it. Panel, landing and nav still follow
   * `role`; the web only uses this for the label (`roles.lider.<role>`).
   */
  lider: z.boolean(),
  /**
   * The teams whose vehicles this user sees through a team (T3, 2026-11-13):
   * for a `dyspozytor` — every team whose dispatcher roster he is in
   * (`team_members`, kind=dyspozytor), active or not, sorted by name; `[]` for
   * a dyspozytor in no team (he sees nothing) and for EVERY other role — a
   * planista's own team is not here, it does not change what he sees. The web
   * picks singular / plural texts and shows the «Zespół» column at ≥ 2 teams
   * (docs/14 §7.9.21). Read from the database, never a JWT claim; replaces
   * the former single `teamId`, which was never on this DTO.
   */
  teams: z.array(TeamRefSchema),
  /**
   * Effective permissions of this user (docs/25 §3 B4), deduplicated, in
   * catalog (`PERMISSIONS`) order. Since B6 =
   * `effectivePermissionsFor(role, lider, extraPermissions, deniedPermissions)`
   * — the role's set plus the rights an admin granted this person, minus the
   * ones he revoked — so clients must treat this list as AUTHORITATIVE and
   * never re-derive it from `role`. The only allowed fallback is
   * `permissionsFor(role, lider)` while an api that does not send the field yet
   * is still deployed (version skew) — it misses the overrides.
   *
   * Built from the same DB row as `role` / `lider` — never a JWT claim.
   */
  permissions: z.array(PermissionSchema),
  /**
   * The carrier's own `Carrier.id` (docs/25 §3 B6, decision Q2): set for a
   * `przewoznik` that has a (live) Carrier row, `null` for every other user.
   * The web uses it for the carrier-scoped `/carriers/:id/...` calls — e.g. the
   * «Dokumenty» tab of a carrier holding `carrier_documents.read`; the api
   * still checks it against the session (`CarrierOwnershipGuard`), so it is a
   * convenience, not a credential. Read from the database, never a JWT claim.
   */
  carrierId: z.string().uuid().nullable(),
});
export type UserDto = z.infer<typeof UserDto>;

export const VerifyCodeResponse = z.object({
  user: UserDto,
});
export type VerifyCodeResponse = z.infer<typeof VerifyCodeResponse>;

export const RefreshResponse = z.object({
  user: UserDto,
});
export type RefreshResponse = z.infer<typeof RefreshResponse>;

// ─── Google SSO (docs/24, трек A) ─────────────────────────

/**
 * POST /auth/google — the whole client-side flow in one field.
 *
 * Google Identity Services runs entirely in the browser and hands us a signed
 * `id_token`; the api only verifies the signature and the claims, so there is
 * no redirect, no `state` and no callback route (docs/24 decision #5). A JWS is
 * three dot-separated base64url segments and the compact form has no other
 * shape, hence the regex — it rejects an obviously-wrong body before the
 * `google-auth-library` call, which is a network round-trip on a cold JWKS
 * cache. The 4096 cap is generous: a Workspace token is ~1 KB.
 */
export const GoogleLoginRequest = z.object({
  idToken: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/, 'Not a compact JWS'),
});
export type GoogleLoginRequest = z.infer<typeof GoogleLoginRequest>;

/**
 * Deliberately identical to {@link VerifyCodeResponse}: a Google sign-in ends
 * in exactly the same place as a completed 2FA — cookies set, user echoed — so
 * the web client can share the post-login path.
 */
export const GoogleLoginResponse = z.object({
  user: UserDto,
});
export type GoogleLoginResponse = z.infer<typeof GoogleLoginResponse>;

/**
 * Machine-readable reasons a Google sign-in was refused, carried in the RFC
 * 7807 envelope as `extensions.code` (the convention used by
 * `CARRIER_NOT_READY_CODE` and friends). The web reads them from
 * `err.data.extensions.code` and picks a localised message — the human text in
 * `detail` is a fallback, never parsed.
 *
 * All of these are terminal for the Google path; the password form stays
 * available in every case.
 */

/** The Google account fails the `SSO_ALLOWED_HD` domain gate. */
export const SSO_DOMAIN_NOT_ALLOWED = 'SSO_DOMAIN_NOT_ALLOWED' as const;
/**
 * No account here has this address.
 * The admin creates the account first (Użytkownicy); Google only proves identity.
 */
export const SSO_NO_ACCOUNT = 'SSO_NO_ACCOUNT' as const;
/** Carriers are not employees; they sign in with login + password + 2FA. */
export const SSO_NOT_FOR_CARRIER = 'SSO_NOT_FOR_CARRIER' as const;
/**
 * This deployment has no Google client id configured, so
 * the Google path is off entirely. Expected in dev/test, a misconfiguration
 * anywhere else — the web hides the button when the id is absent, so seeing
 * this means the api and the bundle disagree.
 */
export const SSO_NOT_CONFIGURED = 'SSO_NOT_CONFIGURED' as const;

export const SSO_ERROR_CODES = [
  SSO_DOMAIN_NOT_ALLOWED,
  SSO_NO_ACCOUNT,
  SSO_NOT_FOR_CARRIER,
  SSO_NOT_CONFIGURED,
] as const;
export type SsoErrorCode = (typeof SSO_ERROR_CODES)[number];

/**
 * 422 — `lider: true` on a role outside `LIDER_ROLES` (docs/28 §1). Lives in
 * `./common` (the users refine needs it and `./users` cannot import this
 * file); re-exported here next to the other auth contracts.
 */
export { USER_LIDER_REQUIRES_LIDER_ROLE } from './common';

