import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';

import {
  businessTodayIso,
  computeKontrola,
  guaranteeDaysOf,
  isoWeekKeyOfDate,
  kontrolaWeekWindow,
  startOfBusinessTodayUtc,
  type KontrolaCarrierInput,
  type KontrolaDayInput,
  type KontrolaQuery,
  type KontrolaResponse,
  type KontrolaThresholds,
  type KontrolaVehicleInput,
  type KontrolaWatchdog,
  type KontrolaWeekWindow,
  type WeekLimit,
  type ActiveDelegationTiming,
} from '@magguarantee/shared';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { KmCalcService } from '../km-calc/km-calc.service';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { VehicleDailyKmRepository } from '../vehicles/vehicle-daily-km.repository';
import { toExplanationDto, toIsoDate } from '../vehicles/vehicle-daily-km.mapper';
import { VehicleDelegationStatusRepository } from '../vehicles/vehicle-delegation-status.repository';
import { KontrolaRepository, type KontrolaScope } from './kontrola.repository';

/** Machine codes of the Kontrola 403s (RFC 7807 `extensions.code`). */
export const KONTROLA_ERROR = {
  /** `opiekun=` is an admin filter (docs/31 §3 п. 15). */
  opiekunFilterAdminOnly: 'KONTROLA_OPIEKUN_FILTER_ADMIN_ONLY',
  /** An opiekun asked for a carrier he does not supervise. */
  carrierNotInScope: 'KONTROLA_CARRIER_NOT_IN_SCOPE',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A Kontrola vehicle: the aggregator's input plus what the watchdog needs —
 * the active outing's status + planned departure (docs/33 §4.3), while
 * `hasActiveDelegation` keeps feeding the lifecycle «Z wyjazdem» (decision 15).
 * The watchdog's anchor is `lastReturnAt` (already on the input) and nothing
 * else since 2026-11-12.
 */
type LoadedVehicle = KontrolaVehicleInput & {
  activeDelegation: ActiveDelegationTiming | null;
};

/** Everything one Kontrola read loads. */
interface KontrolaData {
  thresholds: KontrolaThresholds;
  carriers: KontrolaCarrierInput[];
  vehicles: LoadedVehicle[];
  days: KontrolaDayInput[];
  guaranteeDays: Map<string, boolean>;
  kmFilledThrough: string | null;
  freeGpsDevices: number;
}

/**
 * `GET /opiekun/kontrola` (docs/31 §4; docs/13 «Kontrola»). Loads the caller's
 * scope with a FIXED number of queries — no loop over carriers or vehicles —
 * and hands it to the pure shared aggregator `computeKontrola`, which owns
 * every definition (A1–A6, exclusions, rating, ordering).
 *
 * Reads, two parallel rounds (11 Prisma calls whatever the scope size):
 *   1. thresholds (`app_config`), carriers, «włączone» vehicles with their
 *      scans and mounted GPS device, the week's limits + fallback
 *      (`KmCalcService.resolveWeekLimits`, 2), the global «filled through»
 *      date, the free GPS devices of the registry (docs/31 stage 10);
 *   2. active outings + last zjazd (`getByVehicleIds`, 2), `w_trasie` outings,
 *      the week's km marks (`listForWeek` — the board's own read).
 * The A5 watchdog countdown is computed in memory by
 * `GuaranteeWatchdogService.computeLiveState` (no query).
 */
@Injectable()
export class KontrolaService {
  constructor(
    private readonly repo: KontrolaRepository,
    private readonly delegationStatus: VehicleDelegationStatusRepository,
    private readonly dailyKm: VehicleDailyKmRepository,
    private readonly kontrolaConfig: KontrolaConfigService,
    private readonly kmCalc: KmCalcService,
    private readonly watchdog: GuaranteeWatchdogService,
  ) {}

  async getKontrola(
    user: AuthUser,
    query: KontrolaQuery,
    now: Date = new Date(),
  ): Promise<KontrolaResponse> {
    // scope: opiekun → his carriers (Carrier.opiekunId = user.sub), admin → all
    // (optional `opiekun` filter). Role-keyed on purpose, not
    // can('panel.opiekun'): it guards the `opiekun ? own : all` choice below,
    // so a B6 grant of the panel right to another role must not widen it to
    // every carrier (docs/25 §0, R4). The route's
    // `@RequirePermission('panel.opiekun')` is the primary gate.
    const scope = this._scopeOf(user, query);
    const { week, isCurrent } = this._resolveWeek(query.week, now);
    const today = startOfBusinessTodayUtc(now);

    const data = await this._load(scope, week);
    this._assertCarrierInScope(user, query, data.carriers);

    return computeKontrola<LoadedVehicle>({
      today,
      thresholds: data.thresholds,
      week: {
        key: week.key,
        start: week.start,
        end: week.end,
        isCurrent,
        kmFilledThrough: data.kmFilledThrough,
      },
      carriers: data.carriers,
      vehicles: data.vehicles,
      days: data.days,
      guaranteeDays: data.guaranteeDays,
      watchdogOf: (v) => this._watchdogOf(v, today),
      filters: {
        carrierId: query.carrier,
        planista: query.planista,
        opiekun: query.opiekun,
      },
      withOpiekun: user.role === 'admin',
      // «Wolne urządzenia» — the whole registry (no carrier scope, docs/31 §6.2).
      freeGpsDevices: data.freeGpsDevices,
    });
  }

  /** admin → everything; opiekun → his carriers and no `opiekun` filter; anyone else → 403. */
  private _scopeOf(user: AuthUser, query: KontrolaQuery): KontrolaScope {
    if (user.role === 'admin') return {};
    if (user.role !== 'opiekun') {
      throw new ForbiddenException('Brak uprawnień (wymaga konta opiekuna lub administratora)');
    }
    if (query.opiekun !== undefined) {
      throw new ForbiddenException({
        message: 'Filtr opiekuna jest dostępny tylko dla administratora',
        extensions: { code: KONTROLA_ERROR.opiekunFilterAdminOnly },
      });
    }
    return { opiekunId: user.sub };
  }

  /**
   * The requested ISO week, or the current one in Europe/Warsaw. The query
   * schema already rejects a malformed / non-existent key (400); this repeats
   * it for callers outside the HTTP pipe.
   */
  private _resolveWeek(
    requested: string | undefined,
    now: Date,
  ): { week: KontrolaWeekWindow; isCurrent: boolean } {
    const current = isoWeekKeyOfDate(businessTodayIso(now));
    const week = kontrolaWeekWindow(requested ?? current ?? '');
    if (week === null) {
      throw new BadRequestException('week must be `YYYY-Www` of an existing ISO week (e.g. `2026-W45`).');
    }
    return { week, isCurrent: week.key === current };
  }

  /**
   * An opiekun's `carrier` filter must name one of HIS carriers (like
   * `GET /vehicles?carrierId=`), else 403. For admin an unknown id is simply an
   * empty view.
   */
  private _assertCarrierInScope(
    user: AuthUser,
    query: KontrolaQuery,
    carriers: readonly KontrolaCarrierInput[],
  ): void {
    if (user.role === 'admin' || query.carrier === undefined) return;
    if (carriers.some((c) => c.id === query.carrier)) return;
    throw new ForbiddenException({
      message: 'Nie masz uprawnień do tego przewoźnika',
      extensions: { code: KONTROLA_ERROR.carrierNotInScope },
    });
  }

  /** The two read rounds (see the class comment). */
  private async _load(scope: KontrolaScope, week: KontrolaWeekWindow): Promise<KontrolaData> {
    const start = new Date(`${week.start}T00:00:00.000Z`);
    const endExclusive = new Date(start.getTime() + 7 * DAY_MS);
    const [thresholds, carriers, vehicleRows, weekLimits, filledThrough, freeGpsDevices] =
      await Promise.all([
        this.kontrolaConfig.getThresholds(),
        this.repo.listCarriers(scope),
        this.repo.listVehicles(scope),
        this.kmCalc.resolveWeekLimits([{ isoYear: week.isoYear, isoWeek: week.isoWeek }]),
        this.repo.latestKmDateInWeek(start, endExclusive),
        this.repo.countFreeGpsDevices(),
      ]);

    const ids = vehicleRows.map((v) => v.id);
    const [status, inRoute, marks] = await Promise.all([
      this.delegationStatus.getByVehicleIds(ids),
      this.delegationStatus.vehicleIdsInRoute(ids),
      this.dailyKm.listForWeek(ids, start, endExclusive),
    ]);

    return {
      thresholds,
      carriers,
      vehicles: vehicleRows.map((v) => ({
        ...v,
        hasActiveDelegation: status.get(v.id)?.hasActiveDelegation ?? false,
        activeDelegation: status.get(v.id)?.activeDelegation ?? null,
        lastReturnAt: status.get(v.id)?.lastReturnAt ?? null,
        inRoute: inRoute.has(v.id),
      })),
      days: marks.map((m) => ({
        vehicleId: m.vehicleId,
        date: toIsoDate(m.date),
        state: m.state,
        km: m.km,
        explanation: toExplanationDto(m),
      })),
      guaranteeDays: this._guaranteeDays(week, weekLimits),
      kmFilledThrough: filledThrough === null ? null : toIsoDate(filledThrough),
      freeGpsDevices,
    };
  }

  /** `date → guarantee day` of the week — the km board's calendar (`guaranteeDaysOf`). */
  private _guaranteeDays(
    week: KontrolaWeekWindow,
    weekLimits: { limits: Record<string, WeekLimit>; fallback: Required<WeekLimit> },
  ): Map<string, boolean> {
    return guaranteeDaysOf(week.dates, weekLimits.limits, weekLimits.fallback);
  }

  /**
   * A5 countdown: the watchdog's own live computation on the loaded vehicle,
   * with the same active-outing rule as the board (docs/33 §4.3). Today an A5
   * row only exists for a vehicle without an active outing (A4 «postój» needs
   * the lifecycle idle clock, which `hasActiveDelegation` stops), so
   * `activeDelegation` is `null` there; it is passed so A5 can never drift
   * from the board if that membership changes. Both clocks start at the first
   * zjazd (2026-11-12), so an A5 row always has the `lastReturnAt` anchor.
   */
  private _watchdogOf(v: LoadedVehicle, today: Date): KontrolaWatchdog {
    return this.watchdog.computeLiveState(
      { activeDelegation: v.activeDelegation, lastReturnAt: v.lastReturnAt },
      today,
    );
  }
}
