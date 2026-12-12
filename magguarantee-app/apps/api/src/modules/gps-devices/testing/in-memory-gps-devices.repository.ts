// In-memory stand-in for `GpsDevicesRepository` — test support for the
// registry, the vehicle form's device link and the vehicles service specs.
//
// It reproduces what the database guarantees for `gps_devices` (docs/12
// «GpsDevice», docs/31 stages 9 and 15): the PARTIAL UNIQUE live number, the
// PARTIAL UNIQUE live ID (`gpsId`, case-sensitive, NULLs never collide) and
// the UNIQUE `vehicleId` (P2002 with `meta.target = ["number"]` / `["gpsId"]`
// / `["vehicleId"]` — on create and on `updateFields`), the CHECKs `uzywany ⇔ vehicleId`, «a deleted device is
// unmounted», trimmed / non-placeholder number, trimmed / non-blank / ≤ 64 ID
// (a CHECK violation throws a plain Error — a test that trips one has found a
// service bug), the conditional updates and soft-delete. `log` records every
// write in order (rollback-order assertions). No `jest` here: plain TS.

import type {
  AgreementScanLike,
  GpsDeviceCounts,
  GpsDeviceRef,
  GpsDeviceStatus,
} from '@magguarantee/shared';

import type {
  CreateGpsDeviceData,
  GpsDeviceFieldChanges,
  GpsDeviceRow,
  GpsMountTargetRow,
  GpsNotesChange,
  GpsStatusStamp,
  MountableVehicleRow,
  MountedGpsDeviceRow,
} from '../gps-devices.repository';

/** A vehicle as the fake knows it. */
export interface FakeGpsVehicle {
  id: string;
  plateNumber: string;
  sideNumber: string | null;
  active: boolean;
  deleted: boolean;
  carrier: { id: string; name: string; enabled: boolean };
  gpsScans: AgreementScanLike[];
}

/** A stored device (live or soft-deleted). */
export interface FakeGpsDevice {
  id: string;
  number: string;
  gpsId: string | null;
  status: GpsDeviceStatus;
  vehicleId: string | null;
  notes: string | null;
  statusChangedAt: Date;
  statusChangedById: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

const EPOCH = new Date('2026-11-01T08:00:00.000Z');

/** A P2002 shaped like Prisma's (`isPrismaUniqueViolation` reads `code` + `meta.target`). */
function uniqueViolation(target: string): Error {
  return Object.assign(new Error(`Unique constraint failed on the fields: (\`${target}\`)`), {
    code: 'P2002',
    meta: { target: [target] },
  });
}

export function fakeVehicle(overrides: Partial<FakeGpsVehicle> & { id: string }): FakeGpsVehicle {
  return {
    plateNumber: overrides.id.toUpperCase(),
    sideNumber: null,
    active: true,
    deleted: false,
    carrier: { id: 'c-1', name: 'Trans-Pol', enabled: true },
    gpsScans: [],
    ...overrides,
  };
}

export function fakeDevice(overrides: Partial<FakeGpsDevice> & { id: string; number: string }): FakeGpsDevice {
  return {
    gpsId: null,
    status: 'wolny',
    vehicleId: null,
    notes: null,
    statusChangedAt: EPOCH,
    statusChangedById: null,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    deletedAt: null,
    ...overrides,
  };
}

/** Same surface as `GpsDevicesRepository` (cast at the call site). */
export class InMemoryGpsDevicesRepository {
  readonly devices = new Map<string, FakeGpsDevice>();
  readonly vehicles = new Map<string, FakeGpsVehicle>();
  /** Users known by id → display name (for `statusChangedBy`). */
  readonly users = new Map<string, string>();
  /** Every write / lock, in order: `"<op>:<id>"`. */
  readonly log: string[] = [];
  private seq = 0;

  constructor(seed: { devices?: FakeGpsDevice[]; vehicles?: FakeGpsVehicle[] } = {}) {
    for (const d of seed.devices ?? []) this.devices.set(d.id, { ...d });
    for (const v of seed.vehicles ?? []) this.vehicles.set(v.id, { ...v });
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.log.push('tx');
    return fn();
  }

  // ── reads ──

  async list(filter: { q?: string; status?: GpsDeviceStatus }): Promise<GpsDeviceRow[]> {
    const q = filter.q?.toLowerCase();
    return this.live()
      .filter((d) => !filter.status || d.status === filter.status)
      .filter((d) => {
        if (!q) return true;
        const v = d.vehicleId ? this.vehicles.get(d.vehicleId) : undefined;
        return [d.number, d.gpsId, d.notes, v?.plateNumber, v?.sideNumber, v?.carrier.name].some(
          (s) => typeof s === 'string' && s.toLowerCase().includes(q),
        );
      })
      .sort((a, b) => a.number.localeCompare(b.number))
      .map((d) => this.row(d));
  }

  async countByStatus(): Promise<GpsDeviceCounts> {
    const out: GpsDeviceCounts = { uzywany: 0, wolny: 0, serwis: 0 };
    for (const d of this.live()) out[d.status] += 1;
    return out;
  }

  async findById(id: string): Promise<GpsDeviceRow | null> {
    const d = this.devices.get(id);
    return d && d.deletedAt === null ? this.row(d) : null;
  }

  async findByNumber(number: string): Promise<GpsDeviceRow | null> {
    const d = this.live().find((x) => x.number === number);
    return d ? this.row(d) : null;
  }

  /** Exact, case-sensitive — like the partial unique `GpsDevice_live_gps_id_key`. */
  async findByGpsId(gpsId: string): Promise<GpsDeviceRow | null> {
    const d = this.live().find((x) => x.gpsId === gpsId);
    return d ? this.row(d) : null;
  }

  async findMountTarget(vehicleId: string): Promise<GpsMountTargetRow | null> {
    const v = this.vehicles.get(vehicleId);
    if (!v || v.deleted) return null;
    return {
      id: v.id,
      plateNumber: v.plateNumber,
      sideNumber: v.sideNumber,
      active: v.active,
      carrierEnabled: v.carrier.enabled,
      device: this.deviceOf(v.id),
    };
  }

  async listMountableVehicles(filter: { q?: string; limit: number }): Promise<MountableVehicleRow[]> {
    const q = filter.q?.toLowerCase();
    return [...this.vehicles.values()]
      .filter((v) => !v.deleted && v.active && v.carrier.enabled && this.deviceOf(v.id) === null)
      .filter(
        (v) =>
          !q ||
          [v.plateNumber, v.sideNumber, v.carrier.name].some(
            (s) => typeof s === 'string' && s.toLowerCase().includes(q),
          ),
      )
      .sort((a, b) => a.plateNumber.localeCompare(b.plateNumber))
      .slice(0, filter.limit)
      .map((v) => ({
        id: v.id,
        plateNumber: v.plateNumber,
        sideNumber: v.sideNumber,
        carrier: { id: v.carrier.id, name: v.carrier.name },
        gpsScans: v.gpsScans,
      }));
  }

  /** Live `uzywany` devices in any vehicle (deleted ones too) of the carrier, number ↑. */
  async listMountedInCarrier(carrierId: string): Promise<MountedGpsDeviceRow[]> {
    const out: MountedGpsDeviceRow[] = [];
    for (const d of this.live()) {
      const v = d.vehicleId ? this.vehicles.get(d.vehicleId) : undefined;
      if (d.status !== 'uzywany' || !d.vehicleId || !v || v.carrier.id !== carrierId) continue;
      out.push({ id: d.id, number: d.number, vehicleId: d.vehicleId, plateNumber: v.plateNumber });
    }
    return out.sort((a, b) => a.number.localeCompare(b.number));
  }

  /** The live device mounted in a vehicle (the `Vehicle.gpsDevice` relation). */
  deviceOf(vehicleId: string): GpsDeviceRef | null {
    const d = this.live().find((x) => x.vehicleId === vehicleId);
    return d ? { id: d.id, number: d.number, gpsId: d.gpsId, status: d.status } : null;
  }

  // ── writes ──

  async lockVehicle(vehicleId: string): Promise<void> {
    this.log.push(`lock:${vehicleId}`);
  }

  async create(data: CreateGpsDeviceData): Promise<GpsDeviceRow> {
    if (this.live().some((d) => d.number === data.number)) throw uniqueViolation('number');
    if (data.gpsId !== null && this.live().some((d) => d.gpsId === data.gpsId)) {
      throw uniqueViolation('gpsId');
    }
    if (data.vehicleId && this.live().some((d) => d.vehicleId === data.vehicleId)) {
      throw uniqueViolation('vehicleId');
    }
    this.seq += 1;
    const device = fakeDevice({
      id: `gps-new-${this.seq}`,
      number: data.number,
      gpsId: data.gpsId,
      status: data.status,
      vehicleId: data.vehicleId,
      notes: data.notes,
      statusChangedAt: data.stamp.at,
      statusChangedById: data.stamp.byId,
      createdAt: data.stamp.at,
      updatedAt: data.stamp.at,
    });
    this.write(device);
    this.log.push(`create:${device.id}`);
    return this.row(device);
  }

  async updateFields(id: string, changes: GpsDeviceFieldChanges): Promise<boolean> {
    const d = this.liveById(id);
    if (!d) return false;
    const { number, gpsId } = changes;
    if (number !== undefined && this.live().some((x) => x.id !== id && x.number === number)) {
      throw uniqueViolation('number');
    }
    if (gpsId !== undefined && this.live().some((x) => x.id !== id && x.gpsId === gpsId)) {
      throw uniqueViolation('gpsId');
    }
    this.write({
      ...d,
      ...(number !== undefined ? { number } : {}),
      ...(gpsId !== undefined ? { gpsId } : {}),
      ...(changes.notes !== undefined ? { notes: changes.notes } : {}),
      updatedAt: new Date(),
    });
    this.log.push(`update:${id}`);
    return true;
  }

  async mountIfFree(id: string, vehicleId: string, stamp: GpsStatusStamp, notes: GpsNotesChange = undefined): Promise<boolean> {
    const d = this.liveById(id);
    if (!d || d.status !== 'wolny' || d.vehicleId !== null) return false;
    if (this.live().some((x) => x.vehicleId === vehicleId)) throw uniqueViolation('vehicleId');
    this.write({ ...this.stamped(d, 'uzywany', stamp, notes), vehicleId });
    this.log.push(`mount:${id}`);
    return true;
  }

  async unmountIfMounted(
    id: string,
    vehicleId: string,
    to: 'wolny' | 'serwis',
    stamp: GpsStatusStamp,
    notes: GpsNotesChange = undefined,
  ): Promise<boolean> {
    const d = this.liveById(id);
    if (!d || d.status !== 'uzywany' || d.vehicleId !== vehicleId) return false;
    this.write({ ...this.stamped(d, to, stamp, notes), vehicleId: null });
    this.log.push(`unmount:${id}`);
    return true;
  }

  async switchFreeStatus(
    id: string,
    from: 'wolny' | 'serwis',
    to: 'wolny' | 'serwis',
    stamp: GpsStatusStamp,
    notes: GpsNotesChange = undefined,
  ): Promise<boolean> {
    const d = this.liveById(id);
    if (!d || d.status !== from || d.vehicleId !== null) return false;
    this.write(this.stamped(d, to, stamp, notes));
    this.log.push(`status:${id}:${to}`);
    return true;
  }

  async releaseByVehicle(vehicleId: string, stamp: GpsStatusStamp): Promise<GpsDeviceRef | null> {
    const d = this.live().find((x) => x.vehicleId === vehicleId);
    if (!d) return null;
    const ok = await this.unmountIfMounted(d.id, vehicleId, 'wolny', stamp);
    return ok ? { id: d.id, number: d.number, gpsId: d.gpsId, status: 'wolny' } : null;
  }

  async softDeleteIfUnmounted(id: string): Promise<boolean> {
    const d = this.liveById(id);
    if (!d || d.status === 'uzywany' || d.vehicleId !== null) return false;
    this.write({ ...d, deletedAt: new Date() });
    this.log.push(`softDelete:${id}`);
    return true;
  }

  async hardDelete(id: string): Promise<void> {
    this.devices.delete(id);
    this.log.push(`hardDelete:${id}`);
  }

  async restoreFree(id: string, previous: GpsStatusStamp): Promise<void> {
    const d = this.liveById(id);
    if (!d) return;
    this.write({
      ...d,
      status: 'wolny',
      vehicleId: null,
      statusChangedAt: previous.at,
      statusChangedById: previous.byId,
    });
    this.log.push(`restore:${id}`);
  }

  // ── internals ──

  private live(): FakeGpsDevice[] {
    return [...this.devices.values()].filter((d) => d.deletedAt === null);
  }

  private liveById(id: string): FakeGpsDevice | null {
    const d = this.devices.get(id);
    return d && d.deletedAt === null ? d : null;
  }

  private stamped(
    d: FakeGpsDevice,
    status: GpsDeviceStatus,
    stamp: GpsStatusStamp,
    notes: GpsNotesChange,
  ): FakeGpsDevice {
    return {
      ...d,
      status,
      statusChangedAt: stamp.at,
      statusChangedById: stamp.byId,
      updatedAt: stamp.at,
      ...(notes !== undefined ? { notes } : {}),
    };
  }

  /** Stores a row after checking the one-row CHECKs of `gps_devices`. */
  private write(d: FakeGpsDevice): void {
    if ((d.status === 'uzywany') !== (d.vehicleId !== null)) {
      throw new Error(`CHECK gps_device_uzywany_iff_vehicle violated by ${d.id}`);
    }
    if (d.deletedAt !== null && d.vehicleId !== null) {
      throw new Error(`CHECK gps_device_deleted_unmounted violated by ${d.id}`);
    }
    if (d.number === '' || d.number !== d.number.trim() || d.number === 'UNKNOWN') {
      throw new Error(`CHECK on gps_devices.number violated by ${d.id}`);
    }
    if (d.gpsId !== null && (d.gpsId === '' || d.gpsId !== d.gpsId.trim() || [...d.gpsId].length > 64)) {
      throw new Error(`CHECK on gps_devices.gpsId violated by ${d.id}`);
    }
    this.devices.set(d.id, d);
  }

  private row(d: FakeGpsDevice): GpsDeviceRow {
    const v = d.vehicleId ? this.vehicles.get(d.vehicleId) : undefined;
    const by = d.statusChangedById;
    return {
      id: d.id,
      number: d.number,
      gpsId: d.gpsId,
      status: d.status,
      vehicleId: d.vehicleId,
      notes: d.notes,
      statusChangedAt: d.statusChangedAt,
      statusChangedById: by,
      statusChangedBy: by ? { id: by, name: this.users.get(by) ?? by } : null,
      vehicle: d.vehicleId
        ? {
            id: d.vehicleId,
            plateNumber: v?.plateNumber ?? d.vehicleId,
            sideNumber: v?.sideNumber ?? null,
            active: v?.active ?? true,
            carrier: v ? { id: v.carrier.id, name: v.carrier.name } : { id: 'c-?', name: '?' },
            gpsScans: v?.gpsScans ?? [],
          }
        : null,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    };
  }
}
