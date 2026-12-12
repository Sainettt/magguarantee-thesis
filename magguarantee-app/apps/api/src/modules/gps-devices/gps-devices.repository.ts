import { Injectable } from '@nestjs/common';

import {
  VehicleAttachmentCategory as PrismaVehicleAttachmentCategory,
  type Prisma,
} from '@magguarantee/database';
import type {
  AgreementScanLike,
  GpsDeviceCounts,
  GpsDeviceRef,
  GpsDeviceStatus,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import {
  ENABLED_CARRIER_WHERE,
  ENABLED_VEHICLE_WHERE,
} from '../vehicles/vehicle-enabled.where';

/** Who and when changed a device's status (`statusChangedAt` / `statusChangedById`). */
export interface GpsStatusStamp {
  at: Date;
  /** `null` = «system». */
  byId: string | null;
}

/** The vehicle a device is mounted in, with its live umowa GPS scans. */
export interface GpsDeviceVehicleRow {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
  active: boolean;
  carrier: { id: string; name: string };
  /** Live `gps` attachments of the vehicle, any status. */
  gpsScans: AgreementScanLike[];
}

/** One live registry device. */
export interface GpsDeviceRow {
  id: string;
  number: string;
  /** «ID urządzenia»; `null` = none yet. */
  gpsId: string | null;
  status: GpsDeviceStatus;
  vehicleId: string | null;
  notes: string | null;
  statusChangedAt: Date;
  statusChangedById: string | null;
  statusChangedBy: { id: string; name: string } | null;
  vehicle: GpsDeviceVehicleRow | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A vehicle as the mount checks need it (`null` from the finder = missing or soft-deleted). */
export interface GpsMountTargetRow {
  id: string;
  plateNumber: string;
  /** `Vehicle.sideNumber` — for the error's `extensions.vehicle` (docs/32). */
  sideNumber: string | null;
  /** `Vehicle.active`. */
  active: boolean;
  /** The carrier is live and `aktywny` (`Carrier.user.active`). */
  carrierEnabled: boolean;
  /** The device mounted in it now, if any. */
  device: GpsDeviceRef | null;
}

/** A vehicle offered by the mount dialog. */
export interface MountableVehicleRow {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
  carrier: { id: string; name: string };
  gpsScans: AgreementScanLike[];
}

/** A device `uzywany` in a vehicle, with the vehicle's plate (the carrier soft-delete release). */
export interface MountedGpsDeviceRow {
  id: string;
  number: string;
  vehicleId: string;
  plateNumber: string;
}

/** Fields of a new device row. */
export interface CreateGpsDeviceData {
  number: string;
  /** Trimmed 1..64 (`GpsDeviceGpsIdSchema`) or `null` (the vehicle form's auto-create). Never `''`. */
  gpsId: string | null;
  status: GpsDeviceStatus;
  vehicleId: string | null;
  notes: string | null;
  stamp: GpsStatusStamp;
}

/**
 * Optional note written together with a transition: `undefined` = leave it,
 * `null` = clear, a string = replace.
 */
export type GpsNotesChange = string | null | undefined;

/**
 * The editable fields of `PATCH /gps-devices/:id`; an absent key is left
 * alone. `number` (admin rename, `gps_devices.rename`) and `gpsId` have no
 * `null` — a number always exists, a set ID is never cleared.
 */
export interface GpsDeviceFieldChanges {
  number?: string;
  gpsId?: string;
  notes?: string | null;
}

/** `User.name` → login. */
function personName(u: { login: string; name: string | null }): string {
  return u.name ?? u.login;
}

/** Carrier display name: user name → firma → login (like the Kontrola refs). */
function carrierName(c: {
  company: string | null;
  user: { login: string; name: string | null };
}): string {
  return c.user.name ?? c.company ?? c.user.login;
}

/** Live umowa GPS scans of a vehicle (nested reads bypass the soft-delete extension). */
const GPS_SCANS_SELECT = {
  where: { category: PrismaVehicleAttachmentCategory.gps, deletedAt: null },
  select: { category: true, status: true, expiresAt: true, deletedAt: true },
} as const;

const CARRIER_SELECT = {
  select: {
    id: true,
    company: true,
    user: { select: { login: true, name: true } },
  },
} as const;

const DEVICE_INCLUDE = {
  statusChangedBy: { select: { id: true, login: true, name: true } },
  vehicle: {
    select: {
      id: true,
      plateNumber: true,
      sideNumber: true,
      active: true,
      carrier: CARRIER_SELECT,
      attachments: GPS_SCANS_SELECT,
    },
  },
} as const;

type DevicePrismaRow = Prisma.GpsDeviceGetPayload<{ include: typeof DEVICE_INCLUDE }>;

/**
 * DB access of the GPS device registry «Urządzenia GPS» (docs/31 §6; docs/12
 * «GpsDevice»). Every write runs on `prisma.tx` — inside the `@Audit`
 * transaction of the registry routes, inside `transaction()` for the vehicle
 * form (multipart, `manualTransaction`).
 *
 * The DB keeps the one-row invariants (CHECK `uzywany ⇔ vehicleId`, a deleted
 * device is unmounted, number trimmed / not the placeholder, ID trimmed / not
 * blank / ≤ 64, PARTIAL UNIQUE live number and live ID, UNIQUE `vehicleId`); the transitions are guarded here by
 * CONDITIONAL updates (`updateMany` with the expected state in the `WHERE`,
 * `count` tells whether it still held) so a concurrent change is detected,
 * never overwritten. `GpsDevice` is in `SOFT_DELETE_MODELS`: top-level reads
 * see live rows only, `deleteMany` soft-deletes.
 *
 * The device is the only home of its number: the stage-10 dual-write into the
 * old vehicle column ended with the column (docs/31 stage 12). An admin may
 * change it (`updateFields`, 2026-11-06); a delegation keeps the number it was
 * planned with as text (`gpsDeviceNumberAtDeparture`, no FK) — never rewritten.
 */
@Injectable()
export class GpsDevicesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in ONE DB transaction that every repository call inside it joins
   * (`PrismaService.inTransaction`). Used by the multipart vehicle create /
   * update (`@Audit({ manualTransaction: true })`): the vehicle row and its
   * device link commit together. Inside an ambient transaction `fn` joins it.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.prisma.inTransaction(fn);
  }

  // ── Reads ────────────────────────────────────────────────

  /**
   * Live devices, number ↑; `q` (number, ID, note, plate, side number,
   * carrier — case-insensitive substring) / `status` narrow (see
   * `GpsDeviceListQuerySchema`).
   */
  async list(filter: { q?: string; status?: GpsDeviceStatus }): Promise<GpsDeviceRow[]> {
    const where: Prisma.GpsDeviceWhereInput = {};
    if (filter.status) where.status = filter.status;
    if (filter.q) {
      const contains = { contains: filter.q, mode: 'insensitive' as const };
      where.OR = [
        { number: contains },
        { gpsId: contains },
        { notes: contains },
        { vehicle: { plateNumber: contains } },
        { vehicle: { sideNumber: contains } },
        { vehicle: { carrier: { user: { name: contains } } } },
        { vehicle: { carrier: { company: contains } } },
      ];
    }
    const rows = await this.prisma.tx.gpsDevice.findMany({
      where,
      include: DEVICE_INCLUDE,
      orderBy: { number: 'asc' },
    });
    return rows.map((r) => this.flatten(r));
  }

  /** Live devices per status (the whole registry). One grouped query. */
  async countByStatus(): Promise<GpsDeviceCounts> {
    // `groupBy` is not intercepted by the soft-delete extension — explicit filter.
    const groups = await this.prisma.tx.gpsDevice.groupBy({
      by: ['status'],
      where: { deletedAt: null },
      _count: { _all: true },
    });
    const out: GpsDeviceCounts = { uzywany: 0, wolny: 0, serwis: 0 };
    for (const g of groups) out[g.status] = g._count._all;
    return out;
  }

  async findById(id: string): Promise<GpsDeviceRow | null> {
    const row = await this.prisma.tx.gpsDevice.findFirst({
      where: { id },
      include: DEVICE_INCLUDE,
    });
    return row ? this.flatten(row) : null;
  }

  /** The LIVE device with this (already trimmed) number, if any. */
  async findByNumber(number: string): Promise<GpsDeviceRow | null> {
    const row = await this.prisma.tx.gpsDevice.findFirst({
      where: { number },
      include: DEVICE_INCLUDE,
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * Every LIVE device `uzywany` in a vehicle — number + vehicle id, one query
   * (the Frame import, docs/34 decisions 2, 14). The caller compares numbers
   * without case and spaces in memory (`normalizeFleetNumber`), which
   * {@link findByNumber} (exact) cannot. A device in a soft-deleted vehicle
   * cannot be `uzywany` (the vehicle delete releases it) — no extra filter.
   */
  async listMountedNumbers(): Promise<Array<{ number: string; vehicleId: string }>> {
    const rows = await this.prisma.tx.gpsDevice.findMany({
      where: { status: 'uzywany', vehicleId: { not: null } },
      select: { number: true, vehicleId: true },
    });
    // CHECK `uzywany ⇔ vehicleId` — the guard only narrows the type.
    return rows.flatMap((r) => (r.vehicleId === null ? [] : [{ number: r.number, vehicleId: r.vehicleId }]));
  }

  /**
   * The LIVE device holding this (already trimmed) ID «ID urządzenia», if any.
   * Exact and case-sensitive — the semantics of the partial unique
   * `GpsDevice_live_gps_id_key` ('abc' and 'ABC' are two IDs).
   */
  async findByGpsId(gpsId: string): Promise<GpsDeviceRow | null> {
    const row = await this.prisma.tx.gpsDevice.findFirst({
      where: { gpsId },
      include: DEVICE_INCLUDE,
    });
    return row ? this.flatten(row) : null;
  }

  /**
   * Live devices `uzywany` in ANY vehicle of `carrierId`, number ↑ — the
   * carrier soft-delete release (docs/31 §3 п. 28). The soft-delete extension
   * filters only the top-level `GpsDevice.deletedAt`, never the nested
   * `vehicle` relation filter, so the fleet the carrier cascade has just
   * soft-deleted in this transaction is still matched (and so is a vehicle
   * deleted earlier — no device may stay in a deleted carrier's fleet).
   */
  async listMountedInCarrier(carrierId: string): Promise<MountedGpsDeviceRow[]> {
    const rows = await this.prisma.tx.gpsDevice.findMany({
      where: { status: 'uzywany', vehicle: { carrierId } },
      select: {
        id: true,
        number: true,
        vehicleId: true,
        vehicle: { select: { plateNumber: true } },
      },
      orderBy: { number: 'asc' },
    });
    const out: MountedGpsDeviceRow[] = [];
    for (const r of rows) {
      // CHECK `uzywany ⇔ vehicleId` — the guard only narrows the types.
      if (r.vehicleId === null || r.vehicle === null) continue;
      out.push({ id: r.id, number: r.number, vehicleId: r.vehicleId, plateNumber: r.vehicle.plateNumber });
    }
    return out;
  }

  /**
   * The vehicle a device is about to be mounted in. `null` when it does not
   * exist or is soft-deleted (top-level read → the extension filters it).
   */
  async findMountTarget(vehicleId: string): Promise<GpsMountTargetRow | null> {
    const row = await this.prisma.tx.vehicle.findFirst({
      where: { id: vehicleId },
      select: {
        id: true,
        plateNumber: true,
        sideNumber: true,
        active: true,
        carrier: { select: { deletedAt: true, user: { select: { active: true } } } },
        gpsDevice: { select: { id: true, number: true, gpsId: true, status: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      plateNumber: row.plateNumber,
      sideNumber: row.sideNumber,
      active: row.active,
      carrierEnabled: row.carrier.deletedAt === null && row.carrier.user.active,
      device: row.gpsDevice ?? null,
    };
  }

  /**
   * Vehicles a device may be mounted in: «włączone» (live, `active`, carrier
   * live and `aktywny` — `ENABLED_VEHICLE_WHERE`) and without a device; plate
   * ↑, at most `limit`. `q` — plate, side number, carrier name / firma.
   */
  async listMountableVehicles(filter: { q?: string; limit: number }): Promise<MountableVehicleRow[]> {
    const where: Prisma.VehicleWhereInput = {
      ...ENABLED_VEHICLE_WHERE,
      carrier: ENABLED_CARRIER_WHERE,
      gpsDevice: { is: null },
    };
    if (filter.q) {
      const contains = { contains: filter.q, mode: 'insensitive' as const };
      where.OR = [
        { plateNumber: contains },
        { sideNumber: contains },
        { carrier: { user: { name: contains } } },
        { carrier: { company: contains } },
      ];
    }
    const rows = await this.prisma.tx.vehicle.findMany({
      where,
      select: {
        id: true,
        plateNumber: true,
        sideNumber: true,
        carrier: CARRIER_SELECT,
        attachments: GPS_SCANS_SELECT,
      },
      orderBy: { plateNumber: 'asc' },
      take: filter.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      plateNumber: r.plateNumber,
      sideNumber: r.sideNumber,
      carrier: { id: r.carrier.id, name: carrierName(r.carrier) },
      gpsScans: r.attachments,
    }));
  }

  // ── Writes ───────────────────────────────────────────────

  /**
   * `SELECT … FOR UPDATE` on the vehicle row (soft-deleted rows lock too).
   * Must run inside a transaction: a mount / unmount and a concurrent vehicle
   * edit or soft-delete then serialise, so a device never ends up `uzywany` in
   * a just-deleted vehicle and the dual-written number never goes stale.
   */
  async lockVehicle(vehicleId: string): Promise<void> {
    await this.prisma.tx.$queryRaw`
      SELECT "id" FROM "vehicles" WHERE "id" = ${vehicleId}::uuid FOR UPDATE`;
  }

  /**
   * Inserts a device. A duplicate live number / ID / vehicle surfaces as P2002
   * (`["number"]` / `["gpsId"]` / `["vehicleId"]`).
   */
  async create(data: CreateGpsDeviceData): Promise<GpsDeviceRow> {
    const row = await this.prisma.tx.gpsDevice.create({
      data: {
        number: data.number,
        gpsId: data.gpsId,
        status: data.status,
        vehicleId: data.vehicleId,
        notes: data.notes,
        statusChangedAt: data.stamp.at,
        statusChangedById: data.stamp.byId,
      },
      include: DEVICE_INCLUDE,
    });
    return this.flatten(row);
  }

  /**
   * The editable fields (number, ID, note) — never the status, no stamp;
   * absent keys untouched. `false` when the device is gone (deleted
   * meanwhile). A number / ID a live device already holds surfaces as P2002
   * `["number"]` / `["gpsId"]`.
   */
  async updateFields(id: string, changes: GpsDeviceFieldChanges): Promise<boolean> {
    const data: Prisma.GpsDeviceUpdateManyMutationInput = {};
    if (changes.number !== undefined) data.number = changes.number;
    if (changes.gpsId !== undefined) data.gpsId = changes.gpsId;
    if (changes.notes !== undefined) data.notes = changes.notes;
    const res = await this.prisma.tx.gpsDevice.updateMany({ where: { id }, data });
    return res.count > 0;
  }

  /**
   * `wolny` → `uzywany` in `vehicleId`, only if the device is still free.
   * `false` = it changed meanwhile. P2002 `["vehicleId"]` = the vehicle got a
   * device meanwhile.
   */
  async mountIfFree(
    id: string,
    vehicleId: string,
    stamp: GpsStatusStamp,
    notes: GpsNotesChange = undefined,
  ): Promise<boolean> {
    const res = await this.prisma.tx.gpsDevice.updateMany({
      where: { id, status: 'wolny', vehicleId: null },
      data: {
        status: 'uzywany',
        vehicleId,
        statusChangedAt: stamp.at,
        statusChangedById: stamp.byId,
        ...(notes !== undefined ? { notes } : {}),
      },
    });
    return res.count > 0;
  }

  /** `uzywany` in `vehicleId` → `to`, unlinked; `false` = it is not mounted there any more. */
  async unmountIfMounted(
    id: string,
    vehicleId: string,
    to: 'wolny' | 'serwis',
    stamp: GpsStatusStamp,
    notes: GpsNotesChange = undefined,
  ): Promise<boolean> {
    const res = await this.prisma.tx.gpsDevice.updateMany({
      where: { id, status: 'uzywany', vehicleId },
      data: {
        status: to,
        vehicleId: null,
        statusChangedAt: stamp.at,
        statusChangedById: stamp.byId,
        ...(notes !== undefined ? { notes } : {}),
      },
    });
    return res.count > 0;
  }

  /** `from` → `to` between the two unmounted states; `false` = not in `from` any more. */
  async switchFreeStatus(
    id: string,
    from: 'wolny' | 'serwis',
    to: 'wolny' | 'serwis',
    stamp: GpsStatusStamp,
    notes: GpsNotesChange = undefined,
  ): Promise<boolean> {
    const res = await this.prisma.tx.gpsDevice.updateMany({
      where: { id, status: from, vehicleId: null },
      data: {
        status: to,
        statusChangedAt: stamp.at,
        statusChangedById: stamp.byId,
        ...(notes !== undefined ? { notes } : {}),
      },
    });
    return res.count > 0;
  }

  /**
   * Releases the device mounted in `vehicleId` (if any) to `wolny` — the
   * vehicle form's «clear / replace» and the vehicle soft-delete (docs/31 §3
   * п. 28; the carrier soft-delete goes device by device through
   * `listMountedInCarrier` + `unmountIfMounted`). Returns the released device,
   * `null` when there was none.
   */
  async releaseByVehicle(vehicleId: string, stamp: GpsStatusStamp): Promise<GpsDeviceRef | null> {
    const device = await this.prisma.tx.gpsDevice.findFirst({
      where: { vehicleId },
      select: { id: true, number: true, gpsId: true, status: true },
    });
    if (!device) return null;
    const released = await this.unmountIfMounted(device.id, vehicleId, 'wolny', stamp);
    return released
      ? { id: device.id, number: device.number, gpsId: device.gpsId, status: 'wolny' }
      : null;
  }

  /** Soft-deletes an UNMOUNTED device (`wolny` / `serwis`); `false` = mounted or gone. */
  async softDeleteIfUnmounted(id: string): Promise<boolean> {
    const res = await this.prisma.tx.gpsDevice.deleteMany({
      where: { id, status: { in: ['wolny', 'serwis'] }, vehicleId: null },
    });
    return res.count > 0;
  }

  /**
   * PHYSICALLY removes a device — only the rollback of a failed vehicle create
   * that created it in the same request (the vehicle row is hard-deleted next,
   * and `gps_devices.vehicleId` is `ON DELETE RESTRICT`). Escape hatch of the
   * soft-delete extension; runs on the root client.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.tx.gpsDevice.deleteMany({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.GpsDeviceDeleteManyArgs);
  }

  /**
   * Puts a device mounted by a failed vehicle create back exactly as it was:
   * `wolny`, unlinked, with its previous status stamp.
   */
  async restoreFree(id: string, previous: GpsStatusStamp): Promise<void> {
    await this.prisma.tx.gpsDevice.updateMany({
      where: { id },
      data: {
        status: 'wolny',
        vehicleId: null,
        statusChangedAt: previous.at,
        statusChangedById: previous.byId,
      },
    });
  }

  // ── helpers ──────────────────────────────────────────────

  private flatten(r: DevicePrismaRow): GpsDeviceRow {
    return {
      id: r.id,
      number: r.number,
      gpsId: r.gpsId,
      status: r.status,
      vehicleId: r.vehicleId,
      notes: r.notes,
      statusChangedAt: r.statusChangedAt,
      statusChangedById: r.statusChangedById,
      statusChangedBy: r.statusChangedBy
        ? { id: r.statusChangedBy.id, name: personName(r.statusChangedBy) }
        : null,
      vehicle: r.vehicle
        ? {
            id: r.vehicle.id,
            plateNumber: r.vehicle.plateNumber,
            sideNumber: r.vehicle.sideNumber,
            active: r.vehicle.active,
            carrier: { id: r.vehicle.carrier.id, name: carrierName(r.vehicle.carrier) },
            gpsScans: r.vehicle.attachments,
          }
        : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
