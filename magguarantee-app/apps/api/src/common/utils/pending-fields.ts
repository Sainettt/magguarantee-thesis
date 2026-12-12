// «Do uzupełnienia» on the api side (docs/36 §3.1 p. 11, 16; decisions 11, 15).
//
// The rule which keys stay pending lives in shared (`clearedPendingKeys`,
// `stalePendingKeys`, `syncPendingStateKeys`); the api only decides WHEN to
// write it (every update path, only when the list changed) and WHO may see it
// (staff only; a vehicle's rate keys only to a viewer who sees the rates).

import {
  clearedPendingKeys,
  stalePendingKeys,
  syncPendingStateKeys,
  withoutRatePendingKeys,
  type PendingEntity,
  type PendingStateOf,
} from '@magguarantee/shared';

import type { AuthUser } from '../../modules/auth/decorators/current-user.decorator';
import { AuditContext } from '../audit';
import { can } from '../authz/can';

/**
 * The `pendingFields` to write with a save of `entity`, or `undefined` when the
 * save clears nothing (then the column is left out of the UPDATE). `dto` is the
 * PARSED request DTO — after Zod and the multipart coercion — so a boolean /
 * number / JSON-array part counts exactly like its JSON twin. A `null` never
 * clears (the shared rules need a real value).
 */
export function pendingFieldsAfterSave(
  entity: PendingEntity,
  current: readonly string[],
  dto: Readonly<Record<string, unknown>>,
): string[] | undefined {
  const next = clearedPendingKeys(entity, current, dto);
  return sameKeys(next, current) ? undefined : next;
}

/**
 * The `pendingFields` to write once the record's STATE may have changed
 * (docs/37 §4.6), or `undefined` when no non-field mark went stale. `state` is
 * the record AFTER the change — device, GB / IT / FR, `certXl` / `adr`, the
 * approved live files (shared `stalePendingKeys`; only removes, never adds).
 * Every path that can change that state calls it: PATCH (JSON and multipart),
 * attachment upload, the approval in «Weryfikacja dokumentów», taking the GPS
 * device off in the registry. The two paths that may also ADD a mark (mount,
 * attachment delete) call {@link pendingFieldsAfterSync} instead.
 */
export function pendingFieldsAfterState<E extends PendingEntity>(
  entity: E,
  current: readonly string[],
  state: PendingStateOf[E],
): string[] | undefined {
  const next = stalePendingKeys(entity, current, state);
  return sameKeys(next, current) ? undefined : next;
}

/**
 * {@link pendingFieldsAfterState} with the ADDING half (docs/37 §5.2
 * decisions 9, 13 — shared `syncPendingStateKeys`): a file mark of
 * `AUTO_ADDED_PENDING_STATE_KEYS` whose condition now holds is added, then the
 * stale non-field keys are dropped. `undefined` when nothing changed. Only the
 * paths that can OPEN a file mark's condition use it — the registry mount
 * (`POST /gps-devices/:id/mount`) and the attachment DELETE of a vehicle /
 * trailer / driver; every other path stays drop-only.
 */
export function pendingFieldsAfterSync<E extends PendingEntity>(
  entity: E,
  current: readonly string[],
  state: PendingStateOf[E],
): string[] | undefined {
  const next = syncPendingStateKeys(entity, current, state);
  return sameKeys(next, current) ? undefined : next;
}

/**
 * Notes on the active audit row that a state change dropped non-field marks
 * (`metadata.staleMarksDropped` — which record, the marks left). The audit
 * row of the route that changed the state (approval, unmount, upload, PATCH)
 * then explains why a «Do uzupełnienia» mark disappeared. No-op outside an
 * audit context.
 */
export function auditStaleMarksDropped(
  entity: PendingEntity,
  id: string,
  pendingFields: readonly string[],
): void {
  AuditContext.setMetadata({ staleMarksDropped: { entity, id, pendingFields: [...pendingFields] } });
}

/**
 * Notes on the active audit row that a state change ADDED non-field marks
 * (`metadata.pendingMarksAdded` — which record, the added `keys`, the marks
 * after; docs/37 decisions 9, 13). The mount / attachment-delete audit row then
 * explains why a «Do uzupełnienia» mark appeared. No-op outside an audit
 * context.
 */
export function auditPendingMarksAdded(
  entity: PendingEntity,
  id: string,
  keys: readonly string[],
  pendingFields: readonly string[],
): void {
  AuditContext.setMetadata({
    pendingMarksAdded: { entity, id, keys: [...keys], pendingFields: [...pendingFields] },
  });
}

/**
 * The audit notes of a marks change `current` → `next` written by a sync:
 * `pendingMarksAdded` when keys were added, `staleMarksDropped` when keys were
 * dropped (both when both happened).
 */
export function auditPendingMarksSynced(
  entity: PendingEntity,
  id: string,
  current: readonly string[],
  next: readonly string[],
): void {
  const added = next.filter((key) => !current.includes(key));
  if (added.length > 0) auditPendingMarksAdded(entity, id, added, next);
  if (current.some((key) => !next.includes(key))) auditStaleMarksDropped(entity, id, next);
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}

/** `true` when `viewer` must not see the marks — a przewoźnik (decision 11). */
export function hidesPendingFrom(viewer: Pick<AuthUser, 'role'> | undefined): boolean {
  // scope: the audience of the marks — the carrier (role) is the one viewer
  // they are hidden from, like the assignment reason; not a capability
  // (docs/25 §0, docs/36 decision 11).
  return viewer?.role === 'przewoznik';
}

/**
 * `item` as `viewer` may see it: a przewoźnik gets `pendingFields: []` (he is
 * told «skontaktuj się z opiekunem», never which field is missing — docs/36
 * decision 11); staff get the item unchanged.
 */
export function hidePendingFromCarrier<T extends { pendingFields: string[] }>(
  item: T,
  viewer: Pick<AuthUser, 'role'> | undefined,
): T {
  return hidesPendingFrom(viewer) ? { ...item, pendingFields: [] } : item;
}

/**
 * A VEHICLE `item` (`VehicleDto` / `VehicleListItem`) as `viewer` may see its
 * marks:
 *  - a przewoźnik → `pendingFields: []` (decision 11, `hidePendingFromCarrier`);
 *  - a viewer without `vehicles.rates.read` (the dyspozytor, by role) → the
 *    rate keys (`rateDe` / `rateUe` / `rateExport` / `rateImport`) dropped:
 *    the rates are pricing and he gets them as `null` (docs/14 §6.4.2), so
 *    the marks must not tell him a rate is missing either (decision 15);
 *  - anyone else → unchanged (the same object).
 * No viewer = an internal mapping, not a request → unchanged, like
 * `hidePendingFromCarrier` (`can()` would fail closed on it).
 */
export function hideVehiclePendingFrom<T extends { pendingFields: string[] }>(
  item: T,
  viewer: Pick<AuthUser, 'role' | 'permissions'> | undefined,
): T {
  if (viewer === undefined) return item;
  if (hidesPendingFrom(viewer)) return { ...item, pendingFields: [] };
  if (can(viewer, 'vehicles.rates.read')) return item;
  const visible = withoutRatePendingKeys(item.pendingFields);
  return visible.length === item.pendingFields.length ? item : { ...item, pendingFields: visible };
}
