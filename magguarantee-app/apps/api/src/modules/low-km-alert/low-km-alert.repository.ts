import { Injectable } from '@nestjs/common';

import { VehicleDayState } from '@magguarantee/database';
import type { Role } from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import { kmToNumber } from '../vehicles/vehicle-daily-km.repository';

/**
 * One `vehicle_daily_km` row that MAY be a low-km day: `drove`, `km` below
 * the threshold, no explanation, inside the window, on a live vehicle of a
 * live carrier. Whether it IS one (the guarantee-day check) is decided by the
 * service with the shared `isLowKmDay` (`low-km-alert.rules.ts`).
 */
export interface LowKmCandidateRow {
  vehicleId: string;
  /** `@db.Date` — UTC midnight of the calendar day. */
  date: Date;
  state: VehicleDayState;
  /** Fractional (DECIMAL(7,1), docs/34), converted to a number here. */
  km: number | null;
  explanation: string | null;
  vehicle: {
    plateNumber: string;
    sideNumber: string | null;
    /** The CURRENT planista (`Vehicle.plannerId`, docs/29) — `null` = none. */
    plannerId: string | null;
    /** `User.name` → `company` → login (the chain of the other digests). */
    carrierName: string;
  };
}

/** A planista's user row, as far as the digest needs it. */
export interface PlanistaMailbox {
  id: string;
  email: string;
  /** Display name — `User.name` → login. */
  name: string;
  role: Role;
  active: boolean;
}

/**
 * Postgres advisory-lock key of the run (`hashtext(...)`, the
 * transaction-scoped `pg_try_advisory_xact_lock`): two runs — two replicas, or
 * a run still going when the next tick fires — never overlap.
 */
export const LOW_KM_ALERT_LOCK_NAME = 'magguarantee:cron:low-km-alert';

/**
 * How long the lock transaction may stay open. The run is a handful of reads
 * and one enqueue per planista (seconds); the bound only makes sure a hung
 * run cannot pin a pooled connection forever.
 */
const LOCK_TX_TIMEOUT_MS = 10 * 60 * 1000;
/** How long to wait for a pooled connection to open the lock transaction. */
const LOCK_TX_MAX_WAIT_MS = 10 * 1000;

/**
 * Data access of the daily `low-km-alert` cron (docs/31 §5.4, docs/16
 * «Low-km alert»).
 *
 * Runs on the ROOT client (`this.prisma.client`): the cron is not an audited
 * request, there is no ambient transaction, and it writes nothing — no
 * stored dedup (the digest repeats daily until the days are explained).
 */
@Injectable()
export class LowKmAlertRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `body` while holding the run's transaction-scoped advisory lock.
   * Returns `false` (without running `body`) when another run holds it. The
   * lock lives in its own interactive transaction that does nothing else —
   * `body` works on the root client — and is released when that transaction
   * ends (commit, rollback, or the connection dying with the process).
   */
  async withRunLock(body: () => Promise<void>): Promise<boolean> {
    return this.prisma.client.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext(${LOW_KM_ALERT_LOCK_NAME})) AS locked`;
        if (rows[0]?.locked !== true) return false;
        await body();
        return true;
      },
      { maxWait: LOCK_TX_MAX_WAIT_MS, timeout: LOCK_TX_TIMEOUT_MS },
    );
  }

  /**
   * The candidate rows of `[from, toExclusive)`: `state = drove`,
   * `km < threshold` (SQL `<` never matches a NULL km), `explanation IS NULL`;
   * the vehicle not soft-deleted (`active = false` still counts — the day
   * happened) and its carrier not soft-deleted. ONE query, ordered by
   * (vehicle, date).
   */
  async findCandidateDays(
    window: { from: Date; toExclusive: Date },
    threshold: number,
  ): Promise<LowKmCandidateRow[]> {
    const rows = await this.prisma.client.vehicleDailyKm.findMany({
      where: {
        date: { gte: window.from, lt: window.toExclusive },
        state: VehicleDayState.drove,
        km: { lt: threshold },
        explanation: null,
        vehicle: { deletedAt: null, carrier: { deletedAt: null } },
      },
      select: {
        vehicleId: true,
        date: true,
        state: true,
        km: true,
        explanation: true,
        vehicle: {
          select: {
            plateNumber: true,
            sideNumber: true,
            plannerId: true,
            carrier: {
              select: { company: true, user: { select: { name: true, login: true } } },
            },
          },
        },
      },
      orderBy: [{ vehicleId: 'asc' }, { date: 'asc' }],
    });
    return rows.map((r) => ({
      vehicleId: r.vehicleId,
      date: r.date,
      state: r.state,
      km: kmToNumber(r.km),
      explanation: r.explanation,
      vehicle: {
        plateNumber: r.vehicle.plateNumber,
        sideNumber: r.vehicle.sideNumber,
        plannerId: r.vehicle.plannerId,
        carrierName:
          r.vehicle.carrier.user.name ?? r.vehicle.carrier.company ?? r.vehicle.carrier.user.login,
      },
    }));
  }

  /**
   * The users behind the given `plannerId`s that are NOT soft-deleted, with
   * what decides deliverability (role, `active`, address). Filtering is the
   * service's job so every skipped planista gets a WARN with its reason; a
   * soft-deleted (or vanished) one is simply absent from the map.
   */
  async findPlanistaMailboxes(ids: readonly string[]): Promise<Map<string, PlanistaMailbox>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.client.user.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
      select: { id: true, email: true, name: true, login: true, role: true, active: true },
    });
    return new Map(
      rows.map((u) => [
        u.id,
        { id: u.id, email: u.email, name: u.name ?? u.login, role: u.role, active: u.active },
      ]),
    );
  }
}
