// Phase 3 / Phase 5 — Fleet aggregates DTO contracts.
//
// Source of truth for `/api/v1/fleet/my` (Phase 3) and `/api/v1/fleet/opiekun`
// (Phase 5) per docs/13-api-design.md§Fleet.
//
// `/fleet/my` returns the carrier's own active vehicles, drivers, trailers in
// one shot so the new-claim form / new-delegation form can populate dropdowns
// without three separate round-trips (collapses three legacy `getMyFleet*`
// calls into one).
//
// `/fleet/opiekun` returns per-carrier fleet aggregates for the opiekun
// dashboard — carrier identity + the delegation-driven vehicle lifecycle
// buckets (aktywne / stojace / nieaktywne / doUsuniecia / wylaczone +
// potencjalne). Admin callers see every carrier, opiekun callers see only
// carriers where `Carrier.opiekunId === user.sub`. The legacy 7-day
// `lastDroveAt` classification was replaced by the calendar-day, delegation-
// anchored model (`computeVehicleLifecycleStatus` in `@magguarantee/shared`).
//
// Slim list shapes are reused by other endpoints when only a "picker" view
// is needed; the full per-domain DTOs live in `vehicles.ts` / `drivers.ts`
// / `trailers.ts` and are returned by the dedicated CRUD endpoints.

import { z } from 'zod';

import { AdrClassSchema, IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';
import { DriverLanguageSchema, DriverNationalitySchema } from './drivers';
import { GpsDeviceRefSchema } from './gps-devices';
import { VehicleDispatchTeamSchema } from './teams';
import {
  EuroNormSchema,
  VehicleLifecycleStatusSchema,
  WasteCountrySchema,
} from './vehicles';

// ─── Slim list-item shapes ───────────────────────────────

/**
 * Picker-friendly vehicle row: just enough to render `<select>` options,
 * group by carrier and decide whether the row is eligible for selection
 * (`active`).
 *
 * Phase 6.4 — enriched (ADDITIVE) with a curated, NON-SENSITIVE field set so
 * the planista/dyspozytor read-only fleet detail modals render from the list
 * payload they already hold (docs/14-design-system.md §6.4.2). The added
 * fields ALSO widen the carrier `/fleet/my` payload — acceptable: every added
 * field is non-sensitive and the carrier owns its own fleet.
 *
 * HARD EXCLUSION (§6.4.2): NEVER add `rateDe`/`rateUe`/`rateExport`/
 * `rateImport` (nor `ratesPlusTolls`) — the slim row carries no pricing for
 * anyone (the dyspozytor must not see it; the planista reads the rates on the
 * vehicle card since 2026-06-26). `pendingFields` may name the rate keys
 * (docs/36 decision 15) — the api strips them for a viewer without
 * `vehicles.rates.read` (`withoutRatePendingKeys`). `gpsDevice` is the
 * mounted GPS tracker (registry «Urządzenia GPS», docs/31 stage 10) — its
 * number is `gpsDevice.number`; the derived copy of the old, misnamed vehicle
 * column (docs/19 #2) was dropped in stage 12. `lastDroveAt` is display-only
 * here (#11).
 */
export const VehicleListItemSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  active: z.boolean(),
  type: z.enum(['MEGA', 'STD', 'COIL']).nullable(),
  sideNumber: z.string().nullable(),
  // ── Phase 6.4 additive fields (§6.4.2) ──
  euro: EuroNormSchema,
  certificateL: z.boolean(),
  /** The GPS device mounted in the vehicle (docs/31 stage 10); `null` = none. */
  gpsDevice: GpsDeviceRefSchema.nullable(),
  fuelCard: z.boolean(),
  agreement: z.boolean().nullable(),
  adr: z.boolean(),
  /** ADR top-level classes ("1".."9"). Empty unless adr=true. */
  adrClasses: z.array(AdrClassSchema),
  wasteAllowed: z.boolean(),
  wasteCountries: z.array(WasteCountrySchema),
  // `cabotageDe` / `cabotageFr` removed 2026-10-29 — kabotaż DE is a carrier
  // flag now (`CarrierDto.cabotageDe`), FR was dropped (docs/30 §3 row 6).
  gb: z.boolean().nullable(),
  it: z.boolean().nullable(),
  fr: z.boolean().nullable(),
  /** DERIVED — fuel card present but blocked (no live agreement scan). */
  fuelCardBlocked: z.boolean(),
  /** DERIVED — agreement=true but porozumienie scan missing (SOFT). */
  agreementScanMissing: z.boolean(),
  /**
   * DERIVED (2026-11-13, stage A) — «czeka na przypisanie»: no planista OR no
   * team (an inactive team does not count). Same value as
   * `VehicleDto.awaitingAssignment`; such a vehicle cannot get a wyjazd (422
   * `VEHICLE_AWAITING_ASSIGNMENT`). On `/fleet/my` the carrier gets
   * `dispatchTeam: null` for such a vehicle — which of the two is missing is
   * not disclosed to him.
   */
  awaitingAssignment: z.boolean(),
  /** Display-only (quirk #11). ISO datetime; null when never reported. */
  lastDroveAt: IsoDateTimeSchema.nullable(),
  /**
   * DERIVED — the delegation-driven lifecycle status (per-row fleet badge).
   * Computed server-side from `active` + active-delegation existence + the idle
   * anchor `max(actualReturnAt over zjechał)` (none yet → `bez_wyjazdu`, no
   * clock — 2026-11-12). Same value/semantics
   * as the full `VehicleDto.lifecycleStatus`.
   */
  lifecycleStatus: VehicleLifecycleStatusSchema,
  /**
   * DERIVED — calendar days (Europe/Warsaw) since the idle anchor. `null` when
   * no idle clock runs (status `wylaczona` or `aktywna`).
   */
  daysSinceReturn: z.number().int().nullable(),
  notes: z.string().nullable(),
  /**
   * Phase 11 — the dispatch Team with its dispatcher roster (additive,
   * non-sensitive — no rates). Feeds the dyspozytor panel +
   * FleetVehicleDetailModal team display. `null` when the vehicle is not
   * assigned to a team. Same shape as the full `VehicleDto.dispatchTeam`.
   */
  dispatchTeam: VehicleDispatchTeamSchema.nullable(),
  /**
   * Same as `VehicleDto.pendingFields` («Do uzupełnienia», docs/36) — the rate
   * keys only for a viewer with `vehicles.rates.read` (decision 15).
   */
  pendingFields: z.array(z.string()).default([]),
  /**
   * Same as `VehicleDto.departureBlocked` (docs/37 decision 7) — the vehicle
   * holds a «Do uzupełnienia» mark, so no NEW wyjazd can take it (422
   * `DELEGATION_RECORD_UNAVAILABLE`). Derived from the FULL marks, so the
   * carrier gets it while his `pendingFields` is `[]`.
   */
  departureBlocked: z.boolean(),
});
export type VehicleListItem = z.infer<typeof VehicleListItemSchema>;

export const DriverListItemSchema = z.object({
  id: UuidSchema,
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string(),
  active: z.boolean(),
  /** ISO date — used to flag drivers whose license is about to expire. */
  licenseExpiry: IsoDateSchema.nullable(),
  // ── Phase 6.4 additive fields (§6.4.2) — NO `bankAccount` ──
  phone2: z.string().nullable(),
  email: z.string().nullable(),
  idDocumentNumber: z.string(),
  nationality: DriverNationalitySchema,
  languages: z.array(DriverLanguageSchema),
  adr: z.boolean(),
  adrClasses: z.array(AdrClassSchema),
  notes: z.string().nullable(),
  /** Same as `DriverDto.pendingFields` («Do uzupełnienia», docs/36). */
  pendingFields: z.array(z.string()).default([]),
  /** Same as `DriverDto.departureBlocked` (docs/37 decision 7). */
  departureBlocked: z.boolean(),
});
export type DriverListItem = z.infer<typeof DriverListItemSchema>;

export const TrailerListItemSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  active: z.boolean(),
  trailerTypeId: UuidSchema,
  trailerTypeName: z.string(),
  // ── Phase 6.4 additive fields (§6.4.2) ──
  belts: z.boolean().nullable(),
  beltsCount: z.number().int().nullable(),
  mats: z.boolean().nullable(),
  matsCount: z.number().int().nullable(),
  beams: z.boolean().nullable(),
  beamsCount: z.number().int().nullable(),
  innerLength: z.number().nullable(),
  innerWidth: z.number().nullable(),
  innerHeight: z.number().nullable(),
  capacity: z.number().nullable(),
  /** Boczny prześwit ładunkowy, METRES; no max (older rows may exceed 5 m). */
  sideClearance: z.number(),
  liftingRoof: z.boolean(),
  slidingRoof: z.boolean(),
  edscha: z.boolean().nullable(),
  palletBox: z.boolean(),
  certXl: z.boolean().nullable(),
  /** Same as `TrailerDto.certXlValid` (2026-11-23): «Jest, ważny» / «Jest, nieważny»; `null` under «Brak». */
  certXlValid: z.boolean().nullable(),
  multilock: z.boolean().nullable(),
  notes: z.string().nullable(),
  /** Same as `TrailerDto.pendingFields` («Do uzupełnienia», docs/36). */
  pendingFields: z.array(z.string()).default([]),
  /** Same as `TrailerDto.departureBlocked` (docs/37 decision 7). */
  departureBlocked: z.boolean(),
});
export type TrailerListItem = z.infer<typeof TrailerListItemSchema>;

// ─── GET /fleet/my ───────────────────────────────────────

/**
 * Query params for `GET /fleet/my`.
 *
 * - `includeInactive`: when `true`, the response includes `active=false`
 *   rows. Default `false` (active-only) — matches the new-delegation use
 *   case where you can only register trips on operational vehicles. The
 *   new-claim form opts in (`includeInactive=true`) because a wniosek may
 *   legitimately reference a vehicle that was active during the period
 *   and got deactivated afterwards but before the carrier submitted.
 */
export const MyFleetQuerySchema = z
  .object({
    includeInactive: z
      .union([z.boolean(), z.literal('true'), z.literal('false')])
      .transform((v) => v === true || v === 'true')
      .optional()
      .default(false),
  })
  .strict();
export type MyFleetQuery = z.infer<typeof MyFleetQuerySchema>;

/**
 * Response for `GET /fleet/my` (carrier role) — three lists in one
 * payload. The service filters to `carrierId = currentUser.carrierId`
 * and `active = true` by default; pass `?includeInactive=true` to also
 * receive deactivated rows (used by the new-claim form so historical
 * vehicles remain selectable for past-period claims).
 */
export const MyFleetResponseSchema = z.object({
  vehicles: z.array(VehicleListItemSchema),
  drivers: z.array(DriverListItemSchema),
  trailers: z.array(TrailerListItemSchema),
});
export type MyFleetResponse = z.infer<typeof MyFleetResponseSchema>;

// ─── GET /fleet/opiekun ──────────────────────────────────

/**
 * Query params for `GET /fleet/opiekun`. Currently empty — the response is
 * always the full opiekun-scoped (or admin-wide) carrier list. Kept as a
 * dedicated schema so future filters (e.g. `?carrierId=...` to drill down)
 * can land without churning the controller wiring.
 */
export const OpiekunFleetQuerySchema = z.object({}).strict();
export type OpiekunFleetQuery = z.infer<typeof OpiekunFleetQuerySchema>;

/**
 * Per-carrier vehicle classification — the delegation-driven lifecycle model
 * (Vehicle-status rework, Step A). Each LIVE vehicle is classified at read time
 * via `computeVehicleLifecycleStatus` (`@magguarantee/shared`) and counted into
 * exactly one of the six status buckets:
 *
 *  - `aktywne`     — active AND a non-terminal delegation (zgloszony/gotowy/
 *                    w_trasie) exists (the truck is working now).
 *  - `bezWyjazdu`  — active, no active delegation and no zjechał yet (first
 *                    wyjazd not completed; no idle clock — 2026-11-12).
 *  - `stojace`     — active, no active delegation, idle 0–14 CALENDAR days
 *                    (Europe/Warsaw) since the anchor
 *                    `max(actualReturnAt over zjechał)`.
 *  - `nieaktywne`  — …idle 15–28 calendar days.
 *  - `doUsuniecia` — …idle ≥29 calendar days (overdue for removal review).
 *  - `wylaczone`   — `Vehicle.active=false` (manually deactivated; orthogonal
 *                    to the idle clock).
 *  - `potencjalne` — `max(0, Carrier.numberOfVehicle ?? 0 − total)`. KREPTD
 *                    headroom; "potential" trucks the carrier could add
 *                    under their license (NOT a lifecycle bucket).
 *  - `total`       — `aktywne + bezWyjazdu + stojace + nieaktywne + doUsuniecia
 *                    + wylaczone` (every registered, non-soft-deleted vehicle
 *                    row).
 *
 * REPLACES the legacy 7-day `lastDroveAt` classification (jezdzace/stojace7d)
 * entirely — `vehicle_daily_km` no longer drives this aggregate.
 */
export const OpiekunCarrierVehicleStatsSchema = z.object({
  aktywne: z.number().int().nonnegative(),
  bezWyjazdu: z.number().int().nonnegative(),
  stojace: z.number().int().nonnegative(),
  nieaktywne: z.number().int().nonnegative(),
  doUsuniecia: z.number().int().nonnegative(),
  wylaczone: z.number().int().nonnegative(),
  potencjalne: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type OpiekunCarrierVehicleStats = z.infer<
  typeof OpiekunCarrierVehicleStatsSchema
>;

/**
 * Machine-readable "attention" reasons surfaced to the opiekun on the fleet
 * dashboard. Derived from the shared carrier-readiness computation
 * (`CarrierReadinessService` in the api):
 *
 *  - `incompleteFleet` — the carrier is missing at least one of an active
 *    vehicle / trailer / driver. The carrier cannot register a delegation
 *    until the fleet is complete.
 *  - `pendingData` — the carrier's OWN «braki danych» (docs/36 decisions 1,
 *    12; narrowed by docs/37 decision 7, 2026-11-20): its own `pendingFields`
 *    are non-empty, OR a mandatory company document is missing
 *    (`CarrierDto.missingDocuments` non-empty — approved files only, an upload
 *    awaiting approval keeps it). The carrier cannot register a delegation
 *    (`CARRIER_NOT_READY`) until it is fixed — no grace period.
 *  - `pendingFleet` — NON-BLOCKING (docs/37 decisions 7, 14): at least one of
 *    its ACTIVE, non-soft-deleted vehicles / trailers / drivers has a
 *    non-empty `pendingFields` (`CarrierDto.pendingFleet`). Only THAT record
 *    cannot be taken into a new wyjazd (`DELEGATION_RECORD_UNAVAILABLE`); the
 *    carrier stays ready. The opiekun still has something to fill in, so the
 *    carrier counts in the «Opieka» sidebar counter (the card shows a calm
 *    chip, not a warning).
 * A wniosek / reklamacja is judged per TRIP (docs/36 decision 10,
 * `CARRIER_DATA_INCOMPLETE`): the carrier's own marks and documents plus that
 * trip's vehicle / trailer / driver. Staff only: the carrier never sees the
 * reasons (decision 11).
 *
 * The `adrDocMissing` reason was REMOVED (2026-07): the carrier-level ADR
 * document is no longer a concept, so readiness no longer depends on ADR at
 * all. `ready` = the fleet is complete AND no `pendingData`; `pendingFleet`
 * never makes it false. Any combination of the three reasons may be present.
 *
 * Unlike the carrier-facing eligibility flag (`canCreateDelegation`), the
 * opiekun DOES see the breakdown so they can chase the missing items. An
 * empty array means nothing requires attention (the carrier is ready).
 */
export const CarrierAttentionReasonSchema = z.enum([
  'incompleteFleet',
  'pendingData',
  'pendingFleet',
]);
export type CarrierAttentionReason = z.infer<
  typeof CarrierAttentionReasonSchema
>;

/**
 * Per-carrier row in the opiekun fleet aggregate. Identity (id/login/nazwa/
 * firma/nip/aktywny/liczbaWypisow) + the four-bucket vehicle classification +
 * the readiness `attentionReasons` flags.
 *
 * `liczbaWypisow` here is the carrier's KREPTD entry count — the column is
 * named `Carrier.numberOfVehicle` in the Prisma schema (per
 * docs/12-database-schema.md). The wire field keeps the Polish term used in
 * the legacy spreadsheet + UI labels for continuity with the carrier-form
 * field.
 *
 * `attentionReasons` is an additive (non-breaking) field — empty array means
 * the carrier is ready and nothing requires the opiekun's attention.
 */
export const OpiekunCarrierStatsSchema = z.object({
  carrierId: UuidSchema,
  login: z.string(),
  nazwa: z.string().nullable(),
  firma: z.string().nullable(),
  nip: z.string(),
  aktywny: z.boolean(),
  liczbaWypisow: z.number().int().nonnegative().nullable(),
  vehicles: OpiekunCarrierVehicleStatsSchema,
  attentionReasons: z.array(CarrierAttentionReasonSchema),
});
export type OpiekunCarrierStats = z.infer<typeof OpiekunCarrierStatsSchema>;

/**
 * Totals across all returned carriers — pre-aggregated by the API so the
 * dashboard doesn't need to re-sum client-side. `liczbaPrzewoznikow` mirrors
 * `Code.gs:2875` (`stats.liczbaPrzewoznikow`).
 */
export const OpiekunFleetTotalsSchema = z.object({
  liczbaPrzewoznikow: z.number().int().nonnegative(),
  vehicles: OpiekunCarrierVehicleStatsSchema,
});
export type OpiekunFleetTotals = z.infer<typeof OpiekunFleetTotalsSchema>;

/**
 * Response for `GET /fleet/opiekun`. Admin callers receive every (non-soft-
 * deleted) carrier; opiekun callers receive only carriers where
 * `Carrier.opiekunId === user.sub` (filtered server-side — the guard does
 * not gate this endpoint since it's a list-of-many, not a single-resource
 * lookup).
 */
export const OpiekunFleetResponseSchema = z.object({
  carriers: z.array(OpiekunCarrierStatsSchema),
  totals: OpiekunFleetTotalsSchema,
});
export type OpiekunFleetResponse = z.infer<typeof OpiekunFleetResponseSchema>;

// ─── GET /fleet/planista ─────────────────────────────────

/**
 * Response for `GET /fleet/planista` (planista role) — read-only fleet view.
 * Mirrors `Code.gs:3650-3657` (`getPlanistaFleet` return): the planista sees
 * the vehicles they plan (`Vehicle.plannerId === user.sub`) plus the drivers
 * and trailers belonging to the carriers who own those vehicles. Three lists
 * in one payload — same shape as `MyFleetResponseSchema` so the panel reuses
 * the carrier picker rendering.
 *
 * The legacy `carriers` field (a login-list, "ile przewoźników obsługuje")
 * is intentionally OMITTED: it's a UI-only informational count the panel can
 * derive client-side (vehicles grouped by carrier) and exposing raw logins
 * adds no value over the per-vehicle data already returned. Reinstate as
 * `z.array(z.string())` only if a concrete UI need surfaces.
 *
 * Phase 6.4 — the planista panel now also surfaces a KPI strip + an
 * idle-vehicle highlight list, IDENTICAL to the dyspozytor panel. Rather than
 * duplicating the stat/stojacy shapes, `PlanistaFleetResponseSchema` REUSES
 * `DyspozytorFleetStatsSchema` + `DyspozytorStojacyItemSchema`. Those are
 * declared below in the dyspozytor section, so the planista response schema is
 * itself declared AFTER them (see "GET /fleet/planista — response" near the
 * bottom of this file) to keep the const-before-use order.
 */

// ─── GET /fleet/dyspozytor ───────────────────────────────

/**
 * Dyspozytor/planista KPI strip counters — the delegation-driven lifecycle
 * model (Vehicle-status rework, Step A). Each LIVE vehicle in scope is
 * classified via `computeVehicleLifecycleStatus` (`@magguarantee/shared`) and
 * counted into exactly one status bucket. REPLACES the legacy 7-day
 * `lastDroveAt` split (`autaJezdzace`/`autaStojace7dni`) — `vehicle_daily_km` no
 * longer drives these counters.
 *
 *  - `liczbaAut`       — total vehicles assigned to this dyspozytor's TEAMS
 *                        (`Vehicle.dispatchTeamId ∈ user.teamIds`; Phase 11,
 *                        several teams since T3) / this planista's
 *                        `plannerId`. A dyspozytor with NO team sees an empty
 *                        fleet.
 *  - `aktywne`         — active AND a non-terminal delegation (zgloszony/gotowy/
 *                        w_trasie) exists.
 *  - `bezWyjazdu`      — active, no active delegation, no zjechał yet (no idle
 *                        clock — 2026-11-12).
 *  - `stojace`         — active, no active delegation, idle 0–14 calendar days.
 *  - `nieaktywne`      — …idle 15–28 calendar days.
 *  - `doUsuniecia`     — …idle ≥29 calendar days.
 *  - `wylaczone`       — `Vehicle.active=false` (manually deactivated).
 *  - `liczbaKierowcow` — drivers of the in-scope carriers.
 *  - `liczbaNaczep`    — trailers of the in-scope carriers.
 *
 * Invariant: `aktywne + bezWyjazdu + stojace + nieaktywne + doUsuniecia +
 * wylaczone === liczbaAut`.
 */
export const DyspozytorFleetStatsSchema = z.object({
  liczbaAut: z.number().int().nonnegative(),
  aktywne: z.number().int().nonnegative(),
  bezWyjazdu: z.number().int().nonnegative(),
  stojace: z.number().int().nonnegative(),
  nieaktywne: z.number().int().nonnegative(),
  doUsuniecia: z.number().int().nonnegative(),
  wylaczone: z.number().int().nonnegative(),
  liczbaKierowcow: z.number().int().nonnegative(),
  liczbaNaczep: z.number().int().nonnegative(),
});
export type DyspozytorFleetStats = z.infer<typeof DyspozytorFleetStatsSchema>;

/**
 * One "needs attention" highlight row in the dyspozytor/planista panel — the
 * vehicles the operator should chase under the delegation-driven model: those
 * in `nieaktywna` OR `do_usuniecia` (idle ≥15 calendar days). REPURPOSED from
 * the legacy "stojące > 7 dni" list.
 *
 *  - `plateNumber` — vehicle registration.
 *  - `sideNumber` — `Vehicle.sideNumber` (2026-11-05, docs/32), `null` when
 *    unset; the row label is `formatVehicleLabel` (side number first).
 *  - `carrierLogin` — owning carrier's login.
 *  - `status` — `nieaktywna` | `do_usuniecia` (the reason it surfaced).
 *  - `daysSinceReturn` — CALENDAR days since the idle anchor
 *    (`max(actualReturnAt over zjechał)`); the value the panel
 *    sorts/annotates by (replaces the legacy `daysIdle`).
 *  - `plannerName` — the vehicle's planner display name, or `null`.
 */
export const DyspozytorStojacyItemSchema = z.object({
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  carrierLogin: z.string(),
  status: VehicleLifecycleStatusSchema,
  daysSinceReturn: z.number().int().nonnegative(),
  plannerName: z.string().nullable(),
});
export type DyspozytorStojacyItem = z.infer<typeof DyspozytorStojacyItemSchema>;

/**
 * Response for `GET /fleet/dyspozytor` (dyspozytor role) — read-only fleet
 * view + KPI stats + idle-vehicle highlight list. Mirrors `Code.gs:3749-3766`
 * (`getDyspozytorFleet` return). The vehicles/drivers/trailers lists reuse the
 * same slim item shapes as `/fleet/my` and `/fleet/planista`; `stats` and
 * `stojaceList` are the dyspozytor-specific extras.
 *
 * Scope is server-side: the API filters vehicles to the dyspozytor's TEAMS
 * (`Vehicle.dispatchTeamId ∈ user.teamIds`; Phase 11, T3) and derives
 * drivers/trailers from the owning carriers — there is no client filter param
 * (matching the delegations scope, which is also JWT-driven). A dyspozytor
 * with NO team gets an empty fleet (explicit empty set, never "all").
 */
export const DyspozytorFleetResponseSchema = z.object({
  vehicles: z.array(VehicleListItemSchema),
  drivers: z.array(DriverListItemSchema),
  trailers: z.array(TrailerListItemSchema),
  stats: DyspozytorFleetStatsSchema,
  stojaceList: z.array(DyspozytorStojacyItemSchema),
});
export type DyspozytorFleetResponse = z.infer<
  typeof DyspozytorFleetResponseSchema
>;

// ─── GET /fleet/planista — response ──────────────────────

/**
 * Response for `GET /fleet/planista` (planista role) — read-only fleet view +
 * KPI stats + idle-vehicle highlight list. Declared here (after the dyspozytor
 * schemas) so it can REUSE `DyspozytorFleetStatsSchema` +
 * `DyspozytorStojacyItemSchema` rather than duplicating them — the planista
 * panel computes the SAME 7-day classification over its plannerId-scoped fleet
 * (the stat/stojacy semantics are identical across planista + dyspozytor;
 * docs/14-design-system.md §6.4). The doc block above (`GET /fleet/planista`)
 * explains why this const lives down here instead of next to its peers.
 */
export const PlanistaFleetResponseSchema = z.object({
  vehicles: z.array(VehicleListItemSchema),
  drivers: z.array(DriverListItemSchema),
  trailers: z.array(TrailerListItemSchema),
  stats: DyspozytorFleetStatsSchema,
  stojaceList: z.array(DyspozytorStojacyItemSchema),
});
export type PlanistaFleetResponse = z.infer<typeof PlanistaFleetResponseSchema>;
