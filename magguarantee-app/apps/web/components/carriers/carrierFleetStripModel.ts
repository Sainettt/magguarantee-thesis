// The framework-free side of <CarrierFleetStrip> (docs/14 §19.11.2): which
// buttons the «Flota» strip has and in which order, what each shows as its
// number and what its accessible name is. React-free (the component passes
// next-intl's `t`, the test a `createTranslator` over the real bundles), so
// `carrierFleetStripModel.test.ts` runs in node without a DOM.
//
// Two numbers per button (§19.11.1):
//   - the count — rows of the per-carrier list (`items.length`, «100+» when
//     `nextCursor !== null`): every non-deleted record, active or not;
//   - the marker — `carrier.pendingFleet.<type>`: ACTIVE records with marks,
//     drawn by <PendingCount> (`0` — nothing).

import type { PendingFleetCounts } from '@/components/fleet/pendingDataLabels';
import type { PendingTranslate } from '@/components/fleet/pendingDataBadgeModel';
import { CARRIER_FLEET_TYPES, type CarrierFleetType } from '@/lib/hooks/useCarrierFleet';

/** What the strip reads of one `useCarrierFleet` list (a `CarrierFleetList` fits). */
export interface CarrierFleetListState {
  canRead: boolean;
  query: { isError: boolean; data?: unknown };
  total: number;
  overflow: boolean;
}

export type CarrierFleetListStates = Record<CarrierFleetType, CarrierFleetListState>;

/**
 * The count of a button:
 *   - `loading` — no list yet: a skeleton in its place;
 *   - `hidden` — the list failed: no number, the button still opens the dialog
 *     (which shows the error);
 *   - `shown` — `text` is the total («0» included) or «100+».
 */
export type CarrierFleetCount =
  | { kind: 'loading' }
  | { kind: 'hidden' }
  | { kind: 'shown'; text: string };

export function carrierFleetCount(t: PendingTranslate, list: CarrierFleetListState): CarrierFleetCount {
  if (list.query.isError) return { kind: 'hidden' };
  if (list.query.data === undefined) return { kind: 'loading' };
  return {
    kind: 'shown',
    text: list.overflow ? t('carrierFleet.countOverflow') : String(list.total),
  };
}

/**
 * The button's accessible name — it starts with the visible text (WCAG 2.5.3):
 * «Ciągniki: 3», with a marker «Ciągniki: 3, 1 do uzupełnienia». Without a
 * number (loading / error) — the visible text, or «Ciągniki, 1 do uzupełnienia»
 * with a marker.
 */
export function carrierFleetEntryAria(
  t: PendingTranslate,
  label: string,
  count: CarrierFleetCount,
  pending: number,
): string {
  const hasPending = pending > 0;
  if (count.kind === 'shown') {
    return hasPending
      ? t('carrierFleet.entryAriaPending', { type: label, count: count.text, pending })
      : t('carrierFleet.entryAria', { type: label, count: count.text });
  }
  return hasPending ? t('carrierFleet.entryAriaPendingOnly', { type: label, pending }) : label;
}

export interface CarrierFleetStripEntry {
  type: CarrierFleetType;
  /** Visible text — `carrierFleet.tabs.<type>`. */
  label: string;
  count: CarrierFleetCount;
  /** `pendingFleet.<type>` for <PendingCount>. */
  pending: number;
  ariaLabel: string;
}

/**
 * The buttons, Ciągniki · Naczepy · Kierowcy (§19.11.2); a type without its
 * `<type>.read` has none (§19.11.9).
 */
export function carrierFleetStripEntries(
  t: PendingTranslate,
  fleet: CarrierFleetListStates,
  pendingFleet: PendingFleetCounts | null | undefined,
): CarrierFleetStripEntry[] {
  return CARRIER_FLEET_TYPES.filter((type) => fleet[type].canRead).map((type) => {
    const label = t(`carrierFleet.tabs.${type}`);
    const count = carrierFleetCount(t, fleet[type]);
    const pending = pendingFleet?.[type] ?? 0;
    return { type, label, count, pending, ariaLabel: carrierFleetEntryAria(t, label, count, pending) };
  });
}

/**
 * Whether the strip renders at all — at least one readable type. A host passes
 * the strip as `headerExtra` only then (an empty slot would still draw its
 * hairline).
 */
export function carrierFleetStripVisible(fleet: CarrierFleetListStates): boolean {
  return CARRIER_FLEET_TYPES.some((type) => fleet[type].canRead);
}
