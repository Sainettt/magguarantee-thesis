import { Injectable } from '@nestjs/common';

import {
  DelegationCancelReason as PrismaDelegationCancelReason,
  DelegationStatus as PrismaDelegationStatus,
} from '@magguarantee/database';

import { PrismaService } from '../prisma/prisma.service';

/**
 * A `zgloszony` wyjazd that MAY be stale: not deleted, never restored,
 * planned departure already in the past. Whether it IS stale is decided in
 * TypeScript by the shared `isStaleZgloszony` (Polish working days — not SQL).
 */
export interface StaleCandidateRow {
  id: string;
  vehicleId: string;
  carrierId: string;
  /** `Delegation.plannerId` — the planista of the wyjazd (docs/29 R5). */
  plannerId: string | null;
  /** Planned departure — true UTC (docs/19 #16). */
  departureAt: Date;
  departureCountry: string;
  departurePostalCode: string;
  driverNameSnapshot: string | null;
  plateNumber: string;
  sideNumber: string | null;
  /** `User.name` → `company` → login (the chain of the other digests). */
  carrierName: string;
}

/**
 * Data access of the daily `delegation-stale-cancel` cron (docs/33 §4.1).
 *
 * Reads run on the ROOT client — the cron is not an audited request. The
 * cancel itself runs in {@link inTransaction} (one transaction per wyjazd,
 * ambient for the `AuditWriter`), so the status change and its
 * `system.cancelStaleDelegation` audit row commit together.
 */
@Injectable()
export class DelegationStaleCancelRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The candidates — `status = zgloszony`, `restoredAt IS NULL`, not deleted,
   * `departureAt < now` (served by `@@index([status, departureAt])`), oldest
   * first. Vehicle and carrier are read even when soft-deleted: a hanging
   * wyjazd of a removed vehicle is still cancelled.
   */
  async findCandidates(now: Date): Promise<StaleCandidateRow[]> {
    const rows = await this.prisma.client.delegation.findMany({
      where: {
        status: PrismaDelegationStatus.zgloszony,
        restoredAt: null,
        deletedAt: null,
        departureAt: { lt: now },
      },
      select: {
        id: true,
        vehicleId: true,
        carrierId: true,
        plannerId: true,
        departureAt: true,
        departureCountry: true,
        departurePostalCode: true,
        driverNameSnapshot: true,
        vehicle: { select: { plateNumber: true, sideNumber: true } },
        carrier: {
          select: { company: true, user: { select: { name: true, login: true } } },
        },
      },
      orderBy: [{ departureAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      vehicleId: r.vehicleId,
      carrierId: r.carrierId,
      plannerId: r.plannerId,
      departureAt: r.departureAt,
      departureCountry: r.departureCountry,
      departurePostalCode: r.departurePostalCode,
      driverNameSnapshot: r.driverNameSnapshot,
      plateNumber: r.vehicle.plateNumber,
      sideNumber: r.vehicle.sideNumber,
      carrierName: r.carrier.user.name ?? r.carrier.company ?? r.carrier.user.login,
    }));
  }

  /**
   * `key → value` of the requested `app_config` rows that exist — the docs/33
   * §4.9 thresholds (`delegation_stale_grace_working_days`).
   */
  async findAppConfigValues(keys: readonly string[]): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    const rows = await this.prisma.client.appConfig.findMany({
      where: { key: { in: [...keys] } },
      select: { key: true, value: true },
    });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  /**
   * Runs `fn` in ONE transaction that is the ambient `prisma.tx` (and the
   * `AuditWriter` target) for everything inside it, with a `system` actor.
   */
  async inTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.prisma.inTransaction(fn);
  }

  /**
   * The auto-cancel write — a CONDITIONAL update on `prisma.tx`: only a row
   * that is STILL `zgloszony`, never restored and not deleted becomes
   * `anulowany` with the system stamp (`cancelledById = NULL`,
   * `cancelReason = auto_stale`; docs/33 decisions 18–19). `false` when it
   * matched nothing — the carrier / admin cancelled it, eksport marked it
   * `gotowy`, or another run got there first: the caller skips silently.
   */
  async cancelIfStillZgloszony(id: string, cancelledAt: Date): Promise<boolean> {
    const res = await this.prisma.tx.delegation.updateMany({
      where: {
        id,
        status: PrismaDelegationStatus.zgloszony,
        restoredAt: null,
        deletedAt: null,
      },
      data: {
        status: PrismaDelegationStatus.anulowany,
        cancelledAt,
        cancelledById: null,
        cancelReason: PrismaDelegationCancelReason.auto_stale,
      },
    });
    return res.count > 0;
  }
}
