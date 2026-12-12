import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { VehicleDayState, VehicleStatusSource } from '@magguarantee/database';
import {
  DAILY_KM_EXPLAIN_FORBIDDEN,
  DAILY_KM_EXPLAIN_FORBIDDEN_MESSAGE,
  DAILY_KM_NOT_RECORDED,
  DAILY_KM_NOT_RECORDED_MESSAGE,
  guaranteeDaysOf,
  isoWeekOfDate,
  isPastBusinessDay,
  isValidDailyKm,
  roundKm,
  type IsoWeekRef,
  type KmBoardQuery,
  type SetDailyKmExplanationDto,
  type SetVehicleDailyKmDto,
  type VehicleDailyKmDto,
  type VehicleDailyKmHistoryQuery,
  type VehicleKmBoardDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import { dispatcherTeamIds } from '../../common/authz/dispatcher-scope';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarriersRepository } from '../carriers/carriers.repository';
import { KmCalcService } from '../km-calc/km-calc.service';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { VehicleDailyKmRepository } from './vehicle-daily-km.repository';
import {
  buildBoardItem,
  groupByVehicle,
  toDailyKmDto,
  toIsoDate,
  type DailyKmClassification,
} from './vehicle-daily-km.mapper';
import {
  canExplainDailyKm,
  dailyKmAudience,
  mayExplainDailyKm,
} from './vehicle-daily-km.rules';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';
import {
  VehiclesRepository,
  type VehicleBoardRow,
  type VehicleBoardScope,
} from './vehicles.repository';

/**
 * Resolved km-report scope. Extends the repo-side {@link VehicleBoardScope}
 * narrowing axes with a service-side `includeIdle` flag:
 *  - `includeIdle: false` (planista / dyspozytor / eksport / admin /
 *    weryfikator) → PRESERVE today's behaviour: drop to vehicles that drove in
 *    the week (`vehicleIdsWithDroveInWeek`).
 *  - `includeIdle: true` (przewoznik / opiekun — the §7.8 "my vehicles km" tab)
 *    → return EVERY scoped active vehicle, including non-driving / blank-week
 *    ones, with empty cells where there is no data.
 *
 * The flag is server-derived from role/scope (NOT a client query param), so the
 * `GET /vehicles/km-report` contract is unchanged.
 */
export type ReportScope = VehicleBoardScope & { includeIdle: boolean };

/**
 * Phase 7 REWORK (2026-06-12 #3, docs/20 §0′) — per-vehicle DAILY km list.
 *
 * The `weryfikator` role (admin too) records, per (vehicle, day), either
 * `drove` (+km, `0` allowed — docs/31 §5.1; fractional with one decimal since
 * docs/34) or `idle` («nie jeździ»). No row = «not checked». This replaces the former route-status board AND is the source
 * of truth for claim mileage (`Σ VehicleDailyKm.km` over the period, consumed
 * by ClaimsService).
 *
 * docs/31 §5.2–§5.3 (2026-11-04): every read classifies its days —
 * `guaranteeDay` (the km-calc calendar + the live week limits), `lowKm`
 * (`drove`, `km < km_low_threshold`, guarantee day) and the planista's
 * `explanation` — except for a carrier, who gets `lowKm: false` /
 * `explanation: null` (internal blame classification). The explanation is
 * written by its own route (`setExplanation`), never by the weryfikator's
 * upsert.
 *
 * Atomicity: the mutating routes carry `@Audit`, so the `AuditInterceptor`
 * opens an interactive transaction. Every write goes through `prisma.tx` (the
 * repositories' ambient-tx accessor), so it commits atomically with the audit
 * row.
 */
@Injectable()
export class VehicleDailyKmService {
  constructor(
    private readonly vehicles: VehiclesRepository,
    private readonly dailyKm: VehicleDailyKmRepository,
    private readonly carriers: CarriersRepository,
    private readonly delegationStatus: VehicleDelegationStatusRepository,
    private readonly kmCalc: KmCalcService,
    private readonly kontrolaConfig: KontrolaConfigService,
  ) {}

  /**
   * UPSERTs one (vehicle, day) mark. Re-validates the state↔km invariants
   * server-side (defence-in-depth past the Zod pipe). When `state='drove'`
   * with `km > 0` the vehicle's `lastDroveAt` is bumped to
   * `max(lastDroveAt, date)` in the SAME transaction (never moved backwards by
   * an out-of-order back-fill); a `drove 0` day does not move it (docs/31 §3).
   * The day's explanation is left as it is (the upsert never writes it).
   */
  async setDailyKm(
    user: AuthUser,
    vehicleId: string,
    dto: SetVehicleDailyKmDto,
  ): Promise<VehicleDailyKmDto> {
    const vehicle = await this._requireVehicle(vehicleId);
    this._assertPastDay(dto.date);
    const date = isoDateToMidnightUtc(dto.date);
    const { state, km } = this._normalizeStateKm(dto);

    const row = await this.dailyKm.upsert({
      vehicleId,
      date,
      km,
      state,
      source: VehicleStatusSource.manual,
      notedById: user.sub,
      notes: dto.notes ?? null,
    });
    await this._bumpLastDroveAt(vehicleId, vehicle.lastDroveAt, state, km, date);

    return toDailyKmDto(row, await this._classification(user, [dto.date]));
  }

  /**
   * Clears ONE (vehicle, day) mark so the cell returns to «not checked» (row
   * absence). Validates the vehicle exists exactly like `setDailyKm` (404 on a
   * missing vehicle). IDEMPOTENT: clearing an already-absent cell still
   * resolves (the repo's `deleteMany` returns count 0 without throwing), so a
   * double-clear / clearing a «not checked» cell does NOT error — the caller
   * gets 204 either way.
   *
   * Deliberately does NOT touch `Vehicle.lastDroveAt`: it is only ever advanced
   * forward, so removing one day's mark leaves the fleet readiness signal
   * untouched. The planista's explanation goes WITH the row (docs/31 §3).
   *
   * AUDIT `before`: when a row exists its pre-delete value — the full row DTO,
   * `state` / `km` / `notes` / `date` AND the explanation (`explanation`
   * with its author and time) — is captured via `AuditContext.setBefore`, so
   * the audit log keeps WHAT was cleared, explanation included, after the row
   * is gone. The snapshot read goes through the SAME ambient `prisma.tx` as
   * the delete. When no row existed the `before` stays absent, and the audit
   * row is still written (the idempotent no-op is audited like a real clear).
   */
  async clearDailyKm(
    user: AuthUser,
    vehicleId: string,
    date: string,
  ): Promise<void> {
    await this._requireVehicle(vehicleId);
    this._assertPastDay(date);
    const day = isoDateToMidnightUtc(date);

    const existing = await this.dailyKm.findByVehicleDate(vehicleId, day);
    if (existing) {
      AuditContext.setBefore(
        toDailyKmDto(existing, await this._classification(user, [date])),
      );
    }

    // Idempotent: `deleteMany` returns count 0 when nothing existed; we ignore
    // the count and never branch on it — the audit row is written regardless.
    await this.dailyKm.deleteByVehicleDate(vehicleId, day);
  }

  /**
   * `PUT /vehicles/:id/daily-km/:date/explanation` (docs/31 §5.3) — writes the
   * explanation of a recorded day; an empty `text` (already trimmed by the
   * pipe) clears all three columns. Order of refusals: 404 unknown vehicle →
   * 403 `DAILY_KM_EXPLAIN_FORBIDDEN` outside the caller's scope (before
   * anything reveals whether the day exists) → 422 `DAILY_KM_NOT_RECORDED`
   * when the day has no row (any state is explainable). Sets
   * `explainedById = caller`, `explainedAt = now`. The audit `before` / `after`
   * are the row DTO before / after the write.
   */
  async setExplanation(
    user: AuthUser,
    vehicleId: string,
    date: string,
    dto: SetDailyKmExplanationDto,
  ): Promise<VehicleDailyKmDto> {
    const link = await this.vehicles.findPlannerLink(vehicleId);
    if (!link) throw new NotFoundException('Pojazd nie znaleziony');
    // scope: admin any vehicle; planista Vehicle.plannerId = sub (a lider
    // too — no wider since 2026-11-17) — `mayExplainDailyKm` (docs/25 §0,
    // docs/31 §5.3).
    if (!mayExplainDailyKm(user, link)) {
      throw new ForbiddenException({
        message: DAILY_KM_EXPLAIN_FORBIDDEN_MESSAGE,
        extensions: { code: DAILY_KM_EXPLAIN_FORBIDDEN },
      });
    }

    const day = isoDateToMidnightUtc(date);
    const existing = await this.dailyKm.findByVehicleDate(vehicleId, day);
    if (!existing) throw notRecorded();

    const cls = await this._classification(user, [date]);
    AuditContext.setBefore(toDailyKmDto(existing, cls));

    const value =
      dto.text === '' ? null : { text: dto.text, byId: user.sub, at: new Date() };
    const row = await this.dailyKm.setExplanation(vehicleId, day, value);
    if (!row) throw notRecorded();
    return toDailyKmDto(row, cls);
  }

  /**
   * Per-vehicle history (newest-first), bounded by an optional `[from, to]`
   * date window (inclusive `to`, converted to a half-open upper bound). Rows
   * carry the docs/31 classification (a carrier: `lowKm` false, no
   * explanation). Row access is the route's (ownership guards); no extra scope
   * here — internal roles read any vehicle (docs/13).
   */
  async getHistory(
    user: AuthUser,
    vehicleId: string,
    query: VehicleDailyKmHistoryQuery,
  ): Promise<VehicleDailyKmDto[]> {
    await this._requireVehicle(vehicleId);
    const from = query.from ? isoDateToMidnightUtc(query.from) : null;
    const toExclusive = query.to
      ? addDaysUtc(isoDateToMidnightUtc(query.to), 1)
      : null;
    const rows = await this.dailyKm.listByVehicle(vehicleId, from, toExclusive);
    const cls = await this._classification(
      user,
      rows.map((r) => toIsoDate(r.date)),
    );
    return rows.map((r) => toDailyKmDto(r, cls));
  }

  /**
   * Weekly km-board (weryfikator / admin) — every ACTIVE vehicle with its 7
   * day-cells, period km sum, derived motion status and the docs/31 fields.
   * A fixed number of queries per call (vehicles, the week's rows, active
   * outings, week limits + fallback, threshold), no N+1.
   */
  async getBoard(
    query: KmBoardQuery,
    user: AuthUser,
  ): Promise<VehicleKmBoardDto> {
    const { start, endExclusive } = resolveWeekWindow(query);
    const vehicles = await this.vehicles.listActiveForBoard();
    return this._assembleBoard(user, vehicles, start, endExclusive);
  }

  /**
   * Read-only km-report — same weekly grid, scoped to the caller's role
   * (`_resolveReportScope`, server-side from the JWT — no client param):
   *   planista → `plannerId` (a lider too — only his own vehicles);
   *   dyspozytor → `dispatchTeamIds` (Phase 11 / T3 — all his teams; no team →
   *   empty board); przewoznik → their OWN `carrierId`; opiekun →
   *   their supervised `carrierIds`; eksport / admin / weryfikator → all.
   *
   * Two motion behaviours, selected by the resolved `includeIdle` flag:
   *   - `false` (planista / dyspozytor / eksport / admin / weryfikator) →
   *     UNCHANGED: only vehicles that drove in the period.
   *   - `true` (przewoznik / opiekun — the §7.8 "my vehicles km" tab) → ALL
   *     scoped active vehicles, including non-driving ones (empty cells).
   */
  async getReport(
    query: KmBoardQuery,
    user: AuthUser,
  ): Promise<VehicleKmBoardDto> {
    const { start, endExclusive } = resolveWeekWindow(query);
    const scope = await this._resolveReportScope(user);
    const vehicles = await this.vehicles.listActiveForBoard(scope);

    // Drove-only roles narrow to vehicles with a `drove` mark in the week; the
    // "my vehicles km" tab (includeIdle) keeps every scoped active vehicle.
    let visible = vehicles;
    if (!scope.includeIdle) {
      const droveIds = await this.dailyKm.vehicleIdsWithDroveInWeek(
        vehicles.map((v) => v.id),
        start,
        endExclusive,
      );
      visible = vehicles.filter((v) => droveIds.has(v.id));
    }
    return this._assembleBoard(user, visible, start, endExclusive);
  }

  /**
   * Maps the caller's role to the km-report vehicle scope + `includeIdle` flag.
   * Carrier ids are resolved SERVER-SIDE from the JWT (`user.sub`), never from
   * a client param (IDOR-safe), reusing `CarriersRepository.findIdByUserId`
   * (przewoznik → own carrier) and `listIdsForOpiekun` (opiekun → supervised
   * set). Empty-set scopes (opiekun supervising nobody) flow through as an
   * empty `carrierIds`, which the repo turns into an empty board.
   *
   *   planista → `{ plannerId }` — a lider included: user decision 2026-11-17,
   *   a lider does NOT see his planistów' km (the docs/31 §3 widening of
   *   2026-11-04 is reverted)
   *   dyspozytor → `{ dispatchTeamIds }`
   *   przewoznik → `{ carrierId }`      opiekun → `{ carrierIds }`
   *   eksport / admin / weryfikator → `{}` (all)
   *
   * planista / dyspozytor / eksport / admin / weryfikator keep
   * `includeIdle: false` (drove-only, unchanged); przewoznik / opiekun get
   * `includeIdle: true` (full fleet). Any other role would already have been
   * blocked by the route's `@RequirePermission('km.read')` — defensive 403.
   */
  private async _resolveReportScope(user: AuthUser): Promise<ReportScope> {
    // scope: the km-report vehicle set per role — see the table above
    // (Vehicle.plannerId / dispatchTeamId, Carrier.userId /
    // opiekunId, or all) (docs/25 §0).
    switch (user.role) {
      case 'planista':
        // Own vehicles only — a lider included (2026-11-17).
        return { plannerId: user.sub, includeIdle: false };
      case 'dyspozytor':
        // Phase 11 / T3 — scope by the dyspozytor's TEAMS. No team → empty
        // board (`[]` → 0 rows in listActiveForBoard), never "all".
        return {
          dispatchTeamIds: dispatcherTeamIds(user),
          includeIdle: false,
        };
      case 'eksport':
      case 'admin':
      case 'weryfikator':
        return { includeIdle: false };
      case 'przewoznik': {
        const carrierId = await this.carriers.findIdByUserId(user.sub);
        if (!carrierId) {
          throw new ForbiddenException('Brak profilu przewoźnika');
        }
        return { carrierId, includeIdle: true };
      }
      case 'opiekun': {
        const carrierIds = await this.carriers.listIdsForOpiekun(user.sub);
        // Empty set ⇒ empty board (NOT all vehicles). The explicit
        // `carrierIds: []` is honoured by `listActiveForBoard`'s short-circuit.
        return { carrierIds, includeIdle: true };
      }
      default:
        throw new ForbiddenException('Brak uprawnień do raportu km');
    }
  }

  // ── internals ────────────────────────────────────────────

  /**
   * The board / report envelope for an already scoped vehicle list: the
   * week's rows, the active-outing set and the classification inputs, read
   * in parallel (a GET — no ambient transaction), then shaped per vehicle.
   */
  private async _assembleBoard(
    user: AuthUser,
    vehicles: readonly VehicleBoardRow[],
    start: Date,
    endExclusive: Date,
  ): Promise<VehicleKmBoardDto> {
    const ids = vehicles.map((v) => v.id);
    const dates = Array.from({ length: 7 }, (_, i) =>
      toIsoDate(addDaysUtc(start, i)),
    );
    const [rows, activeIds, cls] = await Promise.all([
      this.dailyKm.listForWeek(ids, start, endExclusive),
      this.delegationStatus.vehicleIdsWithActiveDelegation(ids),
      this._classification(user, dates),
    ]);
    const byVehicle = groupByVehicle(rows);

    const items = vehicles.map((v) =>
      buildBoardItem(v, byVehicle.get(v.id) ?? [], dates, cls, {
        hasActiveDelegation: activeIds.has(v.id),
        canExplain: cls.audience === 'internal' && canExplainDailyKm(user, v),
      }),
    );
    return {
      weekStart: dates[0]!,
      weekEnd: dates[6]!,
      kmLowThreshold: cls.threshold,
      items,
    };
  }

  /**
   * The classification inputs of a read (docs/31 §5.2): guarantee days of
   * `dates` against the live week limits (`KmCalcService.resolveWeekLimits` +
   * shared `guaranteeDaysOf` — the km-calc calendar) and, for an internal
   * caller, `km_low_threshold`. A carrier gets no threshold (not even read).
   */
  private async _classification(
    user: Pick<AuthUser, 'role'>,
    dates: readonly string[],
  ): Promise<DailyKmClassification> {
    const audience = dailyKmAudience(user);
    const unique = [...new Set(dates)];
    const [guaranteeDays, threshold] = await Promise.all([
      this._guaranteeDays(unique),
      audience === 'internal'
        ? this.kontrolaConfig.getThresholds().then((t) => t.kmLowThreshold)
        : Promise.resolve(null),
    ]);
    return { audience, threshold, guaranteeDays };
  }

  /** `date → guarantee day` for the given dates; nothing to read for none. */
  private async _guaranteeDays(
    dates: readonly string[],
  ): Promise<Map<string, boolean>> {
    if (dates.length === 0) return new Map();
    const { limits, fallback } = await this.kmCalc.resolveWeekLimits(
      isoWeeksOfDates(dates),
    );
    return guaranteeDaysOf(dates, limits, fallback);
  }

  /** `drove` with `km > 0` advances `lastDroveAt` to max(existing, date). */
  private async _bumpLastDroveAt(
    vehicleId: string,
    current: Date | null,
    state: VehicleDayState,
    km: number | null,
    date: Date,
  ): Promise<void> {
    // `drove 0` (w trasie without a load) is not «ostatnio jeździło» —
    // docs/31 §3. Same ambient `prisma.tx` as the upsert + audit row.
    if (state !== VehicleDayState.drove || km === null || km <= 0) return;
    if (!current || date.getTime() > current.getTime()) {
      await this.vehicles.update(vehicleId, { lastDroveAt: date });
    }
  }

  private async _requireVehicle(
    vehicleId: string,
  ): Promise<{ lastDroveAt: Date | null }> {
    const v = await this.vehicles.findById(vehicleId);
    if (!v) throw new NotFoundException('Pojazd nie znaleziony');
    return v;
  }

  /**
   * Server-authoritative date guard: only STRICTLY-PAST days are editable.
   * Today (in the business timezone) and any future day are locked — both for
   * setting AND clearing a cell. "Today" is the Europe/Warsaw calendar date via
   * the shared {@link isPastBusinessDay} helper (NOT the UTC `todayUtc()` in this
   * file — that lags by a day for part of the Warsaw night). Throws 422,
   * consistent with the other `_normalizeStateKm` invariant rejects here.
   */
  private _assertPastDay(dateIso: string): void {
    if (!isPastBusinessDay(dateIso)) {
      throw new UnprocessableEntityException(
        'Nie można edytować dnia bieżącego ani przyszłego — dozwolone są tylko dni minione.',
      );
    }
  }

  /**
   * Re-asserts the state↔km invariants and normalises the stored shape (the
   * DB CHECK `vehicle_daily_km_state_km` holds the same pair):
   *   - `drove` ⇒ `km` required, `0 … 999 999.9` with at most ONE decimal
   *     place (fractional km, docs/34 decisions 3, 10 — shared
   *     `isValidDailyKm`; `0` = w trasie without a load, myfloat's fault —
   *     docs/31 §5.1); stored rounded to 0.1 (`roundKm` only strips float
   *     noise the tolerance let through, e.g. `632.70000000001`).
   *   - `idle`  ⇒ `km` must be absent; stored as null.
   * Throws 422 on violation so a bypassed Zod pipe still fails cleanly (and a
   * value above DECIMAL(7,1) never reaches Postgres as a 500).
   */
  private _normalizeStateKm(dto: SetVehicleDailyKmDto): {
    state: VehicleDayState;
    km: number | null;
  } {
    if (dto.state === 'drove') {
      if (dto.km === undefined || !isValidDailyKm(dto.km)) {
        throw new UnprocessableEntityException(
          'Przy stanie „jechał” trzeba podać przebieg: od 0 do 999 999,9 km, najwyżej jedno miejsce po przecinku.',
        );
      }
      return { state: VehicleDayState.drove, km: roundKm(dto.km) };
    }
    if (dto.km !== undefined) {
      throw new UnprocessableEntityException(
        'Przy stanie „nie jeździ” nie podaje się przebiegu.',
      );
    }
    return { state: VehicleDayState.idle, km: null };
  }
}

/** 422 `DAILY_KM_NOT_RECORDED` — nothing to explain before the day is recorded. */
function notRecorded(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: DAILY_KM_NOT_RECORDED_MESSAGE,
    extensions: { code: DAILY_KM_NOT_RECORDED },
  });
}

/** Distinct ISO weeks of `YYYY-MM-DD` dates (invalid dates skipped). */
function isoWeeksOfDates(dates: readonly string[]): IsoWeekRef[] {
  const out = new Map<string, IsoWeekRef>();
  for (const d of dates) {
    const w = isoWeekOfDate(d);
    if (w) out.set(`${w.isoYear}-${w.isoWeek}`, w);
  }
  return [...out.values()];
}

// ── date / week helpers (UTC, date-only convention) ────────

/** Parse `YYYY-MM-DD` to UTC midnight. The schema already validated the shape. */
function isoDateToMidnightUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

/** Adds `n` whole days to a UTC-midnight date. */
function addDaysUtc(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 24 * 60 * 60 * 1000);
}

/**
 * Resolves the board/report query to a Monday-anchored 7-day window
 * `[start, endExclusive)` (UTC, date-only):
 *   - `week=YYYY-Www` → the Monday of that ISO week.
 *   - `from=YYYY-MM-DD` → snapped back to the Monday of that date's week.
 *   - neither → the Monday of the current ISO week.
 * Exported for unit tests.
 */
export function resolveWeekWindow(query: KmBoardQuery): {
  start: Date;
  endExclusive: Date;
} {
  let start: Date;
  if (query.week) {
    start = mondayOfIsoWeek(query.week);
  } else if (query.from) {
    start = mondayOf(isoDateToMidnightUtc(query.from));
  } else {
    start = mondayOf(todayUtc());
  }
  return { start, endExclusive: addDaysUtc(start, 7) };
}

function todayUtc(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

/** Monday (00:00 UTC) of the week containing `d` (ISO week — Monday start). */
function mondayOf(d: Date): Date {
  // getUTCDay: Sun=0..Sat=6 → ISO weekday Mon=1..Sun=7.
  const isoDow = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  return addDaysUtc(d, 1 - isoDow);
}

/**
 * Monday (00:00 UTC) of an ISO week label `YYYY-Www`. Uses the ISO-8601
 * definition: week 1 is the week containing the first Thursday of the year
 * (equivalently, containing Jan 4). The schema guarantees the `01..53` range.
 */
function mondayOfIsoWeek(label: string): Date {
  const m = /^(\d{4})-W(\d{2})$/.exec(label)!;
  const year = Number(m[1]);
  const week = Number(m[2]);
  // Jan 4 is always in ISO week 1; the Monday of week 1 is its week's Monday.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1Monday = mondayOf(jan4);
  return addDaysUtc(week1Monday, (week - 1) * 7);
}
