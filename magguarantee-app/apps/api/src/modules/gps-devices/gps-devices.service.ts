import { Injectable, NotFoundException, type HttpException } from '@nestjs/common';

import {
  GPS_DEVICE_ERROR,
  type CreateGpsDeviceDto,
  type GpsDeviceDto,
  type GpsDeviceListQuery,
  type GpsDeviceListResponse,
  type GpsDeviceTransitionDto,
  type GpsDeviceUnmountTarget,
  type MountGpsDeviceDto,
  type MountableVehiclesQuery,
  type MountableVehiclesResponse,
  type UnmountGpsDeviceDto,
  type UpdateGpsDeviceDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import { can } from '../../common/authz/can';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PendingMarksService } from '../pending-marks/pending-marks.service';
import {
  gpsDeviceError,
  gpsErrorVehicleRef,
  gpsUniqueViolation,
  type GpsErrorVehicleRef,
} from './gps-devices.errors';
import { toGpsDeviceDto, toGpsDeviceRef, toMountableVehicleDto } from './gps-devices.mapper';
import {
  GpsDevicesRepository,
  type GpsDeviceFieldChanges,
  type GpsDeviceRow,
  type GpsMountTargetRow,
  type GpsStatusStamp,
} from './gps-devices.repository';

const NOT_FOUND_MESSAGE = 'Urządzenie GPS nie znalezione';

/** One changed field in `metadata.changes` of the `gpsDevice.update` audit row. */
interface FieldChange {
  before: string | null;
  after: string | null;
}

/** The vehicle part of an error `extensions` / audit metadata. */
function vehicleRefOf(row: GpsDeviceRow): GpsErrorVehicleRef | undefined {
  return row.vehicle ? gpsErrorVehicleRef(row.vehicle) : undefined;
}

/** The fields of a PATCH that differ from the stored row (absent or equal → left out). */
function fieldChangesOf(row: GpsDeviceRow, dto: UpdateGpsDeviceDto): GpsDeviceFieldChanges {
  const out: GpsDeviceFieldChanges = {};
  if (dto.number !== undefined && dto.number !== row.number) out.number = dto.number;
  if (dto.gpsId !== undefined && dto.gpsId !== row.gpsId) out.gpsId = dto.gpsId;
  if (dto.notes !== undefined && dto.notes !== row.notes) out.notes = dto.notes;
  return out;
}

/** True when a PATCH changes at least one stored field. */
function hasFieldChanges(changes: GpsDeviceFieldChanges): boolean {
  return changes.number !== undefined || changes.gpsId !== undefined || changes.notes !== undefined;
}

/** `metadata.changes` of the `gpsDevice.update` audit row: `{ field: { before, after } }`. */
function auditChangesOf(row: GpsDeviceRow, changes: GpsDeviceFieldChanges): Record<string, FieldChange> {
  const out: Record<string, FieldChange> = {};
  if (changes.number !== undefined) out.number = { before: row.number, after: changes.number };
  if (changes.gpsId !== undefined) out.gpsId = { before: row.gpsId, after: changes.gpsId };
  if (changes.notes !== undefined) out.notes = { before: row.notes, after: changes.notes };
  return out;
}

/**
 * The registry «Urządzenia GPS» (docs/31 §6.2; docs/13 «GPS devices»; docs/14
 * §20.9.2): list with per-status counts, the mount dialog's vehicle list, and
 * the transitions
 *
 *   create → `wolny` · `wolny` ⇄ `serwis` · `wolny` → `uzywany` (mount)
 *   `uzywany` → `wolny` | `serwis` (unmount) · `wolny` | `serwis` → deleted
 *
 * Every status change stamps `statusChangedAt` / `statusChangedById` = the
 * caller (the stage-10 dual-write into the old vehicle column ended with the
 * column, docs/31 stage 12). Mutations run in the `@Audit` transaction of the
 * route (the audit row commits with them); each one records its `before`.
 * Same-state requests (mount into the vehicle it is already in, `serwis` on a
 * `serwis` device, `wolny` on a `wolny` one, a PATCH that changes nothing)
 * are idempotent no-ops.
 *
 * The device ID «ID urządzenia» (`gpsId`, docs/31 stage 15/16): required on
 * create, editable later, never cleared; one live device per ID (exact,
 * case-sensitive) — a pre-check answers 409 `GPS_DEVICE_GPS_ID_TAKEN` with the
 * holder, the partial unique (P2002 `["gpsId"]`) is the last line of defence.
 *
 * The device NUMBER (owner decision 2026-11-06): set on create, changed later
 * by an admin only — `number` in the PATCH needs the capability
 * `gps_devices.rename` (`can()`; 403 `GPS_DEVICE_RENAME_FORBIDDEN` before
 * anything is read). A delegation keeps the number it was planned with as
 * text (`gpsDeviceNumberAtDeparture`) — a rename never rewrites it.
 *
 * // scope: none — GPS devices are myfloat property, not a carrier's: every
 * // holder of `gps_devices.read` / `.manage` (opiekun, admin) sees and
 * // manages the WHOLE registry, mounts included (docs/31 §3 п. 17, §6.2).
 * // Not keyed on role on purpose — there is no per-role branch to take; the
 * // rename is a capability (`can(user, 'gps_devices.rename')`), not a scope.
 *
 * The vehicle's «Do uzupełnienia» mark `gpsAgreementScan` («device, no
 * approved umowa GPS», docs/37 §4.5) follows both transitions in the same
 * transaction: unmount leaves the vehicle without a device and DROPS it
 * (`PendingMarksService.dropStale`, §4.6); a mount into a vehicle without an
 * approved umowa ADDS it (`PendingMarksService.syncHeld`, §5.2 decision 9 —
 * the mount itself still does not require the umowa). The mark blocks only
 * that vehicle's new wyjazdy (decision 7).
 */
@Injectable()
export class GpsDevicesService {
  constructor(
    private readonly repo: GpsDevicesRepository,
    // docs/37 — a mount can add, an unmount drop the `gpsAgreementScan` mark.
    private readonly pendingMarks: PendingMarksService,
  ) {}

  /** `GET /gps-devices` — `items` narrowed by `q` / `status`, `counts` over the whole live registry. */
  async list(query: GpsDeviceListQuery): Promise<GpsDeviceListResponse> {
    const [rows, counts] = await Promise.all([
      this.repo.list({ q: query.q, status: query.status }),
      this.repo.countByStatus(),
    ]);
    return { items: rows.map(toGpsDeviceDto), counts };
  }

  /** `GET /gps-devices/mountable-vehicles` — «włączone» vehicles without a device. */
  async mountableVehicles(query: MountableVehiclesQuery): Promise<MountableVehiclesResponse> {
    const rows = await this.repo.listMountableVehicles({ q: query.q, limit: query.limit });
    return { items: rows.map(toMountableVehicleDto) };
  }

  /**
   * `POST /gps-devices` — a new device is `wolny`, with its ID. A live
   * duplicate number → 409 `GPS_DEVICE_NUMBER_TAKEN` (checked first), a live
   * duplicate ID → 409 `GPS_DEVICE_GPS_ID_TAKEN`, each with the holder in
   * `extensions.device`; a concurrent duplicate (P2002) → the same code
   * without it. The audit `after` (the answer) carries the `gpsId`.
   * A number equal to a live device's ID is NOT refused here (docs/31
   * stage 16–17 log: registry numbers and IDs do not overlap) — unlike the
   * admin rename and the vehicle form (`GPS_DEVICE_NUMBER_IS_GPS_ID`).
   */
  async create(user: AuthUser, dto: CreateGpsDeviceDto): Promise<GpsDeviceDto> {
    const taken = await this.repo.findByNumber(dto.number);
    if (taken) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.numberTaken, { device: toGpsDeviceRef(taken) });
    }
    await this._assertGpsIdFree(dto.gpsId);
    try {
      const row = await this.repo.create({
        number: dto.number,
        gpsId: dto.gpsId,
        status: 'wolny',
        vehicleId: null,
        notes: dto.notes ?? null,
        stamp: this._stamp(user),
      });
      return toGpsDeviceDto(row);
    } catch (err) {
      // A concurrent create of the same number / ID (partial uniques, P2002 ["number"] / ["gpsId"]).
      throw gpsUniqueViolation(err) ?? err;
    }
  }

  /**
   * `PATCH /gps-devices/:id` — the number (admin), the ID and / or the note
   * (no status change, no stamp). `number` without `gps_devices.rename` → 403
   * `GPS_DEVICE_RENAME_FORBIDDEN` FIRST, before the device is read (even when
   * it equals the current number). Only the fields that differ from the
   * stored row are written; nothing differs → no write.
   *   - number: taken by another live device → 409 `GPS_DEVICE_NUMBER_TAKEN`;
   *     a live device's ID → 409 `GPS_DEVICE_NUMBER_IS_GPS_ID` (see
   *     {@link _assertNumberFree}); both with the holder in
   *     `extensions.device`, a race → P2002 `["number"]` → the code only.
   *   - ID: can be given to a device without one and changed later, never
   *     cleared (the schema has no `null`). Another live device's ID → 409
   *     `GPS_DEVICE_GPS_ID_TAKEN` (holder in `extensions.device`; a race →
   *     P2002 → the same code).
   * Audit: `metadata.changes` = `{ number?, gpsId?, notes? }` each
   * `{ before, after }`.
   */
  async update(user: AuthUser, id: string, dto: UpdateGpsDeviceDto): Promise<GpsDeviceDto> {
    this._assertMayRename(user, dto);
    const before = await this._load(id);
    AuditContext.setBefore(toGpsDeviceDto(before));
    const changes = fieldChangesOf(before, dto);
    if (changes.number !== undefined) {
      await this._assertNumberFree(before, changes.number, changes.gpsId ?? before.gpsId);
    }
    if (changes.gpsId !== undefined) await this._assertGpsIdFree(changes.gpsId);
    AuditContext.setMetadata({ changes: auditChangesOf(before, changes) });
    if (!hasFieldChanges(changes)) return toGpsDeviceDto(before);
    let written: boolean;
    try {
      written = await this.repo.updateFields(id, changes);
    } catch (err) {
      // A concurrent write of the same number / ID (partial uniques, P2002 ["number"] / ["gpsId"]).
      throw gpsUniqueViolation(err) ?? err;
    }
    if (!written) throw new NotFoundException(NOT_FOUND_MESSAGE);
    return this._reload(id);
  }

  /**
   * `POST /gps-devices/:id/mount` — `wolny` → `uzywany` in a «włączony»
   * vehicle without a device. `uzywany` elsewhere → 409 `…_MOUNTED_ELSEWHERE`,
   * `serwis` → 409 `…_IN_SERVICE`, a vehicle that is missing / deleted /
   * wyłączony / of a non-aktywny carrier → 422 `…_VEHICLE_NOT_MOUNTABLE`, a
   * vehicle with a device → 409 `…_VEHICLE_HAS_DEVICE`. No umowa GPS check —
   * that is a hint on the web (docs/14 §20.9.2); a vehicle without an
   * approved umowa gets the mark `gpsAgreementScan` instead (docs/37 decision
   * 9, `metadata.pendingMarksAdded` on the audit row). The idempotent re-mount
   * into the same vehicle changes nothing, marks included.
   */
  async mount(user: AuthUser, id: string, dto: MountGpsDeviceDto): Promise<GpsDeviceDto> {
    const device = await this._load(id);
    AuditContext.setBefore(toGpsDeviceDto(device));
    if (device.status === 'uzywany') {
      if (device.vehicleId === dto.vehicleId) return toGpsDeviceDto(device);
      throw this._mountedElsewhere(device);
    }
    if (device.status === 'serwis') {
      throw gpsDeviceError(GPS_DEVICE_ERROR.inService, { device: toGpsDeviceRef(device) });
    }
    const vehicle = await this._lockMountTarget(dto.vehicleId);
    const target = gpsErrorVehicleRef(vehicle);
    let mounted: boolean;
    try {
      mounted = await this.repo.mountIfFree(id, vehicle.id, this._stamp(user), dto.notes);
    } catch (err) {
      throw gpsUniqueViolation(err, { vehicle: target }) ?? err;
    }
    if (!mounted) throw await this._staleStateError(id);
    AuditContext.setMetadata({ vehicle: target });
    await this.pendingMarks.syncHeld('vehicle', vehicle.id);
    return this._reload(id);
  }

  /**
   * `POST /gps-devices/:id/unmount` — `uzywany` → `to` (`wolny` | `serwis`);
   * the vehicle is left without a device. Not mounted → 422
   * `GPS_DEVICE_NOT_MOUNTED`.
   */
  async unmount(user: AuthUser, id: string, dto: UnmountGpsDeviceDto): Promise<GpsDeviceDto> {
    const device = await this._load(id);
    AuditContext.setBefore(toGpsDeviceDto(device));
    const vehicleId = device.status === 'uzywany' ? device.vehicleId : null;
    if (vehicleId === null) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.notMounted, { device: toGpsDeviceRef(device) });
    }
    await this.repo.lockVehicle(vehicleId);
    const ok = await this.repo.unmountIfMounted(id, vehicleId, dto.to, this._stamp(user), dto.notes);
    if (!ok) throw await this._staleStateError(id);
    AuditContext.setMetadata({ vehicle: vehicleRefOf(device) ?? { id: vehicleId }, to: dto.to });
    await this.pendingMarks.dropStale('vehicle', vehicleId);
    return this._reload(id);
  }

  /** `POST /gps-devices/:id/serwis` — `wolny` → `serwis`. */
  async toService(user: AuthUser, id: string, dto: GpsDeviceTransitionDto): Promise<GpsDeviceDto> {
    return this._switchFree(user, id, 'serwis', dto);
  }

  /** `POST /gps-devices/:id/wolny` — `serwis` → `wolny`. */
  async toFree(user: AuthUser, id: string, dto: GpsDeviceTransitionDto): Promise<GpsDeviceDto> {
    return this._switchFree(user, id, 'wolny', dto);
  }

  /**
   * `DELETE /gps-devices/:id` — soft-delete of a `wolny` / `serwis` device (an
   * erroneously added one); its number becomes free. Mounted → 409
   * `GPS_DEVICE_DELETE_FORBIDDEN_STATE` («Zdejmij» first).
   */
  async remove(id: string): Promise<void> {
    const device = await this._load(id);
    AuditContext.setBefore(toGpsDeviceDto(device));
    if (device.status === 'uzywany') throw this._deleteForbidden(device);
    if (!(await this.repo.softDeleteIfUnmounted(id))) {
      const now = await this.repo.findById(id);
      if (!now) throw new NotFoundException(NOT_FOUND_MESSAGE);
      throw this._deleteForbidden(now);
    }
  }

  // ── internals ────────────────────────────────────────────

  /**
   * `wolny` ⇄ `serwis`. A mounted device → 409 `GPS_DEVICE_NOT_FREE` (unmount
   * it instead); already in `to` → no-op (a given note is still saved).
   */
  private async _switchFree(
    user: AuthUser,
    id: string,
    to: GpsDeviceUnmountTarget,
    dto: GpsDeviceTransitionDto,
  ): Promise<GpsDeviceDto> {
    const device = await this._load(id);
    AuditContext.setBefore(toGpsDeviceDto(device));
    if (device.status === 'uzywany') throw this._notFree(device);
    if (device.status === to) {
      if (dto.notes !== undefined) await this.repo.updateFields(id, { notes: dto.notes });
      return this._reload(id);
    }
    const ok = await this.repo.switchFreeStatus(id, device.status, to, this._stamp(user), dto.notes);
    if (!ok) throw await this._staleStateError(id);
    return this._reload(id);
  }

  /**
   * `number` in a PATCH body needs `gps_devices.rename` (admin only, owner
   * decision 2026-11-06) on top of the route's `gps_devices.manage` — a
   * `can()` capability check, run before anything is read: a refused PATCH
   * reads and writes nothing and does not reveal whether the device exists.
   * The key alone triggers it, even with the current number (clients send
   * only what changed). A PATCH without `number` passes for every holder.
   *
   * @throws ForbiddenException 403, `extensions.code` = `GPS_DEVICE_RENAME_FORBIDDEN`
   */
  private _assertMayRename(user: AuthUser, dto: UpdateGpsDeviceDto): void {
    if (dto.number === undefined || can(user, 'gps_devices.rename')) return;
    throw gpsDeviceError(GPS_DEVICE_ERROR.renameForbidden);
  }

  /**
   * The admin rename's target number (≠ the current one) must be free:
   *   - a live device with this number → 409 `GPS_DEVICE_NUMBER_TAKEN`
   *     (checked first, like create — a number match always wins);
   *   - a live device whose ID «ID urządzenia» is this text → 409
   *     `GPS_DEVICE_NUMBER_IS_GPS_ID` — the rule of the vehicle form
   *     («never a device whose number is someone's ID»), exact and
   *     case-sensitive. The renamed device itself counts, judged on its ID
   *     AFTER this PATCH (`gpsIdAfter`): a number equal to the ID the same
   *     PATCH replaces passes, one equal to the ID it keeps or sets does not.
   * Each with the holder in `extensions.device`.
   */
  private async _assertNumberFree(
    device: GpsDeviceRow,
    number: string,
    gpsIdAfter: string | null,
  ): Promise<void> {
    const taken = await this.repo.findByNumber(number);
    if (taken && taken.id !== device.id) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.numberTaken, { device: toGpsDeviceRef(taken) });
    }
    if (gpsIdAfter === number) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.numberIsGpsId, { device: toGpsDeviceRef(device) });
    }
    const holder = await this.repo.findByGpsId(number);
    if (holder && holder.id !== device.id) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.numberIsGpsId, { device: toGpsDeviceRef(holder) });
    }
  }

  /**
   * 409 `GPS_DEVICE_GPS_ID_TAKEN` (with the holder) when a live device holds
   * this ID — exact, case-sensitive, like the partial unique. The caller
   * passes an ID the device itself does not hold.
   */
  private async _assertGpsIdFree(gpsId: string): Promise<void> {
    const holder = await this.repo.findByGpsId(gpsId);
    if (holder) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.gpsIdTaken, { device: toGpsDeviceRef(holder) });
    }
  }

  /**
   * Locks the target vehicle row and checks it may receive a device: live,
   * switched on, carrier live and aktywny, no device yet.
   */
  private async _lockMountTarget(vehicleId: string): Promise<GpsMountTargetRow> {
    await this.repo.lockVehicle(vehicleId);
    const vehicle = await this.repo.findMountTarget(vehicleId);
    if (!vehicle || !vehicle.active || !vehicle.carrierEnabled) {
      throw gpsDeviceError(
        GPS_DEVICE_ERROR.vehicleNotMountable,
        vehicle ? { vehicle: gpsErrorVehicleRef(vehicle) } : {},
      );
    }
    if (vehicle.device) {
      throw gpsDeviceError(GPS_DEVICE_ERROR.vehicleHasDevice, {
        device: vehicle.device,
        vehicle: gpsErrorVehicleRef(vehicle),
      });
    }
    return vehicle;
  }

  /**
   * A conditional update found the device in another state than the one just
   * read (a concurrent change): the error that state deserves.
   */
  private async _staleStateError(id: string): Promise<HttpException> {
    const now = await this.repo.findById(id);
    if (!now) return new NotFoundException(NOT_FOUND_MESSAGE);
    if (now.status === 'uzywany') return this._mountedElsewhere(now);
    if (now.status === 'serwis') {
      return gpsDeviceError(GPS_DEVICE_ERROR.inService, { device: toGpsDeviceRef(now) });
    }
    return gpsDeviceError(GPS_DEVICE_ERROR.notMounted, { device: toGpsDeviceRef(now) });
  }

  private _mountedElsewhere(device: GpsDeviceRow): HttpException {
    return gpsDeviceError(GPS_DEVICE_ERROR.mountedElsewhere, {
      device: toGpsDeviceRef(device),
      vehicle: vehicleRefOf(device),
    });
  }

  private _notFree(device: GpsDeviceRow): HttpException {
    return gpsDeviceError(GPS_DEVICE_ERROR.notFree, {
      device: toGpsDeviceRef(device),
      vehicle: vehicleRefOf(device),
    });
  }

  private _deleteForbidden(device: GpsDeviceRow): HttpException {
    return gpsDeviceError(GPS_DEVICE_ERROR.deleteForbiddenState, {
      device: toGpsDeviceRef(device),
      vehicle: vehicleRefOf(device),
    });
  }

  private async _load(id: string): Promise<GpsDeviceRow> {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException(NOT_FOUND_MESSAGE);
    return row;
  }

  private async _reload(id: string): Promise<GpsDeviceDto> {
    return toGpsDeviceDto(await this._load(id));
  }

  private _stamp(user: AuthUser): GpsStatusStamp {
    return { at: new Date(), byId: user.sub };
  }
}
