import { Injectable } from '@nestjs/common';

import { VehicleAttachmentCategory as PrismaVehicleAttachmentCategory } from '@magguarantee/database';
import type {
  AgreementScanLike,
  GpsDeviceLike,
  KontrolaCarrierInput,
  KontrolaPersonRef,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import {
  ENABLED_CARRIER_WHERE,
  ENABLED_VEHICLE_WHERE,
} from '../vehicles/vehicle-enabled.where';

/** The caller's scope: an opiekun's carriers, or everything (admin). */
export interface KontrolaScope {
  opiekunId?: string;
}

/**
 * One «włączony» vehicle of the scope as the Kontrola aggregate needs it,
 * before the delegation state is joined in by the service. `attachments` are
 * the LIVE porozumienie scans in any status (A3). A2 reads only the device
 * since 2026-11-20 (docs/37 decision 8), so the umowa GPS scans are no longer
 * loaded. Since 2026-11-12 neither `createdAt` nor `agreementSince` / the scan
 * approval stamps date any clock (the idle clock and the A5 watchdog count
 * from the first zjazd), so they are not read.
 */
export interface KontrolaVehicleRow {
  id: string;
  carrierId: string;
  plateNumber: string;
  sideNumber: string | null;
  active: boolean;
  deleted: boolean;
  planner: KontrolaPersonRef | null;
  agreement: boolean | null;
  /** The mounted registry device (docs/31 stage 10) — A2 reads its status. */
  gpsDevice: GpsDeviceLike | null;
  /** Live porozumienie (`agreement`) scans, any status — A3. */
  attachments: AgreementScanLike[];
}

/** `User.name` → login: the display name of a staff user. */
function personRef(u: { id: string; login: string; name: string | null }): KontrolaPersonRef {
  return { id: u.id, name: u.name ?? u.login };
}

/**
 * Reads of `GET /opiekun/kontrola` (docs/31 §4) that no other repository
 * already has: the scope's carriers, its «włączone» vehicles with their
 * documents, and the global «km data filled through» date of the week. The
 * delegation state (`VehicleDelegationStatusRepository`) and the week's
 * km-board marks (`VehicleDailyKmRepository.listForWeek` — the board's own
 * read) come from the vehicles module.
 *
 * Every method is ONE query regardless of the number of carriers / vehicles
 * (the nested relations are batched by Prisma into one `IN` query each).
 * Runs on `prisma.tx` — a GET has no ambient transaction, so it is the root
 * client.
 */
@Injectable()
export class KontrolaRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every live carrier of the scope, aktywny or not (the aggregator drops the
   * inactive ones; the service needs them to tell «not yours» from «inactive»
   * for the `carrier` filter). The soft-delete extension excludes deleted ones.
   */
  async listCarriers(scope: KontrolaScope): Promise<KontrolaCarrierInput[]> {
    const rows = await this.prisma.tx.carrier.findMany({
      where: scope.opiekunId !== undefined ? { opiekunId: scope.opiekunId } : {},
      select: {
        id: true,
        company: true,
        deletedAt: true,
        user: { select: { login: true, name: true, active: true } },
        opiekun: { select: { id: true, login: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      login: r.user.login,
      name: r.user.name ?? r.company ?? r.user.login,
      active: r.user.active,
      deleted: r.deletedAt !== null,
      opiekun: r.opiekun ? personRef(r.opiekun) : null,
    }));
  }

  /**
   * The scope's «włączone» vehicles (`ENABLED_VEHICLE_WHERE` — switched on,
   * live, carrier live and aktywny) with their mounted device (A2) and live
   * porozumienie scans (A3). One query + two batched relation reads (planner, attachments);
   * nested reads bypass the soft-delete extension, so the scans' `deletedAt`
   * filter is explicit.
   */
  async listVehicles(scope: KontrolaScope): Promise<KontrolaVehicleRow[]> {
    const rows = await this.prisma.tx.vehicle.findMany({
      where: {
        ...ENABLED_VEHICLE_WHERE,
        carrier: {
          ...ENABLED_CARRIER_WHERE,
          ...(scope.opiekunId !== undefined ? { opiekunId: scope.opiekunId } : {}),
        },
      },
      select: {
        id: true,
        carrierId: true,
        plateNumber: true,
        sideNumber: true,
        active: true,
        deletedAt: true,
        agreement: true,
        // A soft-deleted device is never mounted (CHECK) — no filter needed.
        gpsDevice: { select: { status: true } },
        planner: { select: { id: true, login: true, name: true } },
        attachments: {
          // A3 only — A2 is the device alone (docs/37 decision 8).
          where: {
            category: PrismaVehicleAttachmentCategory.agreement,
            deletedAt: null,
          },
          select: {
            category: true,
            status: true,
            expiresAt: true,
            // `effectiveDocument`'s tie-break (newest upload) — not a clock.
            createdAt: true,
            deletedAt: true,
          },
        },
      },
      orderBy: { plateNumber: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      carrierId: r.carrierId,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber,
      active: r.active,
      deleted: r.deletedAt !== null,
      planner: r.planner ? personRef(r.planner) : null,
      agreement: r.agreement,
      gpsDevice: r.gpsDevice ?? null,
      attachments: r.attachments.map((a) => ({
        category: a.category,
        status: a.status,
        expiresAt: a.expiresAt,
        createdAt: a.createdAt,
        deletedAt: a.deletedAt,
      })),
    }));
  }

  /**
   * «Wolne urządzenia» (A2 footer, docs/31 §6.3): live `wolny` devices of the
   * WHOLE registry — devices are myfloat property, so the count is neither
   * scoped to the opiekun nor narrowed by the view filters. One count (the
   * soft-delete extension adds `deletedAt IS NULL`).
   */
  async countFreeGpsDevices(): Promise<number> {
    return this.prisma.tx.gpsDevice.count({ where: { status: 'wolny' } });
  }

  /**
   * The latest date of `[start, endExclusive)` with at least one km-board mark
   * (any state) on a live vehicle — the «data filled through» signal of the
   * week (docs/14 §20.4, §20.13). GLOBAL on purpose, not per scope: the
   * weryfikator fills the whole fleet, so «he has not filled the week yet» is
   * a fact about the board, and an opiekun whose vehicles had no marks must not
   * read it as «week not filled». `null` = no mark in the week. One aggregate.
   */
  async latestKmDateInWeek(start: Date, endExclusive: Date): Promise<Date | null> {
    const res = await this.prisma.tx.vehicleDailyKm.aggregate({
      where: {
        date: { gte: start, lt: endExclusive },
        vehicle: { deletedAt: null },
      },
      _max: { date: true },
    });
    return res._max.date ?? null;
  }
}
