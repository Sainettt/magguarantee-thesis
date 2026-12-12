import { ForbiddenException, Injectable } from '@nestjs/common';

import { blocksDeparture, startOfBusinessTodayUtc } from '@magguarantee/shared';

import type {
  DriverListItem,
  DyspozytorFleetResponse,
  DyspozytorFleetStats,
  DyspozytorStojacyItem,
  MyFleetQuery,
  MyFleetResponse,
  OpiekunCarrierStats,
  OpiekunCarrierVehicleStats,
  OpiekunFleetResponse,
  Permission,
  PlanistaFleetResponse,
  TrailerListItem,
  VehicleLifecycleStatus,
  VehicleListItem,
} from '@magguarantee/shared';

import { can } from '../../common/authz/can';
import { dispatcherTeamIds } from '../../common/authz/dispatcher-scope';
import {
  hidePendingFromCarrier,
  hideVehiclePendingFrom,
} from '../../common/utils/pending-fields';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  CarrierReadinessService,
  readinessInputsOf,
  readinessToAttentionReasons,
  type CarrierReadiness,
} from '../carriers/carrier-readiness.service';
import {
  CarriersRepository,
  type OpiekunAggregateCarrierRow,
} from '../carriers/carriers.repository';
import { DriversRepository, type DriverRow } from '../drivers/drivers.repository';
import { TrailersRepository, type TrailerRow } from '../trailers/trailers.repository';
import { VehicleDelegationStatusRepository } from '../vehicles/vehicle-delegation-status.repository';
import {
  computeVehicleAssignmentFlag,
  computeVehicleDerivedFlags,
} from '../vehicles/vehicle-derived-flags';
import {
  EMPTY_DELEGATION_STATUS,
  computeVehicleLifecycle,
  type VehicleLifecycleInfo,
} from '../vehicles/vehicle-lifecycle';
import { VehiclesRepository, type VehicleRow } from '../vehicles/vehicles.repository';

/**
 * Phase 3 — Fleet aggregates service.
 *
 * Collapses the legacy `getMyFleet` (`Code.gs:4247-4291`) + the three
 * separate `getMyVehicles` / `getMyDrivers` / `getMyTrailers` calls into a
 * single round-trip. Used by the new-claim and new-delegation forms to
 * populate dropdowns.
 */
@Injectable()
export class FleetService {
  constructor(
    private readonly carriers: CarriersRepository,
    private readonly vehicles: VehiclesRepository,
    private readonly drivers: DriversRepository,
    private readonly trailers: TrailersRepository,
    private readonly readiness: CarrierReadinessService,
    // Batched delegation-status lookup — drives the delegation-driven vehicle
    // lifecycle classification (`computeVehicleLifecycle`) across every fleet
    // panel. Shared with the vehicles module (exported from `VehiclesModule`).
    private readonly delegationStatus: VehicleDelegationStatusRepository,
  ) {}

  async getMyFleet(
    user: AuthUser,
    query: MyFleetQuery = { includeInactive: false },
  ): Promise<MyFleetResponse> {
    // scope: the caller's own carrier (Carrier.userId = user.sub). Role-keyed on
    // purpose, not can('panel.carrier'): only a przewoznik has a carrier to
    // resolve, a B6 grant of the panel right must not change that (docs/25 §0, R4).
    if (user.role !== 'przewoznik') {
      throw new ForbiddenException('Wymaga konta przewoźnika');
    }
    const carrierId = await this.carriers.findIdByUserId(user.sub);
    if (!carrierId) {
      throw new ForbiddenException('Brak profilu przewoźnika');
    }

    // `active` filter — when `includeInactive=true` (used by the new-claim
    // form so historical vehicles remain selectable) we omit the predicate
    // entirely; otherwise the active-only default keeps the new-delegation
    // dropdown lean.
    const activeFilter = query.includeInactive ? undefined : true;

    const [vehicleRows, driverRows, trailerRows] = await Promise.all([
      this.vehicles.list({ carrierId, active: activeFilter, limit: 200 }),
      this.drivers.list({ carrierId, active: activeFilter, limit: 200 }),
      this.trailers.list({ carrierId, active: activeFilter, limit: 200 }),
    ]);

    const lifecycle = await this._lifecycleBatch(vehicleRows);
    // docs/36 decision 11 — the carrier never sees the «Do uzupełnienia»
    // marks (`pendingFields: []` on every row; he is told to contact the
    // opiekun instead). `departureBlocked` (docs/37 decisions 7, 12) is
    // computed from the full marks before that and stays: the new-wyjazd form
    // disables such a record («Czeka na uzupełnienie danych w myfloat»).
    return {
      vehicles: vehicleRows.map((v) =>
        hideVehiclePendingFrom(
          hideAssignmentFromCarrier(toVehicleListItem(v, lifecycle.get(v.id))),
          user,
        ),
      ),
      drivers: driverRows.map((d) => hidePendingFromCarrier(toDriverListItem(d), user)),
      trailers: trailerRows.map((t) => hidePendingFromCarrier(toTrailerListItem(t), user)),
    };
  }

  /**
   * Phase 5 — per-carrier fleet aggregate for the opiekun dashboard.
   *
   * Mirrors `Code.gs:2733-2820` (`getOpiekunFleet`) but reduced to the
   * payload the new dashboard actually consumes: identity + the delegation-
   * driven vehicle lifecycle buckets (`aktywne`, `bezWyjazdu`, `stojace`,
   * `nieaktywne`, `doUsuniecia`, `wylaczone`, `potencjalne`). Drivers /
   * trailers / per-vehicle list endpoints already exist as dedicated routes,
   * so we don't duplicate them here.
   *
   * Role gating:
   *  - admin    → no scope filter (every non-soft-deleted carrier).
   *  - opiekun  → `Carrier.opiekunId === user.sub` only. Filtered server-side
   *               (the OpiekunOwnershipGuard is decorator-driven and targets
   *               single-resource lookups, not list-aggregates).
   *  - other    → 403 (scope, see `_assertOpiekunOrAdmin`; the route's
   *               `@RequirePermission('panel.opiekun')` is the primary gate).
   *
   * Query budget — O(1), not O(n): the carrier aggregate is one round-trip and
   * the active vehicle / trailer / driver counts come for free on the aggregate
   * row (`_count`), as do the «braki danych» inputs (docs/36 §2 — marks,
   * approved documents, pending children; batched nested reads). Readiness is
   * a PURE derivation of the row — no extra reads.
   */
  async getOpiekunFleet(user: AuthUser): Promise<OpiekunFleetResponse> {
    // scope: opiekun → own carriers (Carrier.opiekunId), admin → all.
    this._assertOpiekunOrAdmin(user);
    const rows = await this.carriers.listForOpiekunAggregate(
      user.role === 'opiekun' ? { opiekunId: user.sub } : {},
    );
    const readinessById = this._computeReadinessBatch(rows);
    // ONE batched delegation-status lookup across every vehicle of every carrier
    // in scope → the per-vehicle lifecycle status (no N+1).
    const lifecycle = await this._lifecycleBatch(rows.flatMap((r) => r.vehicles));
    const carriers = rows.map((r) =>
      this._mapCarrierStats(r, lifecycle, readinessById.get(r.id)),
    );
    return {
      carriers,
      totals: this._buildTotals(carriers),
    };
  }

  /**
   * Builds readiness for the whole opiekun-scoped carrier set — PURE, no DB
   * access. Everything readiness needs is already on the aggregate rows (the
   * active counts, the carrier's marks, its approved documents and the
   * pending children — docs/36 §2), so we just normalise them
   * (`readinessInputsOf`, the same mapping `forCarrier` uses) and hand them to
   * `CarrierReadinessService.forCarriers`.
   */
  private _computeReadinessBatch(
    rows: OpiekunAggregateCarrierRow[],
  ): Map<string, CarrierReadiness> {
    const inputsById = new Map(rows.map((r) => [r.id, readinessInputsOf(r)]));
    return this.readiness.forCarriers(inputsById);
  }

  // ── opiekun-fleet helpers ────────────────────────────────

  private _assertOpiekunOrAdmin(user: AuthUser): void {
    // scope: role-keyed on purpose, not can('panel.opiekun') — it guards the
    // `opiekun ? own : all` ternary in getOpiekunFleet, so a B6 grant of the
    // panel right to another role must not widen it to every carrier
    // (docs/25 §0, R4).
    if (user.role !== 'admin' && user.role !== 'opiekun') {
      throw new ForbiddenException('Brak uprawnień (wymaga konta opiekuna)');
    }
  }

  private _mapCarrierStats(
    row: OpiekunAggregateCarrierRow,
    lifecycle: Map<string, VehicleLifecycleInfo>,
    readiness: CarrierReadiness | undefined,
  ): OpiekunCarrierStats {
    const vehicles = this._classifyVehicles(row, lifecycle);
    return {
      carrierId: row.id,
      login: row.login,
      nazwa: row.name,
      firma: row.company,
      nip: row.nip,
      aktywny: row.active,
      liczbaWypisow: row.numberOfVehicle,
      vehicles,
      // `readiness` is always present in production (computed for every row);
      // the `?? []` is a defensive fallback so a missing key never crashes
      // the mapper (the carrier would simply show no attention flags).
      attentionReasons: readiness
        ? readinessToAttentionReasons(readiness)
        : [],
    };
  }

  /**
   * Delegation-driven lifecycle classification (Vehicle-status rework). Each
   * LIVE vehicle of the carrier is bucketed by its `computeVehicleLifecycle`
   * status (resolved via the batched `lifecycle` map, {@link lifecycleOf}):
   *   - `aktywne`     — active AND a non-terminal delegation exists.
   *   - `bezWyjazdu`  — active, no active delegation, no zjechał yet (no idle
   *                     clock — 2026-11-12; never counted as stojące).
   *   - `stojace`     — active, no active delegation, idle 0–14 calendar days.
   *   - `nieaktywne`  — …idle 15–28 calendar days.
   *   - `doUsuniecia` — …idle ≥29 calendar days.
   *   - `wylaczone`   — `Vehicle.active=false` (manual deactivation).
   *   - `potencjalne` — `max(0, numberOfVehicle ?? 0 − total)` (KREPTD
   *                     headroom; unchanged).
   *   - `total`       — sum of the six lifecycle buckets (every registered,
   *                     non-soft-deleted vehicle).
   */
  private _classifyVehicles(
    row: OpiekunAggregateCarrierRow,
    lifecycle: Map<string, VehicleLifecycleInfo>,
  ): OpiekunCarrierVehicleStats {
    const counts = emptyLifecycleCounts();
    for (const v of row.vehicles) counts[lifecycleOf(lifecycle, v).status] += 1;
    const total = sumLifecycleCounts(counts);
    const kreptd = row.numberOfVehicle ?? 0;
    const potencjalne = Math.max(0, kreptd - total);
    return {
      aktywne: counts.aktywna,
      bezWyjazdu: counts.bez_wyjazdu,
      stojace: counts.stojaca,
      nieaktywne: counts.nieaktywna,
      doUsuniecia: counts.do_usuniecia,
      wylaczone: counts.wylaczona,
      potencjalne,
      total,
    };
  }

  private _buildTotals(rows: OpiekunCarrierStats[]) {
    const zero: OpiekunCarrierVehicleStats = {
      aktywne: 0,
      bezWyjazdu: 0,
      stojace: 0,
      nieaktywne: 0,
      doUsuniecia: 0,
      wylaczone: 0,
      potencjalne: 0,
      total: 0,
    };
    const vehicles = rows.reduce<OpiekunCarrierVehicleStats>(
      (acc, r) => ({
        aktywne: acc.aktywne + r.vehicles.aktywne,
        bezWyjazdu: acc.bezWyjazdu + r.vehicles.bezWyjazdu,
        stojace: acc.stojace + r.vehicles.stojace,
        nieaktywne: acc.nieaktywne + r.vehicles.nieaktywne,
        doUsuniecia: acc.doUsuniecia + r.vehicles.doUsuniecia,
        wylaczone: acc.wylaczone + r.vehicles.wylaczone,
        potencjalne: acc.potencjalne + r.vehicles.potencjalne,
        total: acc.total + r.vehicles.total,
      }),
      zero,
    );
    return { liczbaPrzewoznikow: rows.length, vehicles };
  }

  /**
   * Batched delegation-status → per-vehicle lifecycle info for any set of
   * vehicle-like rows (full `VehicleRow` from `vehicles.list` OR the slim
   * `{ id, active }` shape from the opiekun aggregate). ONE query for the whole
   * set — the single seam every fleet panel routes through so the
   * classification never drifts between them.
   */
  private async _lifecycleBatch(
    rows: ReadonlyArray<{ id: string; active: boolean }>,
  ): Promise<Map<string, VehicleLifecycleInfo>> {
    const today = startOfBusinessTodayUtc();
    const out = new Map<string, VehicleLifecycleInfo>();
    if (rows.length === 0) return out;
    const statuses = await this.delegationStatus.getByVehicleIds(
      rows.map((r) => r.id),
    );
    for (const r of rows) {
      const ds = statuses.get(r.id) ?? EMPTY_DELEGATION_STATUS;
      out.set(r.id, computeVehicleLifecycle(r, ds, today));
    }
    return out;
  }

  // ── Phase 6.1 — Planista read-only fleet ─────────────────

  /**
   * Read-only fleet view for the planista panel — mirrors `Code.gs:3583-3662`
   * (`getPlanistaFleet`) but replaces the Sheets full-scan + uppercase-name
   * matching antipattern with parameterised Prisma queries:
   *
   *  1. Vehicles where `Vehicle.plannerId === user.sub`. Admin callers get NO
   *     planner filter (debug-fallback, mirrors the opiekun admin-sees-all
   *     pattern + the carrier-panel admin debug-fallback in docs/03-roles.md).
   *  2. Distinct `carrierIds` derived from those vehicles → load that union's
   *     drivers + trailers (read-only). No vehicles → empty payload, no
   *     follow-up queries (Postgres can't `IN ()`).
   *
   * Read-only by contract — the planista mutates nothing (docs/03-roles.md
   * #planista). The slim list shapes match `getMyFleet` / `getOpiekunFleet`.
   *
   * Phase 6.4 — the planista panel now also surfaces a KPI strip + a
   * needs-attention highlight list, computed over the plannerId-scoped fleet
   * with the SAME `_buildDispatcherStats` helper the dyspozytor uses (identical
   * delegation-driven lifecycle classification), so the two panels stay
   * byte-identical. `stats`/`stojaceList` reuse the dyspozytor shapes.
   */
  async getPlanistaFleet(user: AuthUser): Promise<PlanistaFleetResponse> {
    this._assertPanel(user, 'panel.planista', 'Brak uprawnień (wymaga konta planisty)');
    const vehicleRows = await this.vehicles.list({
      // scope: admin → no planner scope (sees every vehicle); anyone else → own
      // only (Vehicle.plannerId) — fails closed for any other panel holder
      // (docs/25 §0).
      plannerId: user.role === 'admin' ? undefined : user.sub,
      limit: 500,
    });
    const carrierIds = distinctCarrierIds(vehicleRows);
    const { drivers, trailers } = await this._loadCarrierDriversTrailers(
      carrierIds,
    );
    const lifecycle = await this._lifecycleBatch(vehicleRows);
    const { stats, stojaceList } = this._buildDispatcherStats(
      vehicleRows,
      drivers.length,
      trailers.length,
      lifecycle,
    );
    return {
      vehicles: this._vehicleItemsFor(user, vehicleRows, lifecycle),
      drivers,
      trailers,
      stats,
      stojaceList,
    };
  }

  // ── Phase 6.2 — Dyspozytor read-only fleet + stats ───────

  /**
   * Read-only fleet view + KPI stats + idle-vehicle highlight list for the
   * dyspozytor panel — mirrors `Code.gs:3676-3772` (`getDyspozytorFleet`).
   *
   *  1. Phase 11 / T3 — vehicles of the dyspozytor's TEAMS
   *     (`Vehicle.dispatchTeamId ∈ user.teamIds`; admin → all). A dyspozytor
   *     with NO team gets an EMPTY fleet (early return below), never "all" —
   *     explicit per the locked decision.
   *  2. Distinct `carrierIds` → drivers + trailers (read-only).
   *  3. `stats` from the SAME delegation-driven lifecycle classification the
   *     opiekun dashboard uses (`_buildDispatcherStats` +
   *     `computeVehicleLifecycle`), so the buckets stay identical across
   *     opiekun + dyspozytor + planista.
   *  4. `stojaceList` — one row per vehicle needing attention (`nieaktywna` OR
   *     `do_usuniecia`).
   */
  async getDyspozytorFleet(user: AuthUser): Promise<DyspozytorFleetResponse> {
    this._assertPanel(
      user,
      'panel.dyspozytor',
      'Brak uprawnień (wymaga konta dyspozytora)',
    );
    // scope: admin → every vehicle, anyone else → own teams
    // (Vehicle.dispatchTeamId ∈ teamIds; no team → `[]`, 0 rows) (docs/25 §0).
    // A dyspozytor with no team → empty fleet (no query). Admin keeps all.
    const teamIds = dispatcherTeamIds(user);
    if (user.role === 'dyspozytor' && teamIds.length === 0) {
      return this._emptyDispatcherFleet();
    }
    const vehicleRows = await this.vehicles.list({
      ...(user.role === 'admin' ? {} : { dispatchTeamIds: teamIds }),
      limit: 500,
    });
    const carrierIds = distinctCarrierIds(vehicleRows);
    const { drivers, trailers } = await this._loadCarrierDriversTrailers(
      carrierIds,
    );
    const lifecycle = await this._lifecycleBatch(vehicleRows);
    const { stats, stojaceList } = this._buildDispatcherStats(
      vehicleRows,
      drivers.length,
      trailers.length,
      lifecycle,
    );
    return {
      vehicles: this._vehicleItemsFor(user, vehicleRows, lifecycle),
      drivers,
      trailers,
      stats,
      stojaceList,
    };
  }

  // ── Phase 6 shared helpers ───────────────────────────────

  /**
   * The staff panels' vehicle rows (planista / dyspozytor) with the marks the
   * viewer may see: the slim row never carries a rate value, and the rate keys
   * of `pendingFields` reach only a viewer with `vehicles.rates.read` — the
   * planista and admin keep them, the dyspozytor does not (docs/36 decision
   * 15, docs/14 §6.4.2).
   */
  private _vehicleItemsFor(
    user: AuthUser,
    rows: VehicleRow[],
    lifecycle: Map<string, VehicleLifecycleInfo>,
  ): VehicleListItem[] {
    return rows.map((v) => hideVehiclePendingFrom(toVehicleListItem(v, lifecycle.get(v.id)), user));
  }

  /**
   * Panel capability gate (docs/25 §3 B3): `permission` is the panel right the
   * route already requires (`panel.planista` / `panel.dyspozytor`), held by the
   * panel's role and by `admin` — every read-only panel honours the admin
   * debug-fallback. Without it → 403 with the panel-specific message. Rows are
   * scoped after it, on the role, and fail closed for any other holder.
   */
  private _assertPanel(
    user: AuthUser,
    permission: Permission,
    message: string,
  ): void {
    if (!can(user, permission)) {
      throw new ForbiddenException(message);
    }
  }

  /**
   * Loads the read-only driver + trailer slim-lists for a carrier union.
   * Short-circuits to empty lists on an empty `carrierIds` set (no vehicles →
   * no carriers → no follow-up query; Postgres rejects `IN ()`). Both reads run
   * in parallel and reuse the FK-indexed `carrierIds` repo filter.
   */
  private async _loadCarrierDriversTrailers(
    carrierIds: string[],
  ): Promise<{ drivers: DriverListItem[]; trailers: TrailerListItem[] }> {
    if (carrierIds.length === 0) {
      return { drivers: [], trailers: [] };
    }
    const [driverRows, trailerRows] = await Promise.all([
      this.drivers.list({ carrierIds, limit: 500 }),
      this.trailers.list({ carrierIds, limit: 500 }),
    ]);
    return {
      drivers: driverRows.map(toDriverListItem),
      trailers: trailerRows.map(toTrailerListItem),
    };
  }

  /**
   * Dyspozytor/planista KPI stats + "needs attention" list, delegation-driven
   * lifecycle model. Each vehicle is bucketed by its precomputed
   * `computeVehicleLifecycle` status (from `lifecycle`, {@link lifecycleOf}):
   *   - `wylaczone`   — `Vehicle.active=false`.
   *   - `aktywne`     — active AND a non-terminal delegation exists.
   *   - `bezWyjazdu`  — active, no active delegation, no zjechał yet (no idle
   *                     clock — 2026-11-12).
   *   - `stojace`     — active, no active delegation, idle 0–14 calendar days.
   *   - `nieaktywne`  — …idle 15–28 calendar days.
   *   - `doUsuniecia` — …idle ≥29 calendar days.
   * Invariant: `aktywne + bezWyjazdu + stojace + nieaktywne + doUsuniecia +
   * wylaczone === liczbaAut`.
   *
   * `stojaceList` (repurposed) collects the vehicles that need attention —
   * those in `nieaktywna` OR `do_usuniecia` ({@link needsAttention}; a
   * `bez_wyjazdu` truck is not idle, so never listed) — each with its
   * `daysSinceReturn` and `status`. `plannerName` comes from the loaded planner
   * relation (else null); `carrierLogin` from the carrier relation.
   */
  private _buildDispatcherStats(
    vehicles: VehicleRow[],
    driverCount: number,
    trailerCount: number,
    lifecycle: Map<string, VehicleLifecycleInfo>,
  ): { stats: DyspozytorFleetStats; stojaceList: DyspozytorStojacyItem[] } {
    const counts = emptyLifecycleCounts();
    const stojaceList: DyspozytorStojacyItem[] = [];

    for (const v of vehicles) {
      const info = lifecycleOf(lifecycle, v);
      counts[info.status] += 1;
      if (needsAttention(info.status)) {
        stojaceList.push({
          plateNumber: v.plateNumber,
          sideNumber: v.sideNumber,
          carrierLogin: v.carrier?.login ?? '',
          status: info.status,
          // Always set for nieaktywna / do_usuniecia (the clock runs).
          daysSinceReturn: info.daysSinceReturn ?? 0,
          plannerName: v.planner?.name ?? null,
        });
      }
    }

    const stats: DyspozytorFleetStats = {
      liczbaAut: vehicles.length,
      aktywne: counts.aktywna,
      bezWyjazdu: counts.bez_wyjazdu,
      stojace: counts.stojaca,
      nieaktywne: counts.nieaktywna,
      doUsuniecia: counts.do_usuniecia,
      wylaczone: counts.wylaczona,
      liczbaKierowcow: driverCount,
      liczbaNaczep: trailerCount,
    };
    return { stats, stojaceList };
  }

  /**
   * Phase 11 — empty dyspozytor fleet for a dyspozytor with no team assigned.
   * An explicit empty payload (zeroed KPI strip, no rows) — the dyspozytor must
   * never fall through to "all vehicles" when they have no team.
   */
  private _emptyDispatcherFleet(): DyspozytorFleetResponse {
    return {
      vehicles: [],
      drivers: [],
      trailers: [],
      stats: EMPTY_DISPATCHER_STATS,
      stojaceList: [],
    };
  }
}

/** Zeroed dyspozytor/planista KPI strip (empty fleet). */
const EMPTY_DISPATCHER_STATS: DyspozytorFleetStats = {
  liczbaAut: 0,
  aktywne: 0,
  bezWyjazdu: 0,
  stojace: 0,
  nieaktywne: 0,
  doUsuniecia: 0,
  wylaczone: 0,
  liczbaKierowcow: 0,
  liczbaNaczep: 0,
};

// ─── Lifecycle bucketing (shared by every fleet aggregate) ──

/**
 * One count per lifecycle status. A `Record` over the status union is
 * exhaustive by type: a new status cannot be added without this map (and so
 * every aggregate) accounting for it — no `default:` branch can swallow it.
 */
type LifecycleCounts = Record<VehicleLifecycleStatus, number>;

function emptyLifecycleCounts(): LifecycleCounts {
  return {
    wylaczona: 0,
    aktywna: 0,
    bez_wyjazdu: 0,
    stojaca: 0,
    nieaktywna: 0,
    do_usuniecia: 0,
  };
}

/** Every vehicle lands in exactly one bucket → the sum is the vehicle count. */
function sumLifecycleCounts(counts: LifecycleCounts): number {
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}

/**
 * The batched lifecycle of `v`. The batch keys every requested id, so the
 * fallback never fires in practice; when it does, the vehicle is classified
 * with what is known — no delegation, no return: `wylaczona` when switched
 * off, else `bez_wyjazdu` (no idle clock). Never an invented `stojaca`.
 */
function lifecycleOf(
  lifecycle: ReadonlyMap<string, VehicleLifecycleInfo>,
  v: { id: string; active: boolean },
): VehicleLifecycleInfo {
  return (
    lifecycle.get(v.id) ??
    computeVehicleLifecycle(v, EMPTY_DELEGATION_STATUS, startOfBusinessTodayUtc())
  );
}

/**
 * The dyspozytor/planista «needs attention» rule: idle 15+ calendar days
 * (`nieaktywna` / `do_usuniecia`). A truck that never drove (`bez_wyjazdu`)
 * has no idle clock and is not listed.
 */
function needsAttention(status: VehicleLifecycleStatus): boolean {
  switch (status) {
    case 'nieaktywna':
    case 'do_usuniecia':
      return true;
    case 'wylaczona':
    case 'aktywna':
    case 'bez_wyjazdu':
    case 'stojaca':
      return false;
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

function toDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ─── Slim-list mappers (shared by /fleet/my, /planista, /dyspozytor) ──

function distinctCarrierIds(vehicles: VehicleRow[]): string[] {
  return [...new Set(vehicles.map((v) => v.carrierId))];
}

/**
 * Slim vehicle picker row + the Phase 6.4 additive (non-sensitive) field set
 * that feeds the planista/dyspozytor read-only detail modals
 * (docs/14-design-system.md §6.4.2). HARD EXCLUSION: never map the four rate
 * fields — the slim row carries no pricing (the rate KEYS of `pendingFields`
 * are filtered per viewer by `hideVehiclePendingFrom`, docs/36 decision 15). `gpsDevice` is the
 * mounted registry device (docs/31 stage 10) and the only carrier of its
 * number (the derived copy of the old vehicle column went in stage 12).
 * `lastDroveAt` is serialised to an ISO datetime (display-only — quirk #11).
 *
 * `lifecycle` carries the DERIVED `lifecycleStatus`/`daysSinceReturn` per-row
 * badge (computed by the caller's `_lifecycleBatch`). When omitted (defensive)
 * it falls back to the no-delegation classification from `active`
 * (`wylaczona` / `bez_wyjazdu`).
 */
function toVehicleListItem(
  v: VehicleRow,
  lifecycle?: VehicleLifecycleInfo,
): VehicleListItem {
  const lc =
    lifecycle ??
    computeVehicleLifecycle(v, EMPTY_DELEGATION_STATUS, startOfBusinessTodayUtc());
  return {
    id: v.id,
    plateNumber: v.plateNumber,
    active: v.active,
    type: v.type,
    sideNumber: v.sideNumber,
    euro: v.euro,
    certificateL: v.certificateL,
    gpsDevice: v.gpsDevice,
    fuelCard: v.fuelCard,
    agreement: v.agreement,
    adr: v.adr,
    adrClasses: v.adrClasses as VehicleListItem['adrClasses'],
    wasteAllowed: v.wasteAllowed,
    wasteCountries: v.wasteCountries as VehicleListItem['wasteCountries'],
    gb: v.gb,
    it: v.it,
    fr: v.fr,
    // Derived flags via the SHARED helpers (same source as VehiclesService.toDto).
    ...computeVehicleDerivedFlags(v),
    ...computeVehicleAssignmentFlag(v),
    lastDroveAt: v.lastDroveAt ? v.lastDroveAt.toISOString() : null,
    lifecycleStatus: lc.status,
    daysSinceReturn: lc.daysSinceReturn,
    notes: v.notes,
    // Phase 11 — dispatch Team with roster (additive, non-sensitive — no rates).
    dispatchTeam: v.dispatchTeam,
    // docs/36 §2 — the full marks; every caller passes the row through
    // `hideVehiclePendingFrom` (carrier → `[]`, decision 11; no
    // `vehicles.rates.read` → no rate keys, decision 15).
    pendingFields: v.pendingFields,
    // docs/37 decision 7 — from the FULL marks, so it survives the stripping.
    departureBlocked: blocksDeparture(v.pendingFields),
  };
}

/**
 * The carrier's `/fleet/my` row of a vehicle «czeka na przypisanie» (stage A,
 * user decision 3, 2026-11-13): `awaitingAssignment` only — `dispatchTeam` is
 * blanked so the payload does not tell him whether the planista or the team is
 * missing (the slim row has no planista). Rows of assigned vehicles unchanged.
 */
function hideAssignmentFromCarrier(item: VehicleListItem): VehicleListItem {
  return item.awaitingAssignment ? { ...item, dispatchTeam: null } : item;
}

/**
 * Slim driver picker row + the Phase 6.4 additive field set (§6.4.2).
 * EXCLUDED: `bankAccount` (financial-adjacent — kept out of the role panels).
 */
function toDriverListItem(d: DriverRow): DriverListItem {
  return {
    id: d.id,
    firstName: d.firstName,
    lastName: d.lastName,
    phone: d.phone,
    active: d.active,
    licenseExpiry: d.licenseExpiry ? toDateString(d.licenseExpiry) : null,
    phone2: d.phone2,
    email: d.email,
    idDocumentNumber: d.idDocumentNumber,
    nationality: d.nationality,
    languages: d.languages as DriverListItem['languages'],
    adr: d.adr,
    adrClasses: d.adrClasses as DriverListItem['adrClasses'],
    notes: d.notes,
    // docs/36 §2 — blanked for the carrier by `/fleet/my` (decision 11).
    pendingFields: d.pendingFields,
    // docs/37 decision 7 — from the FULL marks, so it survives the blanking.
    departureBlocked: blocksDeparture(d.pendingFields),
  };
}

/**
 * Slim trailer picker row + the Phase 6.4 additive field set (§6.4.2). No rate
 * fields exist on trailers, so nothing extra to exclude beyond the universal
 * rule. Dimension/capacity values are bare numbers (units live in the modal
 * labels per §6.4.2).
 */
function toTrailerListItem(t: TrailerRow): TrailerListItem {
  return {
    id: t.id,
    plateNumber: t.plateNumber,
    active: t.active,
    trailerTypeId: t.trailerTypeId,
    trailerTypeName: t.trailerType.name,
    belts: t.belts,
    beltsCount: t.beltsCount,
    mats: t.mats,
    matsCount: t.matsCount,
    beams: t.beams,
    beamsCount: t.beamsCount,
    innerLength: t.innerLength,
    innerWidth: t.innerWidth,
    innerHeight: t.innerHeight,
    capacity: t.capacity,
    sideClearance: t.sideClearance,
    liftingRoof: t.liftingRoof,
    slidingRoof: t.slidingRoof,
    edscha: t.edscha,
    palletBox: t.palletBox,
    certXl: t.certXl,
    // 2026-11-23 — «Jest, ważny» / «Jest, nieważny»; the carrier sees it too.
    certXlValid: t.certXlValid,
    multilock: t.multilock,
    notes: t.notes,
    // docs/36 §2 — blanked for the carrier by `/fleet/my` (decision 11).
    pendingFields: t.pendingFields,
    // docs/37 decision 7 — from the FULL marks, so it survives the blanking.
    departureBlocked: blocksDeparture(t.pendingFields),
  };
}
