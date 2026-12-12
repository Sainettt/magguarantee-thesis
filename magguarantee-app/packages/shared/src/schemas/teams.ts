// Phase 11 — Team DTO contracts (company-wide teams since 2026-11-12).
//
// Source of truth for `/api/v1/teams/*` (admin CRUD) and `/api/v1/lookups/teams`
// per docs/13-api-design.md#teams-admin-only.
//
// Пересмотрено 2026-11-12 (stage T1 «Teams — общефирменные команды»; cancels
// the 2026-10-29 decision "the catalog holds dispatch teams only"): a `Team` is
// a COMPANY-WIDE myfloat team with two rosters, both stored in `team_members`:
//   * `dispatchers` (role=dyspozytor, kind=dyspozytor) — since stage T3
//     (2026-11-13; before it: `User.teamId`, now DEPRECATED and unread). A
//     dispatcher may be in SEVERAL teams and sees the vehicles of all of them;
//     adding him to a team never removes him from another;
//   * `planners` (role=planista, kind=planista). A planista is in exactly ONE
//     team: adding him to another team MOVES him.
// Both rosters are edited the same way (`dispatcherIds` / `plannerIds`: a full
// replacement of THIS team's roster when the key is present, untouched when it
// is absent; updating one roster never touches the other). CRUD stays
// admin-only (`teams.manage`).
//
// What a team does NOT do: a planista's team changes nothing about what he
// sees (his scope stays "his own vehicles", `Vehicle.plannerId`); a vehicle is
// still assigned to a team through `Vehicle.dispatchTeamId` and only its
// dispatchers see it through the team (`VehicleDispatchTeamSchema` below is
// unchanged).
//
// Stage T2 (2026-11-13): the vehicle's team FOLLOWS its planista's team —
// `domain/vehicle-team.ts`. A planista JOINING an active team (added, moved in,
// or the team reactivated) takes his live vehicles into it, in the same
// transaction as the roster write; `POST /teams/planner-impact` previews that
// move for the confirmation dialog (docs/14 §7.9.20 B).
//
// The team carries ONE identifier, `name` («Nazwa zespołu», 2026-10-29):
// required, trimmed, globally unique, free-form. myfloat numbers its teams
// (`1.23`), but no format is enforced.
//
// `Team` uses an `active` flag (NOT a `deletedAt` soft-delete), per
// docs/04-data-model.md. Hard-delete is guarded at the API layer: a team
// referenced by dispatchers, planiści or vehicles cannot be removed (409) —
// deactivate via the `active=false` toggle instead.

import { z } from 'zod';

import { BooleanQueryParamSchema, IsoDateTimeSchema, UuidSchema } from './common';

// ─── Field primitives ────────────────────────────────────

/**
 * Team name, e.g. `1.23` or `Zespół Wschód` — the single identifier of a
 * team. Required, trimmed, globally unique (DB-level UNIQUE → P2002 → 409).
 * No format is enforced.
 */
export const TeamNameSchema = z
  .string()
  .trim()
  .min(1, 'Nazwa zespołu jest wymagana')
  .max(64);

/** Most dispatchers a single `dispatcherIds` body may carry. */
export const TEAM_DISPATCHERS_MAX = 20;
/** Most planiści a single `plannerIds` body may carry. */
export const TEAM_PLANNERS_MAX = 50;

// ─── Create ──────────────────────────────────────────────

export const CreateTeamSchema = z
  .object({
    name: TeamNameSchema,
    active: z.boolean().optional(),
    /**
     * Optional initial dispatcher set. Each id must reference an existing
     * active `User` with role `dyspozytor` (enforced service-side, 422
     * otherwise). A dispatcher already in other teams STAYS in them (T3,
     * 2026-11-13 — a dispatcher may be in several teams); no move, no 422.
     */
    dispatcherIds: z.array(UuidSchema).max(TEAM_DISPATCHERS_MAX).optional(),
    /**
     * Optional initial planiści set (2026-11-12). Each id must reference an
     * existing active `User` with role `planista` (422 otherwise). A planista
     * already in another team is MOVED here (his old membership row is
     * removed in the same transaction) — audited, no 422.
     */
    plannerIds: z.array(UuidSchema).max(TEAM_PLANNERS_MAX).optional(),
  })
  .strict();
export type CreateTeamDto = z.infer<typeof CreateTeamSchema>;

// ─── Update ──────────────────────────────────────────────

export const UpdateTeamSchema = z
  .object({
    name: TeamNameSchema.optional(),
    active: z.boolean().optional(),
    /**
     * Full replacement of THIS team's dispatcher roster when present:
     * dispatchers not in this list leave this team, dispatchers in it join.
     * Their memberships of OTHER teams are never touched (T3, 2026-11-13).
     * Omit to leave the roster untouched; `[]` empties it. Each JOINING id must
     * be an active `dyspozytor`.
     */
    dispatcherIds: z.array(UuidSchema).max(TEAM_DISPATCHERS_MAX).optional(),
    /**
     * Full replacement of the team's planiści roster when present (2026-11-12):
     * planiści not in this list leave the team, planiści in it join — one who
     * is in another team is moved. Omit to leave the roster untouched; `[]`
     * empties it. Each id must be an active `planista`.
     */
    plannerIds: z.array(UuidSchema).max(TEAM_PLANNERS_MAX).optional(),
  })
  .strict();
export type UpdateTeamDto = z.infer<typeof UpdateTeamSchema>;

// ─── Filters ─────────────────────────────────────────────

export const TeamFiltersSchema = z
  .object({
    active: BooleanQueryParamSchema.optional(),
    q: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type TeamFilters = z.infer<typeof TeamFiltersSchema>;

// ─── Planner impact preview (T2, 2026-11-13) ─────────────

/**
 * `POST /teams/planner-impact` — read-only preview of the vehicles a save of
 * the planiści roster will move (docs/14 §7.9.20 B). The body mirrors the save
 * it precedes:
 *   - `teamId` — the edited team; absent = a team about to be CREATED;
 *   - `plannerIds` — the roster you are about to send; absent = the roster is
 *     untouched (the team's current planiści; nobody for a new team);
 *   - `active` — the team's `active` after the save; absent = unchanged (`true`
 *     for a new team). The reactivation preview is `{ teamId, active: true }`.
 * A JSON body, so `active` is a real boolean — no query-string coercion.
 */
export const TeamPlannerImpactRequestSchema = z
  .object({
    teamId: UuidSchema.optional(),
    plannerIds: z.array(UuidSchema).max(TEAM_PLANNERS_MAX).optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type TeamPlannerImpactRequestDto = z.infer<typeof TeamPlannerImpactRequestSchema>;
// The response (`TeamPlannerImpactSchema`) is at the end of the file — it
// reuses the member / ref shapes declared below.

// ─── Member shapes ───────────────────────────────────────

/**
 * A dispatcher in a team — compact `{ id, name, login }`. `User` carries a
 * single `name` field (NOT first/last). The shape embedded on vehicle payloads
 * (`VehicleDispatchTeamSchema`); the team DTOs use {@link TeamMemberSchema},
 * which adds `active`.
 */
export const TeamDispatcherSchema = z.object({
  id: UuidSchema,
  name: z.string().nullable(),
  login: z.string(),
});
export type TeamDispatcherDto = z.infer<typeof TeamDispatcherSchema>;

/**
 * A member of either roster in the team DTOs — `{ id, name, login, active }`.
 * `active` is `false` for a deactivated OR soft-deleted user (neither removes
 * the membership), so the web can mark the member instead of hiding him.
 */
export const TeamMemberSchema = TeamDispatcherSchema.extend({
  active: z.boolean(),
});
export type TeamMemberDto = z.infer<typeof TeamMemberSchema>;

/** Former name of {@link TeamMemberSchema}, kept for existing imports. */
export const TeamDispatcherWithActiveSchema = TeamMemberSchema;
export type TeamDispatcherWithActiveDto = TeamMemberDto;

/** A bare team reference `{ id, name }`. */
export const TeamRefSchema = z.object({
  id: UuidSchema,
  name: z.string(),
});
export type TeamRefDto = z.infer<typeof TeamRefSchema>;

/** A team reference with its `active` flag — `{ id, name, active }`. */
export const TeamRefWithActiveSchema = TeamRefSchema.extend({
  active: z.boolean(),
});
export type TeamRefWithActiveDto = z.infer<typeof TeamRefWithActiveSchema>;

/**
 * A planista's team `{ id, name, active }` (`/lookups/planisci`,
 * `VehicleDto.planner.team`). `active` was added in T2 (2026-11-13): a
 * planista in an INACTIVE team counts as «bez zespołu» for his vehicles
 * (`effectivePlannerTeam`), so the vehicle form falls back to the manual team
 * choice.
 */
export const PlannerTeamSchema = TeamRefWithActiveSchema;
export type PlannerTeamDto = z.infer<typeof PlannerTeamSchema>;

// ─── Response DTO (admin CRUD) ───────────────────────────

/**
 * Full Team DTO returned by the admin CRUD endpoints. Carries both rosters
 * (`dispatchers`, `planners`: `[{ id, name, login, active }]`, by login) so the
 * admin grid renders the team composition without an N+1.
 */
export const TeamDtoSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  active: z.boolean(),
  dispatchers: z.array(TeamMemberSchema),
  /** The planiści roster (2026-11-12). */
  planners: z.array(TeamMemberSchema),
  /** Count of vehicles currently assigned to this team (read-time aggregate). */
  vehicleCount: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type TeamDto = z.infer<typeof TeamDtoSchema>;

export const TeamListSchema = z.array(TeamDtoSchema);
export type TeamListDto = z.infer<typeof TeamListSchema>;

// ─── Lookup DTO (/lookups/teams) ─────────────────────────

/**
 * Compact team for the `/lookups/teams` dropdown — `{ id, name, active,
 * dispatchers, planners }`, both rosters `[{ id, name, login, active }]`. The
 * web vehicle-form renders a member preview from this without a second
 * round-trip.
 */
export const LookupTeamSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  active: z.boolean(),
  dispatchers: z.array(TeamMemberSchema),
  /** The planiści roster (2026-11-12). */
  planners: z.array(TeamMemberSchema),
});
export type LookupTeamDto = z.infer<typeof LookupTeamSchema>;

export const LookupTeamListSchema = z.array(LookupTeamSchema);
export type LookupTeamListDto = z.infer<typeof LookupTeamListSchema>;

// ─── Embedded team reference (on Vehicle DTOs) ───────────

/**
 * The dispatch team as embedded on a Vehicle DTO / slim list-item — `{ id,
 * name, active, dispatchers: [{ id, name, login }] }`. NON-SENSITIVE (no
 * rates) so it is safe to additively widen the slim `VehicleListItem` (the
 * dyspozytor panel + FleetVehicleDetailModal) as well as the full `VehicleDto`.
 * `null` when the vehicle is not assigned to any team. Shape unchanged by the
 * 2026-11-12 revision and by T2 (no planiści here — the vehicle card shows
 * only the dispatchers, docs/14 §7.9.20 F); since T2 the team itself is the
 * vehicle planista's team (`domain/vehicle-team.ts`).
 */
export const VehicleDispatchTeamSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  active: z.boolean(),
  dispatchers: z.array(TeamDispatcherSchema),
});
export type VehicleDispatchTeamDto = z.infer<typeof VehicleDispatchTeamSchema>;

// ─── Planner impact preview — response (T2, 2026-11-13) ──

/**
 * One row of `POST /teams/planner-impact`: one planista × one SOURCE team. A
 * planista whose vehicles sit in several teams (manual choices made while he
 * had no team) gets one row per source team; `fromTeam: null` = vehicles
 * without a team. Only vehicles that really change team are counted
 * (`vehicleCount ≥ 1`): live ones (`deletedAt IS NULL`, switched-off ones
 * included) not already in the target team.
 */
export const TeamPlannerImpactItemSchema = z.object({
  planner: TeamDispatcherSchema,
  fromTeam: TeamRefSchema.nullable(),
  vehicleCount: z.number().int().positive(),
});
export type TeamPlannerImpactItemDto = z.infer<typeof TeamPlannerImpactItemSchema>;

/**
 * The preview — `[]` when nothing moves (the team ends up inactive, nobody
 * joins, or the joiners' vehicles are already in it): the web then saves
 * without the confirmation dialog. Sorted by planista (name, then login), then
 * by source team name (`null` last).
 */
export const TeamPlannerImpactSchema = z.array(TeamPlannerImpactItemSchema);
export type TeamPlannerImpactDto = z.infer<typeof TeamPlannerImpactSchema>;
