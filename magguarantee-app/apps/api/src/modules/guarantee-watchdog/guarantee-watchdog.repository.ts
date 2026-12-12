import { Injectable } from '@nestjs/common';

import {
  DelegationStatus as PrismaDelegationStatus,
  GuaranteeAnchorSource as PrismaAnchorSource,
  GuaranteeEpisodeState as PrismaEpisodeState,
  GuaranteeResolveReason as PrismaResolveReason,
  VehicleAttachmentCategory as PrismaVehicleAttachmentCategory,
} from '@magguarantee/database';
import {
  isAgreementEffective,
  type ActiveDelegationStatus,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';

/** A carrier not soft-deleted (not archived) — explicit on nested filters. */
const LIVE_CARRIER = { deletedAt: null } as const;

/**
 * Delegation statuses that count as an ACTIVE outing — the same "≤1 active per
 * vehicle" set the delegations module uses. The watchdog reads the vehicle's
 * active outing from this set; whether it silences the counter (`ok_active`)
 * depends on its status and planned day (docs/33 §4.3). `anulowany` and
 * `zjechal` are terminal and excluded (plan §1).
 */
export const ACTIVE_DELEGATION_STATUSES: readonly PrismaDelegationStatus[] = [
  PrismaDelegationStatus.zgloszony,
  PrismaDelegationStatus.gotowy,
  PrismaDelegationStatus.w_trasie,
];

/**
 * The vehicle's active outing as the watchdog reads it (docs/33 §4.3): id,
 * status and the PLANNED departure — `Delegation.departureAt`, a TRUE-UTC
 * instant (docs/19 #16).
 */
export interface WatchdogActiveDelegation {
  id: string;
  status: ActiveDelegationStatus;
  departureAt: Date;
}

/** Narrows a Prisma status to the active subset, `null` for a terminal one. */
function activeStatusOf(
  status: PrismaDelegationStatus,
): ActiveDelegationStatus | null {
  switch (status) {
    case PrismaDelegationStatus.zgloszony:
    case PrismaDelegationStatus.gotowy:
    case PrismaDelegationStatus.w_trasie:
      return status;
    default:
      return null;
  }
}

/**
 * THE active outing of one vehicle, from its live active delegation rows.
 * "≤ 1 active per vehicle" is enforced at create time (409), not by the
 * database, so on anomalous data the pick is the one that silences the
 * counter most readily — `w_trasie`, else the earliest planned departure —
 * matching the old "any active outing silences" reading as closely as the new
 * rule allows. Terminal statuses are ignored; no row → `null`.
 */
export function pickWatchdogDelegation(
  rows: readonly { id: string; status: PrismaDelegationStatus; departureAt: Date }[],
): WatchdogActiveDelegation | null {
  let pick: WatchdogActiveDelegation | null = null;
  for (const row of rows) {
    const status = activeStatusOf(row.status);
    if (status === null) continue;
    const candidate = { id: row.id, status, departureAt: row.departureAt };
    if (pick === null || ranksBefore(candidate, pick)) pick = candidate;
  }
  return pick;
}

function ranksBefore(
  a: WatchdogActiveDelegation,
  b: WatchdogActiveDelegation,
): boolean {
  const aOnRoute = a.status === PrismaDelegationStatus.w_trasie;
  const bOnRoute = b.status === PrismaDelegationStatus.w_trasie;
  if (aOnRoute !== bOnRoute) return aOnRoute;
  return a.departureAt.getTime() < b.departureAt.getTime();
}

/**
 * One in-scope guaranteed vehicle plus everything the state computation needs.
 * This ONE row shape feeds both the cron and the `/guarantee-compliance`
 * endpoints — the service is the single source of truth (plan §1).
 */
export interface WatchdogVehicleScopeRow {
  vehicleId: string;
  plateNumber: string;
  sideNumber: string | null;
  // No `agreementSince` / porozumienie scans on the row since 2026-11-12: they
  // decide the SCOPE (`isAgreementEffective`, in the query below) but no
  // longer date anything — the counter starts at the first `zjechał`.
  /**
   * The vehicle's live (non-deleted) zgloszony / gotowy / w_trasie delegation
   * ({@link pickWatchdogDelegation}), or `null`. Fed to the engine as is: it
   * silences the counter only when `w_trasie` or planned within the deadline
   * (docs/33 §4.3); otherwise the board reports it as `lateDelegation`.
   */
  activeDelegation: WatchdogActiveDelegation | null;
  /**
   * Full `actualReturnAt` of the latest zjechał delegation — the counter's only
   * anchor — or `null` (never returned → no counter, `inactive`). NOT a
   * date-only value: a Warsaw wall-clock LABELLED UTC (docs/19 #16). The row
   * carries the raw value; the service reduces it with `startOfWallClockDayUtc`
   * (its raw UTC date part) before the engine, so the process time zone never
   * shifts a return typed at 23:00–23:59 CET / 22:00–23:59 CEST onto the next
   * day (UWAGI #31, `GuaranteeWatchdogService._runEngine`).
   */
  lastReturnAt: Date | null;
  carrier: {
    id: string;
    name: string;
    opiekunId: string | null;
    /** Carrier login-user id — resolves the carrier-facing recipient email. */
    userId: string;
  };
}

/** Flat row shape for an idle-episode journal row. */
export interface GuaranteeEpisodeRow {
  id: string;
  vehicleId: string;
  carrierId: string;
  anchorAt: Date;
  anchorSource: PrismaAnchorSource;
  deadlineAt: Date;
  state: PrismaEpisodeState;
  reminder3SentAt: Date | null;
  reminder1SentAt: Date | null;
  violationSentAt: Date | null;
  violatedAt: Date | null;
  resolvedAt: Date | null;
  resolvedByDelegationId: string | null;
  resolvedDaysLeft: number | null;
  resolvedReason: PrismaResolveReason | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Vehicle/carrier identity joined onto an episode for the archive list. */
export interface GuaranteeEpisodeListRow extends GuaranteeEpisodeRow {
  plateNumber: string | null;
  sideNumber: string | null;
  carrierName: string | null;
}

/** Fields set when creating a fresh idle-episode row. */
export interface CreateGuaranteeEpisodeData {
  vehicleId: string;
  carrierId: string;
  anchorAt: Date;
  anchorSource: PrismaAnchorSource;
  deadlineAt: Date;
  state: PrismaEpisodeState;
  reminder3SentAt?: Date | null;
  reminder1SentAt?: Date | null;
  violationSentAt?: Date | null;
  violatedAt?: Date | null;
}

/** The per-episode "mail sent" dedup stamps. */
export const EPISODE_STAMP_FIELDS = [
  'reminder3SentAt',
  'reminder1SentAt',
  'violationSentAt',
] as const;
export type EpisodeStampField = (typeof EPISODE_STAMP_FIELDS)[number];

/** `{ <field>: value }` with a literal key, so Prisma's input types accept it. */
function stampPatch(
  field: EpisodeStampField,
  value: Date | null,
): Pick<UpdateGuaranteeEpisodeData, EpisodeStampField> {
  switch (field) {
    case 'reminder3SentAt':
      return { reminder3SentAt: value };
    case 'reminder1SentAt':
      return { reminder1SentAt: value };
    case 'violationSentAt':
      return { violationSentAt: value };
  }
}

/** Partial patch for an existing episode row (escalation / flags / resolve). */
export interface UpdateGuaranteeEpisodeData {
  state?: PrismaEpisodeState;
  anchorAt?: Date;
  anchorSource?: PrismaAnchorSource;
  deadlineAt?: Date;
  reminder3SentAt?: Date | null;
  reminder1SentAt?: Date | null;
  violationSentAt?: Date | null;
  violatedAt?: Date | null;
  resolvedAt?: Date | null;
  resolvedByDelegationId?: string | null;
  resolvedDaysLeft?: number | null;
  resolvedReason?: PrismaResolveReason | null;
}

/**
 * Read/write repository for the Guarantee Watchdog. Owns every Prisma call for
 * the module (service + controller never touch Prisma directly). Runs off the
 * root client for the cron path (`this.prisma.client`) — the cron is not an
 * audited request, and the hooks read/write outside the ambient audit tx.
 */
@Injectable()
export class GuaranteeWatchdogRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * SCOPE QUERY (plan §1; docs/31 §4.5, 2026-11-04). Every alive vehicle of an
   * alive carrier that is «na porozumieniu», plus its active outing (id,
   * status, planned departure — docs/33 §4.3) and last-return date. The live
   * porozumienie scans are read only to decide the scope; they are not on the
   * row (2026-11-12 — nothing dates the counter from them any more). This
   * single query feeds BOTH the cron and the board endpoints.
   *
   * «Na porozumieniu» is decided in TypeScript by the shared predicate
   * `isAgreementEffective` (flag + approved live `agreement` scan; an expired
   * approved scan counts) — the rule lives once, not in SQL. The SQL only
   * narrows: `agreement = true` (a necessary half of the predicate that keeps
   * the read small; NULL is false → the equality excludes it),
   * `active = true`, `deletedAt IS NULL`, and the carrier not soft-deleted
   * (`carrier.deletedAt IS NULL` — the soft-delete extension already injects
   * the vehicle's own `deletedAt: null`, but the carrier relation needs it
   * explicit). The scans and the active outings ride the same `findMany` as
   * nested relation reads (Prisma batches each into one `IN` query — no N+1);
   * nested reads bypass the soft-delete extension, so their `deletedAt: null`
   * is explicit (until docs/33 stage 3a the outings lacked it, and a
   * soft-deleted active wyjazd silenced the counter). The latest zjechał
   * return is one grouped query over the vehicles that passed.
   *
   * Runs on the ROOT client (`this.prisma.client`): the cron and read endpoints
   * are not audited requests, so there is no ambient tx to enrol into.
   */
  async findGuaranteedVehiclesInScope(): Promise<WatchdogVehicleScopeRow[]> {
    const candidates = await this.prisma.client.vehicle.findMany({
      where: {
        agreement: true,
        active: true,
        deletedAt: null,
        carrier: { deletedAt: null },
      },
      select: {
        id: true,
        plateNumber: true,
        sideNumber: true,
        agreement: true,
        // Scope only (`isAgreementEffective` below) — no approval stamps needed.
        attachments: {
          where: {
            category: PrismaVehicleAttachmentCategory.agreement,
            deletedAt: null,
          },
          select: {
            category: true,
            status: true,
            expiresAt: true,
            deletedAt: true,
          },
        },
        carrier: {
          select: {
            id: true,
            opiekunId: true,
            userId: true,
            user: { select: { name: true, login: true } },
          },
        },
        delegations: {
          where: {
            status: { in: [...ACTIVE_DELEGATION_STATUSES] },
            deletedAt: null,
          },
          select: { id: true, status: true, departureAt: true },
        },
      },
      orderBy: { plateNumber: 'asc' },
    });
    const rows = candidates.filter((r) =>
      isAgreementEffective({ agreement: r.agreement, attachments: r.attachments }),
    );

    // The latest zjechał return per vehicle — one grouped query over all in-scope
    // vehicles, then mapped back. Avoids an N+1 nested `orderBy+take:1`.
    const vehicleIds = rows.map((r) => r.id);
    const lastReturns = await this._latestZjechalReturnByVehicle(vehicleIds);

    return rows.map((r) => ({
      vehicleId: r.id,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber ?? null,
      activeDelegation: pickWatchdogDelegation(r.delegations),
      lastReturnAt: lastReturns.get(r.id) ?? null,
      carrier: {
        id: r.carrier.id,
        name: r.carrier.user.name ?? r.carrier.user.login,
        opiekunId: r.carrier.opiekunId ?? null,
        userId: r.carrier.userId,
      },
    }));
  }

  /**
   * `max(actualReturnAt)` of each vehicle's zjechał, non-deleted delegations.
   * `groupBy` with a `_max` aggregate — one query for the whole scope. Empty
   * map entry (vehicle never returned) is simply absent from the result.
   */
  private async _latestZjechalReturnByVehicle(
    vehicleIds: string[],
  ): Promise<Map<string, Date>> {
    if (vehicleIds.length === 0) return new Map();
    const groups = await this.prisma.client.delegation.groupBy({
      by: ['vehicleId'],
      where: {
        vehicleId: { in: vehicleIds },
        status: PrismaDelegationStatus.zjechal,
        deletedAt: null,
        actualReturnAt: { not: null },
      },
      _max: { actualReturnAt: true },
    });
    const map = new Map<string, Date>();
    for (const g of groups) {
      if (g._max.actualReturnAt) map.set(g.vehicleId, g._max.actualReturnAt);
    }
    return map;
  }

  /**
   * Of `vehicleIds`, the ones still ALIVE: `active = true`, not soft-deleted
   * (the extension injects `deletedAt: null` on this top-level read; explicit
   * here for the reader), carrier not soft-deleted. The cron's out-of-scope
   * pass uses it to tell why an open episode's vehicle left the scope: alive ⇒
   * no longer «na porozumieniu» (`agreement_off`), otherwise
   * `vehicle_inactive`. A vehicle that no longer exists is simply absent. One
   * query.
   */
  async findLiveVehicleIds(vehicleIds: string[]): Promise<Set<string>> {
    if (vehicleIds.length === 0) return new Set();
    const rows = await this.prisma.client.vehicle.findMany({
      where: {
        id: { in: vehicleIds },
        active: true,
        deletedAt: null,
        carrier: { deletedAt: null },
      },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  // ── Episode journal ──────────────────────────────────────

  /** The single OPEN (non-resolved) episode for a vehicle, or `null`. */
  async findOpenEpisodeByVehicle(
    vehicleId: string,
  ): Promise<GuaranteeEpisodeRow | null> {
    const row = await this.prisma.client.guaranteeIdleEpisode.findFirst({
      where: { vehicleId, state: { not: PrismaEpisodeState.resolved } },
    });
    return row ? this._flatten(row) : null;
  }

  /** All OPEN episodes across the whole scope, keyed by vehicleId. */
  async findOpenEpisodes(): Promise<Map<string, GuaranteeEpisodeRow>> {
    const rows = await this.prisma.client.guaranteeIdleEpisode.findMany({
      where: { state: { not: PrismaEpisodeState.resolved } },
    });
    const map = new Map<string, GuaranteeEpisodeRow>();
    for (const r of rows) map.set(r.vehicleId, this._flatten(r));
    return map;
  }

  /**
   * The most recent episode (open OR resolved) for a vehicle at a GIVEN anchor.
   * Used to copy the reminder/violation sent-flags on reopen-after-anulowany so
   * a resolved cycle's already-sent reminders are not re-sent (plan §2/§5).
   */
  async findLatestEpisodeForAnchor(
    vehicleId: string,
    anchorAt: Date,
  ): Promise<GuaranteeEpisodeRow | null> {
    const row = await this.prisma.client.guaranteeIdleEpisode.findFirst({
      where: { vehicleId, anchorAt },
      orderBy: { createdAt: 'desc' },
    });
    return row ? this._flatten(row) : null;
  }

  async createEpisode(
    data: CreateGuaranteeEpisodeData,
  ): Promise<GuaranteeEpisodeRow> {
    const row = await this.prisma.client.guaranteeIdleEpisode.create({
      data: {
        vehicleId: data.vehicleId,
        carrierId: data.carrierId,
        anchorAt: data.anchorAt,
        anchorSource: data.anchorSource,
        deadlineAt: data.deadlineAt,
        state: data.state,
        reminder3SentAt: data.reminder3SentAt ?? null,
        reminder1SentAt: data.reminder1SentAt ?? null,
        violationSentAt: data.violationSentAt ?? null,
        violatedAt: data.violatedAt ?? null,
      },
    });
    return this._flatten(row);
  }

  async updateEpisode(
    id: string,
    data: UpdateGuaranteeEpisodeData,
  ): Promise<GuaranteeEpisodeRow> {
    const row = await this.prisma.client.guaranteeIdleEpisode.update({
      where: { id },
      data,
    });
    return this._flatten(row);
  }

  /**
   * Compare-and-clear of one "mail sent" stamp: sets `field` back to NULL only
   * while it still holds `stampedAt` — the value this run claimed. A stamp a
   * LATER run wrote (after a successful re-send) is left alone. Returns whether
   * a row was cleared. Used to release a claim when the reminder / digest mail
   * could not be enqueued or failed permanently in the queue.
   */
  async clearEpisodeStampIfUnchanged(
    id: string,
    field: EpisodeStampField,
    stampedAt: Date,
  ): Promise<boolean> {
    const res = await this.prisma.client.guaranteeIdleEpisode.updateMany({
      where: { id, ...stampPatch(field, stampedAt) },
      data: stampPatch(field, null),
    });
    return res.count > 0;
  }

  /**
   * Archive list (`GET /guarantee-episodes` + `/me`). Newest first,
   * cursor-paginated on `id`. `opiekunScopeId` restricts to episodes whose
   * carrier is supervised by the opiekun (`carrier.opiekunId`);
   * `carrierUserScopeId` restricts to episodes whose carrier is owned by that
   * login-user (`carrier.userId`) — the carrier `/me` scope. Both omit for admin
   * (all). The two scopes are mutually exclusive by construction (the service
   * passes exactly one, derived from the JWT).
   */
  async listEpisodes(filters: {
    carrierId?: string;
    vehicleId?: string;
    state?: PrismaEpisodeState;
    opiekunScopeId?: string;
    carrierUserScopeId?: string;
    cursor?: string;
    limit: number;
  }): Promise<GuaranteeEpisodeListRow[]> {
    const where: Record<string, unknown> = {};
    if (filters.carrierId) where.carrierId = filters.carrierId;
    if (filters.vehicleId) where.vehicleId = filters.vehicleId;
    if (filters.state) where.state = filters.state;
    // docs/39 §5 — an archived carrier leaves the watchdog, its episode list
    // included. `GuaranteeIdleEpisode` is not a soft-delete model and the
    // nested `carrier` filter bypasses the extension, so the carrier's
    // `deletedAt` is explicit (the wnioski / wyjazdy lists keep theirs).
    where.carrier = {
      ...LIVE_CARRIER,
      ...(filters.opiekunScopeId ? { opiekunId: filters.opiekunScopeId } : {}),
      ...(filters.carrierUserScopeId ? { userId: filters.carrierUserScopeId } : {}),
    };

    const rows = await this.prisma.client.guaranteeIdleEpisode.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: filters.limit + 1,
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
      include: {
        vehicle: { select: { plateNumber: true, sideNumber: true } },
        carrier: {
          select: { user: { select: { name: true, login: true } } },
        },
      },
    });

    return rows.map((r) => ({
      ...this._flatten(r),
      plateNumber: r.vehicle?.plateNumber ?? null,
      sideNumber: r.vehicle?.sideNumber ?? null,
      carrierName: r.carrier?.user.name ?? r.carrier?.user.login ?? null,
    }));
  }

  // ── Recipient resolution ─────────────────────────────────

  /**
   * Carrier-facing recipient email — resolved EXACTLY as carrier-submitted /
   * delegation-announced do: the carrier's LOGIN-USER email (`Carrier.user.email`
   * via `User.id = userId`), NOT `ordersEmail`.
   */
  async findUserEmail(userId: string): Promise<string | null> {
    const user = await this.prisma.client.user.findFirst({
      where: { id: userId },
      select: { email: true },
    });
    return user?.email ?? null;
  }

  /** Opiekun recipient — personal `User.email` + display name (NOT a group). */
  async findOpiekunRecipient(
    opiekunId: string,
  ): Promise<{ email: string; name: string } | null> {
    const user = await this.prisma.client.user.findFirst({
      where: { id: opiekunId, deletedAt: null },
      select: { email: true, name: true, login: true },
    });
    if (!user?.email) return null;
    return { email: user.email, name: user.name ?? user.login };
  }

  private _flatten(row: {
    id: string;
    vehicleId: string;
    carrierId: string;
    anchorAt: Date;
    anchorSource: PrismaAnchorSource;
    deadlineAt: Date;
    state: PrismaEpisodeState;
    reminder3SentAt: Date | null;
    reminder1SentAt: Date | null;
    violationSentAt: Date | null;
    violatedAt: Date | null;
    resolvedAt: Date | null;
    resolvedByDelegationId: string | null;
    resolvedDaysLeft: number | null;
    resolvedReason: PrismaResolveReason | null;
    createdAt: Date;
    updatedAt: Date;
  }): GuaranteeEpisodeRow {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      carrierId: row.carrierId,
      anchorAt: row.anchorAt,
      anchorSource: row.anchorSource,
      deadlineAt: row.deadlineAt,
      state: row.state,
      reminder3SentAt: row.reminder3SentAt,
      reminder1SentAt: row.reminder1SentAt,
      violationSentAt: row.violationSentAt,
      violatedAt: row.violatedAt,
      resolvedAt: row.resolvedAt,
      resolvedByDelegationId: row.resolvedByDelegationId,
      resolvedDaysLeft: row.resolvedDaysLeft,
      resolvedReason: row.resolvedReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
