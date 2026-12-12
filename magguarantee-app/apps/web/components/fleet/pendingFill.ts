// «Do uzupełnienia» in the detail cards → the edit form at the field (docs/14
// §19.11.5, §19.11.9; stage 3 of §19.11.13). The framework-free decision of
// `CarrierDetailModal` / `VehicleDetailModal` / `TrailerDetailModal` /
// `DriverDetailModal`: when a badge is a button and what its click asks for.
// React-free so `pendingFill.test.ts` pins it in node, without a DOM.
//
//   - `pendingFillAction` — the card's handler, or `undefined` → every badge of
//     the card stays the static <Badge> (§19.10.1). A button needs BOTH the
//     host's `onFillPending` AND the viewer's edit right — the same gate as the
//     «Brak:» chips (`fleetChipAction`, §19.9.5);
//   - `pendingFieldBadgeProps` — a bare badge in a field's value: a button to
//     THIS field, named after the row's label («… — uzupełnij: {field}»);
//   - `pendingHeaderBadgeProps` — the row badge in the card header: a button to
//     the FIRST marked field, only when the record has catalogued marks of its
//     own. For the vehicle / trailer / driver that is exactly when the badge
//     renders; for the carrier, whose header badge still counts `pendingFleet`
//     until stage 7, fleet-only marks keep it static — the carrier form would
//     have nothing to jump to.
//
// The host closes the card and opens the form with `focusPendingField`
// (§19.11.7) — the card only reports the request.

import type { PendingEntity } from '@magguarantee/shared';

import { pendingKeysOf } from '@/lib/forms/pendingFields';
import { PENDING_JUMP_FIRST, type PendingJumpRequest } from '@/lib/forms/pendingJump';

/** `onFillPending` of the cards: a field's key (bare badge) or `'first'` (header badge). */
export type FillPendingHandler = (key: PendingJumpRequest) => void;

/** What a card spreads onto <PendingDataBadge>; `{}` keeps the static face. */
export interface PendingFillBadgeProps {
  onSelect?: () => void;
  fieldLabel?: string;
}

const STATIC: PendingFillBadgeProps = Object.freeze({});

/**
 * The card's fill handler, or `undefined` for static badges (§19.11.9): a
 * button only with the edit right (`carriers.write` for the carrier card,
 * `fleet.write` for the vehicle / trailer / driver cards) AND a host that can
 * open the form. No host passes it in stage 3, so every badge stays static.
 */
export function pendingFillAction(
  canWrite: boolean,
  onFillPending: FillPendingHandler | undefined,
): FillPendingHandler | undefined {
  return canWrite && onFillPending ? onFillPending : undefined;
}

/**
 * A bare badge in place of a field's value: with `fill`, a button that asks
 * for THIS field (`key`), its accessible name built from `fieldLabel` — the
 * translated label of the row it sits in. Without `fill`, nothing: the static
 * bare badge exactly as before.
 */
export function pendingFieldBadgeProps(
  fill: FillPendingHandler | undefined,
  key: string,
  fieldLabel: string,
): PendingFillBadgeProps {
  if (!fill) return STATIC;
  return { onSelect: () => fill(key), fieldLabel };
}

/**
 * The row badge of a card header: with `fill` AND at least one catalogued mark
 * of the record's own, a button that asks for the first marked field
 * (`'first'` — the form picks it in document order). Otherwise nothing: the
 * static row badge (or no badge at all when there are no marks).
 */
export function pendingHeaderBadgeProps(
  fill: FillPendingHandler | undefined,
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
): PendingFillBadgeProps {
  if (!fill) return STATIC;
  if (pendingKeysOf(entity, pendingFields).length === 0) return STATIC;
  return { onSelect: () => fill(PENDING_JUMP_FIRST) };
}
