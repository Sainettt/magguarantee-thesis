// Kontrola opiekuna — the pure aggregator behind `GET /opiekun/kontrola`
// (docs/31 §4.1–§4.3, §3 п. 2–8, 13, 15, 16, 18, 22, 23, 25–26; docs/14 §20.3).
//
// The api loads the caller's scope (carriers, their vehicles with delegation
// state and documents, the week's km-board marks, the guarantee-day calendar of
// the week, the thresholds) with a fixed number of queries and calls
// `computeKontrola` once. Everything below is decided HERE, on those inputs:
//
//   «włączone» (the denominator, docs/31 §2) — `Vehicle.active`, not deleted,
//       its carrier in the caller's scope, not deleted and `aktywny`
//       (`Carrier.user.active`). Every metric, list and row is over this set
//       (docs/31 §3 п. 3, 23).
//   A1 Obsadzenie   — vehicles with a `w_trasie` delegation (strictly that
//       status, п. 2) / włączone; alarm when `count / total < pct / 100`.
//   A2 Auta z GPS   — `isGpsEffective` (a mounted registry device, п. 18;
//       docs/31 stage 10; since 2026-11-20 with or without an approved umowa
//       GPS — docs/37 decision 8) / włączone; alarm like A1.
//   A3 Na porozumieniu — `isAgreementEffective` (flag + approved porozumienie
//       scan, п. 4, 26) / włączone; no threshold.
//   A4 Postój > N dni — the lifecycle idle clock (`computeVehicleLifecycleStatus`,
//       calendar days in Europe/Warsaw from the last zjazd, п. 5–6; a vehicle
//       that never returned is `bez_wyjazdu` and has no clock — 2026-11-12):
//       `daysSinceReturn > postojDays`.
//   A5 Porozumienie, postój > N dni — A4 ∩ A3, each row with the live Guarantee
//       Watchdog state supplied by the caller (`watchdogOf`, п. 7, 25).
//   A6 Dni poniżej progu — the week's `drove` marks with `km < kmLowThreshold`
//       on a guarantee day (`isLowKmDay` over the caller's `guaranteeDaysOf`
//       map — the km board's classification, п. 8, 10), total and without an
//       explanation.
//
// Ratios are compared RAW and exactly (`count * 100 < pct * total`, i.e.
// `count / total < pct / 100` without floating error); the web floors the
// displayed percentage (docs/14 §20.6). `total = 0` → `ratio: null`, no alarm.
//
// Pure TypeScript: no Prisma, no Nest, no clock reads (`today` is an input).

import type { KontrolaThresholds } from '../constants/kontrola';
import { KONTROLA_FILTER_NONE } from '../constants/kontrola';
import type {
  KontrolaCarrierRef,
  KontrolaComparisonRow,
  KontrolaFilterOptions,
  KontrolaLowKmDayRow,
  KontrolaMetrics,
  KontrolaPersonRef,
  KontrolaPlanistaRow,
  KontrolaPorPostojRow,
  KontrolaPostojRow,
  KontrolaRatio,
  KontrolaResponse,
  KontrolaWatchdog,
  KontrolaWeek,
} from '../schemas/kontrola';
import type { DailyKmExplanationDto } from '../schemas/vehicles';
import {
  isAgreementEffective,
  type AgreementScanLike,
} from './agreement-effective';
import { dayNumberFromIso, isoFromDayNumber } from './civil-date';
import { isGpsEffective, type GpsDeviceLike } from './gps-effective';
import { isLowKmDay } from './guarantee-day';
import { isoWeekInfoOfKey, type IsoWeekRef } from './iso-week';
import { computeVehicleLifecycleStatus } from './vehicle-status';

// ─── Inputs ──────────────────────────────────────────────

/** One carrier of the caller's scope (opiekun: his; admin: all). */
export interface KontrolaCarrierInput {
  id: string;
  login: string;
  /** Display name (user name → firma → login). */
  name: string;
  /** `Carrier.user.active` — «aktywny». */
  active: boolean;
  /** Soft-deleted (`Carrier.deletedAt` set). */
  deleted: boolean;
  /** The carrier's opiekun; `null` = none (shown as «—» / `opiekun=none`). */
  opiekun: KontrolaPersonRef | null;
}

/**
 * One vehicle of the scope with its resolved state. `hasActiveDelegation` /
 * `inRoute` / `lastReturnAt` are the delegation reads (`zgloszony | gotowy |
 * w_trasie` exists / a `w_trasie` exists / the latest zjechał `actualReturnAt`,
 * a Warsaw wall-clock labelled UTC — docs/19 #16).
 */
export interface KontrolaVehicleInput extends KontrolaVehicleFlagsInput {
  id: string;
  carrierId: string;
  plateNumber: string;
  sideNumber: string | null;
  /** `Vehicle.active`. */
  active: boolean;
  /** Soft-deleted (`Vehicle.deletedAt` set). */
  deleted: boolean;
  /** The CURRENT planista (`Vehicle.plannerId`, docs/29); `null` = none. */
  planner: KontrolaPersonRef | null;
  hasActiveDelegation: boolean;
  lastReturnAt: Date | null;
}

/** One km-board mark (`vehicle_daily_km`) of the week. */
export interface KontrolaDayInput {
  vehicleId: string;
  /** `YYYY-MM-DD`. */
  date: string;
  state: 'drove' | 'idle';
  km: number | null;
  explanation: DailyKmExplanationDto | null;
}

/**
 * The view filters of the query (docs/14 §20.3): one carrier, one planista or
 * `none`, one opiekun or `none`. Authorisation (an opiekun's own carrier, the
 * admin-only `opiekun`) is the api's job — the aggregator only narrows.
 */
export interface KontrolaFilters {
  carrierId?: string;
  planista?: string;
  opiekun?: string;
}

export interface KontrolaInput<V extends KontrolaVehicleInput> {
  /** Today as a Warsaw calendar date, UTC midnight (`startOfBusinessTodayUtc()`). */
  today: Date;
  thresholds: KontrolaThresholds;
  week: KontrolaWeek;
  /** The caller's scope. Its vehicles outside these carriers are ignored. */
  carriers: readonly KontrolaCarrierInput[];
  vehicles: readonly V[];
  /** Marks of the week (other dates are ignored). Any state; A6 picks its own. */
  days: readonly KontrolaDayInput[];
  /** `date → guarantee day` for the week's dates (`guaranteeDaysOf`). A missing date is not one. */
  guaranteeDays: ReadonlyMap<string, boolean>;
  /**
   * The live Guarantee Watchdog state of a vehicle. Called ONLY for A5 rows
   * (vehicles «na porozumieniu» idle more than `postojDays`).
   */
  watchdogOf: (vehicle: V) => KontrolaWatchdog;
  filters: KontrolaFilters;
  /** Admin view: per-carrier `opiekun` and the opiekun filter options. */
  withOpiekun: boolean;
  /**
   * «Wolne urządzenia» (A2 footer) — live `wolny` devices of the WHOLE
   * registry (myfloat property, no carrier scope, not narrowed by the view
   * filters). `null` = not loaded.
   */
  freeGpsDevices?: number | null;
}

// ─── Per-vehicle flags (also the `GET /vehicles` drill-down filters) ─

/** What {@link kontrolaVehicleFlags} needs. */
export interface KontrolaVehicleFlagsInput {
  /** `Vehicle.agreement` — NULL counts as false. */
  agreement: boolean | null;
  /** The registry device mounted in the vehicle (`Vehicle.gpsDevice`); `null` = none. */
  gpsDevice: GpsDeviceLike | null;
  /**
   * Live attachments, any status — A3 reads the porozumienie scans
   * (`agreement`); other categories are ignored. A2 reads no file since
   * 2026-11-20 (docs/37 decision 8).
   */
  attachments: ReadonlyArray<AgreementScanLike>;
  /** A `w_trasie` delegation exists. */
  inRoute: boolean;
}

/** The A1 / A2 / A3 membership of one vehicle. */
export interface KontrolaVehicleFlags {
  /** A1 — a `w_trasie` delegation. */
  inRoute: boolean;
  /** A2 — «z GPS» (`isGpsEffective`: a mounted device, umowa or not). */
  gps: boolean;
  /** A3 — «na porozumieniu» (`isAgreementEffective`). */
  porozumienie: boolean;
}

/**
 * A1 / A2 / A3 of one vehicle. The ONE place both the Kontrola counters and the
 * `GET /vehicles?inRoute=&gps=&agreement=` drill-down read them, so a
 * comparison cell and its vehicle list cannot disagree (docs/31 §4.2).
 */
export function kontrolaVehicleFlags(v: KontrolaVehicleFlagsInput): KontrolaVehicleFlags {
  return {
    inRoute: v.inRoute,
    gps: isGpsEffective(v),
    porozumienie: isAgreementEffective(v),
  };
}

// ─── Week window ─────────────────────────────────────────

/** An ISO week with its seven dates (Monday → Sunday, `YYYY-MM-DD`). */
export interface KontrolaWeekWindow extends IsoWeekRef {
  key: string;
  start: string;
  end: string;
  dates: string[];
}

/** The window of a `YYYY-Www` key; `null` for a malformed / non-existent week. */
export function kontrolaWeekWindow(key: string): KontrolaWeekWindow | null {
  const info = isoWeekInfoOfKey(key);
  if (info === null) return null;
  const monday = dayNumberFromIso(info.start);
  if (monday === null) return null;
  const dates = Array.from({ length: 7 }, (_, i) => isoFromDayNumber(monday + i));
  return {
    isoYear: info.isoYear,
    isoWeek: info.isoWeek,
    key: info.key,
    start: info.start,
    end: info.end,
    dates,
  };
}

// ─── Aggregator ──────────────────────────────────────────

/** One «włączony» vehicle of the view with everything the sections need. */
interface VehicleFacts {
  carrierId: string;
  flags: KontrolaVehicleFlags;
  postoj: KontrolaPostojRow | null;
  porPostoj: KontrolaPorPostojRow | null;
}

/** The scope after the exclusions and the view after the filters. */
interface Slice<V> {
  carriers: KontrolaCarrierInput[];
  vehicles: V[];
}

/**
 * Builds the whole `GET /opiekun/kontrola` body (docs/31 §4; docs/14 §20.13)
 * from the loaded scope. See the file header for the definitions.
 */
export function computeKontrola<V extends KontrolaVehicleInput>(
  input: KontrolaInput<V>,
): KontrolaResponse {
  const scope = enabledScope(input.carriers, input.vehicles);
  const view = applyFilters(scope, input.filters);
  const carriersById = new Map(view.carriers.map((c) => [c.id, c]));

  const facts = view.vehicles.map((v) =>
    vehicleFacts(v, carriersById.get(v.carrierId)!, input),
  );
  const lowDays = lowKmDays(view.vehicles, carriersById, input);

  return {
    thresholds: { ...input.thresholds },
    week: { ...input.week },
    totals: metricsOf(facts, lowDays, input.thresholds),
    comparison: comparisonOf(view.carriers, facts, lowDays, input),
    lists: {
      ponizej: [...lowDays].sort(byKmThenDate),
      porPostoj: facts
        .map((f) => f.porPostoj)
        .filter(isPresent)
        .sort(byUrgency),
      postoj: facts
        .map((f) => f.postoj)
        .filter(isPresent)
        .sort(byPostojDesc),
    },
    rating: ratingOf(view.vehicles, lowDays),
    filterOptions: filterOptionsOf(scope, input.withOpiekun),
    freeGpsDevices: input.freeGpsDevices ?? null,
  };
}

/** Drops carriers that are not `aktywny` / deleted and every vehicle that is not «włączony». */
function enabledScope<V extends KontrolaVehicleInput>(
  carriers: readonly KontrolaCarrierInput[],
  vehicles: readonly V[],
): Slice<V> {
  const enabled = carriers.filter((c) => c.active && !c.deleted);
  const ids = new Set(enabled.map((c) => c.id));
  return {
    carriers: enabled,
    vehicles: vehicles.filter((v) => v.active && !v.deleted && ids.has(v.carrierId)),
  };
}

function matchesPerson(person: KontrolaPersonRef | null, filter: string): boolean {
  return filter === KONTROLA_FILTER_NONE ? person === null : person?.id === filter;
}

/** Narrows the scope to the view (`carrier`, `opiekun`, then `planista`). */
function applyFilters<V extends KontrolaVehicleInput>(
  scope: Slice<V>,
  filters: KontrolaFilters,
): Slice<V> {
  let carriers = scope.carriers;
  if (filters.carrierId !== undefined) {
    carriers = carriers.filter((c) => c.id === filters.carrierId);
  }
  if (filters.opiekun !== undefined) {
    const opiekun = filters.opiekun;
    carriers = carriers.filter((c) => matchesPerson(c.opiekun, opiekun));
  }
  const carrierIds = new Set(carriers.map((c) => c.id));
  let vehicles = scope.vehicles.filter((v) => carrierIds.has(v.carrierId));
  if (filters.planista !== undefined) {
    const planista = filters.planista;
    vehicles = vehicles.filter((v) => matchesPerson(v.planner, planista));
    // With a planista filter the comparison shows only the carriers that have
    // his vehicles — a row of zeros per other carrier would be noise.
    const withVehicles = new Set(vehicles.map((v) => v.carrierId));
    carriers = carriers.filter((c) => withVehicles.has(c.id));
  }
  return { carriers, vehicles };
}

function carrierRef(c: KontrolaCarrierInput): KontrolaCarrierRef {
  return { id: c.id, login: c.login, name: c.name };
}

function vehicleRowBase(v: KontrolaVehicleInput, carrier: KontrolaCarrierInput) {
  return {
    vehicleId: v.id,
    plateNumber: v.plateNumber,
    sideNumber: v.sideNumber,
    carrier: carrierRef(carrier),
    planner: v.planner === null ? null : { ...v.planner },
  };
}

/** A1–A5 of one vehicle (A6 is per day — {@link lowKmDays}). */
function vehicleFacts<V extends KontrolaVehicleInput>(
  v: V,
  carrier: KontrolaCarrierInput,
  input: KontrolaInput<V>,
): VehicleFacts {
  const flags = kontrolaVehicleFlags(v);
  const { status, daysSinceReturn, anchorAt, anchorSource } = computeVehicleLifecycleStatus({
    today: input.today,
    active: v.active,
    hasActiveDelegation: v.hasActiveDelegation,
    lastReturnAt: v.lastReturnAt,
  });
  // `daysSinceReturn` is null exactly when no idle clock runs (an active
  // outing, no wyjazd completed yet, or a deactivated vehicle) — never «postój».
  const postoj: KontrolaPostojRow | null =
    daysSinceReturn !== null &&
    anchorAt !== null &&
    anchorSource !== null &&
    daysSinceReturn > input.thresholds.postojDays
      ? {
          ...vehicleRowBase(v, carrier),
          daysSinceReturn,
          anchorAt: isoDate(anchorAt),
          anchorSource,
          lifecycleStatus: status,
          porozumienie: flags.porozumienie,
        }
      : null;
  const porPostoj: KontrolaPorPostojRow | null =
    postoj !== null && flags.porozumienie
      ? { ...postoj, watchdog: { ...input.watchdogOf(v) } }
      : null;
  return { carrierId: v.carrierId, flags, postoj, porPostoj };
}

/** A6 rows of the view: the week's marks the km board flags «poniżej progu». */
function lowKmDays<V extends KontrolaVehicleInput>(
  vehicles: readonly V[],
  carriersById: ReadonlyMap<string, KontrolaCarrierInput>,
  input: KontrolaInput<V>,
): KontrolaLowKmDayRow[] {
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const out: KontrolaLowKmDayRow[] = [];
  for (const day of input.days) {
    const v = byId.get(day.vehicleId);
    if (v === undefined) continue;
    if (day.date < input.week.start || day.date > input.week.end) continue;
    const low = isLowKmDay({
      state: day.state,
      km: day.km,
      guaranteeDay: input.guaranteeDays.get(day.date) ?? false,
      threshold: input.thresholds.kmLowThreshold,
    });
    // `isLowKmDay` only admits a finite `km`; the null check narrows the type.
    if (!low || day.km === null) continue;
    out.push({
      ...vehicleRowBase(v, carriersById.get(v.carrierId)!),
      date: day.date,
      km: day.km,
      explanation: day.explanation === null ? null : { ...day.explanation },
    });
  }
  return out;
}

/** `count` of `total`, raw ratio, alarm strictly below `minPct` (none without a threshold). */
export function kontrolaRatio(
  count: number,
  total: number,
  minPct: number | null,
): KontrolaRatio {
  if (total === 0) return { count, total, ratio: null, alarm: false };
  return {
    count,
    total,
    ratio: count / total,
    // `count / total < minPct / 100`, in integers — no floating error at the edge.
    alarm: minPct !== null && count * 100 < minPct * total,
  };
}

function countWhere<T>(items: readonly T[], pred: (item: T) => boolean): number {
  let n = 0;
  for (const item of items) if (pred(item)) n += 1;
  return n;
}

function metricsOf(
  facts: readonly VehicleFacts[],
  lowDays: readonly KontrolaLowKmDayRow[],
  t: KontrolaThresholds,
): KontrolaMetrics {
  const total = facts.length;
  return {
    vehicles: total,
    obsadzenie: kontrolaRatio(countWhere(facts, (f) => f.flags.inRoute), total, t.obsadzenieMinPct),
    gps: kontrolaRatio(countWhere(facts, (f) => f.flags.gps), total, t.gpsMinPct),
    porozumienie: kontrolaRatio(countWhere(facts, (f) => f.flags.porozumienie), total, null),
    postoj: { count: countWhere(facts, (f) => f.postoj !== null) },
    porPostoj: {
      count: countWhere(facts, (f) => f.porPostoj !== null),
      violated: countWhere(facts, (f) => f.porPostoj?.watchdog.state === 'violated'),
    },
    ponizej: {
      days: lowDays.length,
      unexplained: countWhere(lowDays, (d) => d.explanation === null),
    },
  };
}

/** «Przewoźnicy — porównanie»: one row per carrier of the view, worst A1 first. */
function comparisonOf<V extends KontrolaVehicleInput>(
  carriers: readonly KontrolaCarrierInput[],
  facts: readonly VehicleFacts[],
  lowDays: readonly KontrolaLowKmDayRow[],
  input: KontrolaInput<V>,
): KontrolaComparisonRow[] {
  return carriers
    .map((c) => {
      const row: KontrolaComparisonRow = {
        carrier: carrierRef(c),
        ...metricsOf(
          facts.filter((f) => f.carrierId === c.id),
          lowDays.filter((d) => d.carrier.id === c.id),
          input.thresholds,
        ),
      };
      if (input.withOpiekun) row.opiekun = c.opiekun === null ? null : { ...c.opiekun };
      return row;
    })
    .sort(byObsadzenie);
}

/** «Planiści — tydzień»: per current planista of the view, «Bez planisty» last. */
function ratingOf(
  vehicles: readonly KontrolaVehicleInput[],
  lowDays: readonly KontrolaLowKmDayRow[],
): KontrolaPlanistaRow[] {
  const groups = new Map<string | null, KontrolaPlanistaRow>();
  for (const v of vehicles) {
    const key = v.planner?.id ?? null;
    const group = groups.get(key) ?? {
      planner: v.planner === null ? null : { ...v.planner },
      vehicles: 0,
      days: 0,
      unexplained: 0,
    };
    group.vehicles += 1;
    groups.set(key, group);
  }
  for (const d of lowDays) {
    // Every A6 row belongs to a vehicle of the view, so its group exists.
    const group = groups.get(d.planner?.id ?? null);
    if (group === undefined) continue;
    group.days += 1;
    if (d.explanation === null) group.unexplained += 1;
  }
  return [...groups.values()].sort(byRating);
}

function filterOptionsOf<V extends KontrolaVehicleInput>(
  scope: Slice<V>,
  withOpiekun: boolean,
): KontrolaFilterOptions {
  const planisci = new Map<string, KontrolaPersonRef>();
  for (const v of scope.vehicles) {
    if (v.planner !== null) planisci.set(v.planner.id, { ...v.planner });
  }
  const opiekunowie = new Map<string, KontrolaPersonRef>();
  for (const c of scope.carriers) {
    if (c.opiekun !== null) opiekunowie.set(c.opiekun.id, { ...c.opiekun });
  }
  return {
    carriers: scope.carriers.map(carrierRef).sort(byName),
    planisci: [...planisci.values()].sort(byName),
    opiekunowie: withOpiekun ? [...opiekunowie.values()].sort(byName) : null,
  };
}

// ─── Ordering ────────────────────────────────────────────

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'pl');
}

function byName(a: { name: string; id: string }, b: { name: string; id: string }): number {
  return compareText(a.name, b.name) || compareText(a.id, b.id);
}

function byPlate(
  a: { plateNumber: string; vehicleId: string },
  b: { plateNumber: string; vehicleId: string },
): number {
  return compareText(a.plateNumber, b.plateNumber) || compareText(a.vehicleId, b.vehicleId);
}

/** A6 default: km ↑ (docs/14 §20.3), then day, then plate. */
function byKmThenDate(a: KontrolaLowKmDayRow, b: KontrolaLowKmDayRow): number {
  return a.km - b.km || compareText(a.date, b.date) || byPlate(a, b);
}

/** A4 default: postój ↓, then plate. */
function byPostojDesc(a: KontrolaPostojRow, b: KontrolaPostojRow): number {
  return b.daysSinceReturn - a.daysSinceReturn || byPlate(a, b);
}

/**
 * A5 default — the urgency of `compareByUrgency` (docs/14 §12.0): `violated`
 * first, then `counting`, then rows without a running counter; inside a group
 * `daysLeft` ↑ (`null` last); then postój ↓, plate.
 */
function byUrgency(a: KontrolaPorPostojRow, b: KontrolaPorPostojRow): number {
  const rank = (r: KontrolaPorPostojRow): number =>
    r.watchdog.state === 'violated' ? 0 : r.watchdog.state === 'counting' ? 1 : 2;
  const left = (r: KontrolaPorPostojRow): number =>
    r.watchdog.daysLeft ?? Number.POSITIVE_INFINITY;
  return (
    rank(a) - rank(b) ||
    (left(a) === left(b) ? 0 : left(a) < left(b) ? -1 : 1) ||
    byPostojDesc(a, b)
  );
}

/** Comparison default: A1 ↑ (п. 16); carriers without vehicles last; then name. */
function byObsadzenie(a: KontrolaComparisonRow, b: KontrolaComparisonRow): number {
  const ra = a.obsadzenie.ratio;
  const rb = b.obsadzenie.ratio;
  if (ra !== rb) {
    if (ra === null) return 1;
    if (rb === null) return -1;
    return ra - rb;
  }
  return byName(a.carrier, b.carrier);
}

/** Rating default: days ↓, unexplained ↓, name; «Bez planisty» last. */
function byRating(a: KontrolaPlanistaRow, b: KontrolaPlanistaRow): number {
  if ((a.planner === null) !== (b.planner === null)) return a.planner === null ? 1 : -1;
  return (
    b.days - a.days ||
    b.unexplained - a.unexplained ||
    (a.planner !== null && b.planner !== null ? byName(a.planner, b.planner) : 0)
  );
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
