import { Injectable, Logger, type HttpException } from '@nestjs/common';

import { GPS_DEVICE_ERROR, type GpsDeviceRef } from '@magguarantee/shared';

import {
  gpsDeviceError,
  gpsErrorVehicleRef,
  gpsUniqueViolation,
  type GpsErrorVehicleRef,
} from './gps-devices.errors';
import { toGpsDeviceRef } from './gps-devices.mapper';
import {
  GpsDevicesRepository,
  type GpsDeviceRow,
  type GpsStatusStamp,
  type MountedGpsDeviceRow,
} from './gps-devices.repository';

/** A free registry device the vehicle form will mount, with the stamp a rollback restores. */
interface FreeDevice {
  id: string;
  number: string;
  previous: GpsStatusStamp;
}

/**
 * What a vehicle create / update does with the GPS device (docs/31 §3 п. 19,
 * §6.2), decided BEFORE any write by {@link VehicleGpsLinkService.plan}:
 *   - `unchanged` — the number was not sent, or it is the mounted one;
 *   - `clear`     — the number was cleared: the mounted device → `wolny`;
 *   - `mount`     — a known `wolny` device is mounted (the previous one, if
 *                   any, → `wolny`);
 *   - `create`    — an unknown number: a new device `uzywany` (the previous
 *                   one, if any, → `wolny`).
 * `deviceAfter` — the vehicle has a device once the plan is applied (the
 * create-time «device ⇒ approved umowa GPS» rule and the PATCH guard against
 * removing the last umowa read it; a PATCH otherwise asks
 * {@link linksNewDevice}).
 */
export type GpsLinkPlan =
  | { kind: 'unchanged'; deviceAfter: boolean }
  | { kind: 'clear'; release: GpsDeviceRef; deviceAfter: false }
  | { kind: 'mount'; device: FreeDevice; release: GpsDeviceRef | null; deviceAfter: true }
  | { kind: 'create'; number: string; release: GpsDeviceRef | null; deviceAfter: true };

/**
 * The plan links a device OTHER than the one mounted now (`mount` / `create`).
 * Re-sending the mounted number is `unchanged`, a clear links nothing. This is
 * the umowa GPS trigger of a vehicle PATCH (user decision 2026-11-18, docs/36
 * §3 p. 14): imported vehicles keep their number without the scan.
 */
export function linksNewDevice(plan: GpsLinkPlan): boolean {
  return plan.kind === 'mount' || plan.kind === 'create';
}

/** What {@link VehicleGpsLinkService.apply} did — enough to undo it and to audit it. */
export interface AppliedGpsLink {
  changed: boolean;
  /** The device taken off the vehicle (→ `wolny`). */
  released: GpsDeviceRef | null;
  /** A pre-existing `wolny` device mounted now (a rollback restores it). */
  mounted: FreeDevice | null;
  /** A device created now (a rollback deletes it). */
  created: { id: string; number: string } | null;
}

const NOTHING_APPLIED: AppliedGpsLink = {
  changed: false,
  released: null,
  mounted: null,
  created: null,
};

/**
 * The vehicle side of the registry: links the device NUMBER of the vehicle
 * form to `GpsDevice` rows (docs/31 §3 п. 19, 28; §6.2). The registry is the
 * only home of the number (the stage-10 dual-write into the old vehicle
 * column ended with the column, stage 12).
 *
 * Rules of the form (docs/14 §20.9.3; §3 «Уточнения этапа 0»):
 *   - a known `wolny` number → mounted;
 *   - an unknown number → a new device `uzywany` («trafi do rejestru», no ID);
 *   - an unknown number that equals a live device's ID «ID urządzenia» → 409
 *     `GPS_DEVICE_NUMBER_IS_GPS_ID` (never a device whose number is someone's
 *     ID; docs/31 stage 16, docs/14 §20.9 stage-13 note B — the web blocks it
 *     too). A NUMBER match always wins over an ID match;
 *   - a number `uzywany` in ANOTHER vehicle → 409 `GPS_DEVICE_MOUNTED_ELSEWHERE`
 *     (re-linking goes through the registry: «Zdejmij» first);
 *   - a number in `serwis` → 409 `GPS_DEVICE_IN_SERVICE`;
 *   - cleared / replaced → the previous device returns to `wolny`;
 *   - the number already mounted → no-op.
 * Unlike the registry's mount, the form does not require the vehicle to be
 * «włączony»: an opiekun may correct the number of a wyłączona vehicle, which
 * keeps its device anyway (п. 28).
 *
 * // scope: none of its own — the caller (`VehiclesService`) has already
 * // scoped the vehicle (`fleet.write` + `@OpiekunOwns` / carrier check); the
 * // devices are myfloat property, looked up across the whole registry.
 */
@Injectable()
export class VehicleGpsLinkService {
  private readonly logger = new Logger(VehicleGpsLinkService.name);

  constructor(private readonly repo: GpsDevicesRepository) {}

  /** One DB transaction for the vehicle row and its device link (`PrismaService.inTransaction`). */
  transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.repo.transaction(fn);
  }

  /**
   * Decides the link before any write. `current` — the device mounted in the
   * vehicle now (`null` on create); `requested` — `undefined` = not sent,
   * `null` = clear, a string = the trimmed number. Throws the 409s above.
   */
  async plan(current: GpsDeviceRef | null, requested: string | null | undefined): Promise<GpsLinkPlan> {
    if (requested === undefined) return { kind: 'unchanged', deviceAfter: current !== null };
    if (requested === null) {
      return current
        ? { kind: 'clear', release: current, deviceAfter: false }
        : { kind: 'unchanged', deviceAfter: false };
    }
    if (current !== null && current.number === requested) {
      return { kind: 'unchanged', deviceAfter: true };
    }
    const found = await this.repo.findByNumber(requested);
    if (!found) {
      await this._refuseGpsIdAsNumber(requested);
      return { kind: 'create', number: requested, release: current, deviceAfter: true };
    }
    if (found.status === 'wolny') {
      return { kind: 'mount', device: freeDeviceOf(found), release: current, deviceAfter: true };
    }
    throw this._unavailable(found);
  }

  /**
   * Applies a plan to the vehicle — inside the caller's transaction (the
   * vehicle row is written in the same one). Locks the vehicle row, releases
   * the previous device, mounts / creates the new one (conditional writes; a
   * concurrent change → the 409 of the state found). `actorId` stamps every
   * status change.
   */
  async apply(
    vehicle: GpsErrorVehicleRef,
    plan: GpsLinkPlan,
    actorId: string | null,
  ): Promise<AppliedGpsLink> {
    if (plan.kind === 'unchanged') return NOTHING_APPLIED;
    await this.repo.lockVehicle(vehicle.id);
    const stamp: GpsStatusStamp = { at: new Date(), byId: actorId };
    const released = plan.release ? await this.repo.releaseByVehicle(vehicle.id, stamp) : null;
    const applied: AppliedGpsLink = { changed: true, released, mounted: null, created: null };

    if (plan.kind === 'mount') {
      await this._mountFree(plan.device, vehicle, stamp);
      applied.mounted = plan.device;
    } else if (plan.kind === 'create') {
      applied.created = await this._createMounted(plan.number, vehicle, stamp);
    }
    return applied;
  }

  /**
   * Undoes an {@link apply} of a vehicle CREATE whose later step failed —
   * BEFORE the vehicle row is hard-deleted (`gps_devices.vehicleId` is `ON
   * DELETE RESTRICT`): a device created in the request is removed, a mounted
   * pre-existing one returns to `wolny` with its previous stamp. Best effort:
   * logs and goes on (the vehicle delete then reports the leftover).
   */
  async undo(applied: AppliedGpsLink): Promise<void> {
    try {
      if (applied.created) await this.repo.hardDelete(applied.created.id);
      if (applied.mounted) await this.repo.restoreFree(applied.mounted.id, applied.mounted.previous);
    } catch (err) {
      this.logger.error({
        msg: 'rollback: failed to undo the GPS device link of a vehicle create',
        createdDeviceId: applied.created?.id ?? null,
        mountedDeviceId: applied.mounted?.id ?? null,
        err: err instanceof Error ? { name: err.name, message: err.message } : String(err),
      });
    }
  }

  /**
   * A soft-deleted vehicle lets its device go (docs/31 §3 п. 28): `uzywany` →
   * `wolny`, unlinked, stamped by `actorId`. Runs in the caller's
   * transaction. `null` when it had no device.
   */
  async releaseForDeletedVehicle(vehicleId: string, actorId: string | null): Promise<GpsDeviceRef | null> {
    return this.repo.releaseByVehicle(vehicleId, { at: new Date(), byId: actorId });
  }

  /**
   * A soft-deleted carrier lets go of every device mounted in its fleet — the
   * rule of {@link releaseForDeletedVehicle} applied to the carrier cascade
   * (docs/31 §3 п. 28; docs/13 `DELETE /carriers/:id`): each `uzywany` →
   * `wolny`, unlinked, stamped by `actorId` (one stamp for all). Runs in the
   * caller's transaction, AFTER the fleet rows were written there: their row locks make a
   * concurrent mount wait (the vehicle → device lock order of {@link apply}),
   * so the read below sees any mount committed before. A device unmounted
   * meanwhile (the conditional update matches nothing) is skipped. Returns
   * the released devices, number ↑; `[]` when nothing was mounted.
   */
  async releaseForDeletedCarrier(carrierId: string, actorId: string | null): Promise<MountedGpsDeviceRow[]> {
    const mounted = await this.repo.listMountedInCarrier(carrierId);
    const stamp: GpsStatusStamp = { at: new Date(), byId: actorId };
    const released: MountedGpsDeviceRow[] = [];
    for (const device of mounted) {
      if (!(await this.repo.unmountIfMounted(device.id, device.vehicleId, 'wolny', stamp))) continue;
      released.push(device);
    }
    return released;
  }

  /** `metadata.gpsDevice` of the vehicle's audit row; `null` when nothing changed. */
  auditMetadataOf(applied: AppliedGpsLink): Record<string, unknown> | null {
    if (!applied.changed) return null;
    return {
      gpsDevice: {
        released: applied.released,
        mounted: applied.mounted ? { id: applied.mounted.id, number: applied.mounted.number } : null,
        created: applied.created,
      },
    };
  }

  // ── internals ────────────────────────────────────────────

  /**
   * The typed text matched no live device by NUMBER: when it is a live
   * device's ID, refuse with 409 `GPS_DEVICE_NUMBER_IS_GPS_ID`
   * (`extensions.device` = that device — the web offers it by its number)
   * instead of auto-creating a device whose number equals someone's ID. Exact
   * and case-sensitive, like the ID's partial unique.
   */
  private async _refuseGpsIdAsNumber(requested: string): Promise<void> {
    const holder = await this.repo.findByGpsId(requested);
    if (holder) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.numberIsGpsId, { device: toGpsDeviceRef(holder) });
    }
  }

  private async _mountFree(
    device: FreeDevice,
    vehicle: GpsErrorVehicleRef,
    stamp: GpsStatusStamp,
  ): Promise<void> {
    let ok: boolean;
    try {
      ok = await this.repo.mountIfFree(device.id, vehicle.id, stamp);
    } catch (err) {
      throw gpsUniqueViolation(err, { vehicle }) ?? err;
    }
    if (ok) return;
    // Changed between plan and apply — answer with the state found now.
    const now = await this.repo.findById(device.id);
    throw now ? this._unavailable(now) : gpsDeviceError(GPS_DEVICE_ERROR.notFree);
  }

  private async _createMounted(
    number: string,
    vehicle: GpsErrorVehicleRef,
    stamp: GpsStatusStamp,
  ): Promise<{ id: string; number: string }> {
    try {
      const row = await this.repo.create({
        number,
        gpsId: null, // the form knows only the number; the ID is set in the registry
        status: 'uzywany',
        vehicleId: vehicle.id,
        notes: null,
        stamp,
      });
      return { id: row.id, number: row.number };
    } catch (err) {
      // A concurrent create of the same number / a device mounted meanwhile.
      throw gpsUniqueViolation(err, { number, vehicle }) ?? err;
    }
  }

  /** The 409 of a device the form cannot take: mounted elsewhere / in service. */
  private _unavailable(device: GpsDeviceRow): HttpException {
    if (device.status === 'serwis') {
      return gpsDeviceError(GPS_DEVICE_ERROR.inService, { device: toGpsDeviceRef(device) });
    }
    if (device.status === 'uzywany') {
      return gpsDeviceError(GPS_DEVICE_ERROR.mountedElsewhere, {
        device: toGpsDeviceRef(device),
        vehicle: device.vehicle ? gpsErrorVehicleRef(device.vehicle) : undefined,
      });
    }
    return gpsDeviceError(GPS_DEVICE_ERROR.notFree, { device: toGpsDeviceRef(device) });
  }
}

function freeDeviceOf(row: GpsDeviceRow): FreeDevice {
  return {
    id: row.id,
    number: row.number,
    previous: { at: row.statusChangedAt, byId: row.statusChangedById },
  };
}
