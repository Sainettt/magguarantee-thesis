import { Injectable } from '@nestjs/common';

import type { PendingStateOf } from '@magguarantee/shared';

import {
  auditPendingMarksSynced,
  auditStaleMarksDropped,
  pendingFieldsAfterState,
  pendingFieldsAfterSync,
} from '../../common/utils/pending-fields';
import {
  PendingMarksRepository,
  type MarkableEntity,
  type MarkedState,
} from './pending-marks.repository';

/** `drop` — only removes (`stalePendingKeys`); `sync` — also adds (`syncPendingStateKeys`). */
type MarksMode = 'drop' | 'sync';

/**
 * Keeps the non-field «Do uzupełnienia» marks (docs/37 §4.5) in step with a
 * record's state on the paths OUTSIDE the fleet modules — the approval of a
 * file in «Weryfikacja dokumentów», taking a device off and mounting one in
 * the GPS registry. Two entry points:
 *  - {@link dropStale} — drop-only (shared `stalePendingKeys`): a file mark
 *    goes once its condition is gone or an approved live file of its category
 *    exists; `countries` once 2 of GB / IT / FR are on. Approval, unmount.
 *  - {@link syncHeld} — also ADDS the file marks of
 *    `AUTO_ADDED_PENDING_STATE_KEYS` whose condition now holds (shared
 *    `syncPendingStateKeys`, docs/37 §5.2 decisions 9, 13). Registry mount.
 * The fleet services apply the same rules to the row they already re-read
 * after a PATCH / upload / delete (no extra read there).
 *
 * Its own module on purpose: `DocumentVerificationModule` and
 * `GpsDevicesModule` must not import the fleet modules (`VehiclesModule`
 * imports `GpsDevicesModule`). Depends only on the global `PrismaService`.
 */
@Injectable()
export class PendingMarksService {
  constructor(private readonly repo: PendingMarksRepository) {}

  /**
   * Re-checks the non-field marks of one record against its CURRENT state and
   * writes the column when a mark went stale. Answers the new marks, or `null`
   * when nothing changed (or the record is gone). Call it AFTER the change, in
   * the same transaction.
   */
  async dropStale(entity: MarkableEntity, id: string): Promise<string[] | null> {
    return this._dispatch(entity, id, 'drop');
  }

  /**
   * {@link dropStale} plus the adding half (docs/37 decisions 9, 13): a file
   * mark whose condition holds on the CURRENT state and is missing is added
   * (`gpsAgreementScan` for a vehicle that just got a device without an
   * approved umowa GPS). Writes the column only when the list changed; notes
   * `metadata.pendingMarksAdded` (and `staleMarksDropped` when something was
   * dropped) on the route's audit row. Answers the new marks, or `null` when
   * nothing changed (or the record is gone). Call it AFTER the change, in the
   * same transaction.
   */
  async syncHeld(entity: MarkableEntity, id: string): Promise<string[] | null> {
    return this._dispatch(entity, id, 'sync');
  }

  private async _dispatch(
    entity: MarkableEntity,
    id: string,
    mode: MarksMode,
  ): Promise<string[] | null> {
    switch (entity) {
      case 'vehicle':
        return this._apply('vehicle', id, await this.repo.findVehicle(id), mode);
      case 'trailer':
        return this._apply('trailer', id, await this.repo.findTrailer(id), mode);
      case 'driver':
        return this._apply('driver', id, await this.repo.findDriver(id), mode);
    }
  }

  private async _apply<E extends MarkableEntity>(
    entity: E,
    id: string,
    loaded: MarkedState<PendingStateOf[E]> | null,
    mode: MarksMode,
  ): Promise<string[] | null> {
    if (loaded === null) return null;
    const next =
      mode === 'sync'
        ? pendingFieldsAfterSync(entity, loaded.pendingFields, loaded.state)
        : pendingFieldsAfterState(entity, loaded.pendingFields, loaded.state);
    if (next === undefined) return null;
    await this.repo.writePendingFields(entity, id, next);
    if (mode === 'sync') {
      auditPendingMarksSynced(entity, id, loaded.pendingFields, next);
    } else {
      auditStaleMarksDropped(entity, id, next);
    }
    return next;
  }
}
