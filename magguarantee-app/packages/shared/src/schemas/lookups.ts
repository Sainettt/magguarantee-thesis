// Wave 3 — Lookups DTO contracts.
//
// Source of truth for `/api/v1/lookups/*` per docs/13-api-design.md#lookups.
// All endpoints are read-only and accessible by every authenticated user
// (no @Roles restriction) — they back the dropdowns in the UI.

import { z } from 'zod';

import { RoleSchema, UuidSchema } from './common';
import { PlannerTeamSchema, TeamRefWithActiveSchema } from './teams';

/**
 * Compact `{id, login, name, lider}` used by the people-pickers. `lider` lets a
 * picker label a leader "(lider)" (docs/28); it does not change who is listed.
 */
export const LookupUserSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
  lider: z.boolean(),
});
export type LookupUserDto = z.infer<typeof LookupUserSchema>;

export const LookupUserListSchema = z.array(LookupUserSchema);
export type LookupUserListDto = z.infer<typeof LookupUserListSchema>;

/**
 * A row of `GET /lookups/planisci` — {@link LookupUserSchema} plus the
 * planista's team (2026-11-12, company-wide teams): `{ id, name, active }` of
 * the team whose planiści roster he is in, `null` when he is in none. A
 * planista is in at most one team. The team does not change what the planista
 * sees. `active` (T2, 2026-11-13): a team with `active: false` counts as «bez
 * zespołu» for his vehicles — use `effectivePlannerTeam(row.team)` — so the
 * vehicle form offers the manual team choice (docs/14 §7.9.20 A, Z3).
 */
export const LookupPlannerSchema = LookupUserSchema.extend({
  team: PlannerTeamSchema.nullable(),
});
export type LookupPlannerDto = z.infer<typeof LookupPlannerSchema>;

export const LookupPlannerListSchema = z.array(LookupPlannerSchema);
export type LookupPlannerListDto = z.infer<typeof LookupPlannerListSchema>;

/**
 * A row of `GET /lookups/dyspozytor` — {@link LookupUserSchema} plus the
 * teams whose dispatcher roster he is in (T3, 2026-11-13: a dyspozytor may be
 * in several teams): `[{ id, name, active }]`, sorted by name, `[]` when he is
 * in none. Inactive teams are listed too (`active: false`) — the membership
 * still exists. The web uses it for the «także w: …» hint of the team form
 * (docs/14 §7.9.21).
 */
export const LookupDispatcherSchema = LookupUserSchema.extend({
  teams: z.array(TeamRefWithActiveSchema),
});
export type LookupDispatcherDto = z.infer<typeof LookupDispatcherSchema>;

export const LookupDispatcherListSchema = z.array(LookupDispatcherSchema);
export type LookupDispatcherListDto = z.infer<typeof LookupDispatcherListSchema>;

// ─── Planista pickers for docs/29 ────────────────────────

/**
 * Query for `GET /lookups/planisci/transfer-targets` — the «Nowy planista»
 * picker of a transfer request (docs/29 U2): every ACTIVE planista, minus the
 * CURRENT planista of `vehicleId` when given (unknown vehicle → nobody
 * excluded; the request endpoint re-checks the target anyway). Rows are
 * {@link LookupPlannerSchema} — the planista's `team` like `/lookups/planisci`
 * (docs/41 stage 2: the second line «login · zespół X» of the picker, docs/14
 * §26.7).
 */
export const PlannerTransferTargetsQuerySchema = z
  .object({
    vehicleId: UuidSchema.optional(),
  })
  .strict();
export type PlannerTransferTargetsQuery = z.infer<
  typeof PlannerTransferTargetsQuerySchema
>;

// CertificateL was collapsed from enum L1/L2/L3 to a Boolean TAK/NIE flag in
// 20260515130307_vehicle_certificate_l_to_boolean. No lookup needed — UI
// renders a single TAK/NIE switch.

// ─── Carriers picker (Phase 4.4; docs/41 stage 2) ────────

/**
 * A row of `GET /lookups/carriers` — the «Przewoźnik» picker (docs/41 §4.3,
 * docs/14 §26.7): label `company ?? name ?? login` (`carrierDisplayLabel`),
 * second line «login · NIP …». Only LIVE carriers (archived = soft-deleted
 * ones never appear, docs/39).
 *
 * `hasPendingMarks` — «Do uzupełnienia» (docs/36 §2): the picker shows the
 * small static badge (docs/41 §6.1 п. 8), lit exactly like the badge of the
 * carriers list — the carrier's own `pendingFields` is non-empty OR at least
 * one of its ACTIVE, live vehicles / trailers / drivers holds a mark
 * (`CarrierDto.pendingFleet` total > 0). Missing documents do not count.
 *
 * The former `active` flag is gone (docs/41 stage 2): no client read it, and
 * after docs/39 a live carrier is never inactive — «Archiwizuj» replaced the
 * «Aktywny» switch.
 */
export const LookupCarrierSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
  company: z.string().nullable(),
  /** `Carrier.nip` (NOT NULL; a foreign carrier's local tax id). */
  nip: z.string(),
  hasPendingMarks: z.boolean(),
});
export type LookupCarrierDto = z.infer<typeof LookupCarrierSchema>;

export const LookupCarrierListSchema = z.array(LookupCarrierSchema);
export type LookupCarrierListDto = z.infer<typeof LookupCarrierListSchema>;

/** Most rows `GET /lookups/carriers?q=` returns (Phase 4.4 cap; no cap without `q`). */
export const LOOKUP_CARRIERS_SEARCH_LIMIT = 100;

/**
 * Query-param schema for `GET /lookups/carriers` (docs/41 §4.3):
 *  - no `q` — EVERY live carrier of the caller's scope, no cap (the web loads
 *    the list once and filters in the browser);
 *  - `q` — case-insensitive substring of `login`, `name`, `company` or `nip`
 *    (no accent folding), at most {@link LOOKUP_CARRIERS_SEARCH_LIMIT} rows.
 * Both sorted by `compareCarriersByLabel` (label, Polish collation, then
 * login); with `q` the cap keeps the FIRST rows of that order.
 */
export const LookupCarrierFiltersSchema = z
  .object({
    q: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type LookupCarrierFilters = z.infer<typeof LookupCarrierFiltersSchema>;

// ─── Users picker (Phase 4.5) ────────────────────────────

/**
 * Compact `{id, login, name, role, active}` for the admin users autocomplete
 * used by the audit log filter (Phase 4.5). Like `LookupCarrierSchema` —
 * intentionally narrower than the full `UserDto` from `./users.ts` so the
 * picker payload stays small. Soft-deleted users are excluded.
 *
 * Role-gated to `admin` at the controller level; the picker surfaces every
 * employee role (including inactive accounts so the admin can filter audit
 * rows tied to deactivated users).
 */
export const LookupUserAdminSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
  role: RoleSchema,
  /** Leader flag over `role` (docs/28). */
  lider: z.boolean(),
  active: z.boolean(),
});
export type LookupUserAdminDto = z.infer<typeof LookupUserAdminSchema>;

export const LookupUserAdminListSchema = z.array(LookupUserAdminSchema);
export type LookupUserAdminListDto = z.infer<
  typeof LookupUserAdminListSchema
>;

/**
 * Query-param schema for `GET /lookups/users`. Free substring match across
 * `login` + `name`; result set capped at 100 rows by the service.
 */
export const LookupUserAdminFiltersSchema = z
  .object({
    q: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type LookupUserAdminFilters = z.infer<
  typeof LookupUserAdminFiltersSchema
>;
