// Where the edit form of a fleet page hands over when it closes (docs/14
// §19.11.4, stage 4 of §19.11.13) — the framework-free half of
// `useFleetEditRelay`, shared by `/employee/vehicles`, `/employee/trailers` and
// `/employee/drivers`. React-free so `fleetEditRelay.test.ts` pins it in node.
//
// Who opened the form decides where it returns (`fleetEditReturn`):
//   - «+ Dodaj», «⋯ → Edytuj» and the card's «Edytuj» (decision 15) — the
//     table, exactly as before: nothing is done, the dialog restores focus;
//   - the row badge «Do uzupełnienia» (§19.11.5) — the table, focus on the
//     row's `<tr>` (`focusTableRow`; the badge itself may be gone after the
//     save);
//   - a badge of the card — the card: «Anuluj» / Esc / × at once, a save once
//     the record is refetched (`refreshFleetRecord`) so the fixed badge never
//     blinks. A record that is gone (deleted, out of scope) — the table.
//
// The forms call the same `onClose` after «Anuluj» and after a successful
// edit (the update mutation's `onSuccess`), so «saved» is read from the
// mutation cache (`savedSince`) instead of a new form prop.

import type { MutationCache, QueryClient, QueryKey } from '@tanstack/react-query';
import type { PendingEntity } from '@magguarantee/shared';

import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { pendingKeysOf } from './pendingFields';

/** What opened the form. */
export type FleetEditOrigin =
  /** «+ Dodaj» / the empty-state CTA. */
  | 'create'
  /** «⋯» → «Edytuj». */
  | 'rowAction'
  /** The card's «Edytuj» — back to the table, as before (decision 15). */
  | 'cardEdit'
  /** The row badge in the identity cell (§19.11.5). */
  | 'rowBadge'
  /** A badge of the card — the header one or a field's (§19.11.5). */
  | 'cardBadge';

/** How the form closed: a successful save, or «Anuluj» / Esc / ×. */
export type FleetEditOutcome = 'saved' | 'cancelled';

/**
 * The step after the form:
 *   - `table` — nothing to do (the dialog restores focus as before);
 *   - `row` — the table, focus on the record's `<tr>`;
 *   - `card` — the card again, now;
 *   - `cardAfterRefresh` — the card once the record is refetched, or the table
 *     when it is gone (`cardReturnAfterRefresh`).
 */
export type FleetEditReturn = 'table' | 'row' | 'card' | 'cardAfterRefresh';

/**
 * §19.11.4 — where the form returns. `inList`: the record is still a row of the
 * page's live list. A cancel from a card badge reopens the card at once — unless
 * the record left the list meanwhile (a live update): then the refetch decides
 * whether it still exists.
 */
export function fleetEditReturn(
  origin: FleetEditOrigin,
  outcome: FleetEditOutcome,
  inList: boolean,
): FleetEditReturn {
  switch (origin) {
    case 'create':
    case 'rowAction':
    case 'cardEdit':
      return 'table';
    case 'rowBadge':
      return 'row';
    case 'cardBadge':
      return outcome === 'cancelled' && inList ? 'card' : 'cardAfterRefresh';
  }
}

/**
 * After the refetch: the card on the record that came back, else the table —
 * the record is gone (deleted, or out of scope after a live update) and its
 * card does not reopen.
 */
export function cardReturnAfterRefresh<T>(
  found: T | null,
): { to: 'card'; record: T } | { to: 'table' } {
  return found === null ? { to: 'table' } : { to: 'card', record: found };
}

/**
 * The card's record: the live list row, unless the copy the page holds is newer
 * (the record just refetched by id, while the list's own notification is still
 * on its way — or the record that left a filtered list). A tie goes to the row:
 * live updates that do not touch `updatedAt` (the lifecycle status) still show.
 */
export function fresherRecord<T extends { updatedAt: string }>(
  live: T | null | undefined,
  snapshot: T | null | undefined,
): T | null {
  if (live && snapshot && snapshot.updatedAt > live.updatedAt) return snapshot;
  return live ?? snapshot ?? null;
}

function variablesId(variables: unknown): unknown {
  return typeof variables === 'object' && variables !== null && 'id' in variables
    ? (variables as { id: unknown }).id
    : undefined;
}

/**
 * Whether a mutation of record `id` (`variables.id`, the shape of the update
 * mutations) was submitted at or after `since` and has not failed. The edit
 * forms call `onClose` from the update's `onSuccess`, while TanStack still
 * reports that mutation as `pending` — both `pending` and `success` count. A
 * failed save followed by «Anuluj» is a cancel.
 */
export function savedSince(
  cache: Pick<MutationCache, 'findAll'>,
  id: string,
  since: number,
): boolean {
  return (
    cache.findAll({
      predicate: (mutation) => {
        const { status, submittedAt, variables } = mutation.state;
        return (
          (status === 'pending' || status === 'success') &&
          submittedAt >= since &&
          variablesId(variables) === id
        );
      },
    }).length > 0
  );
}

/**
 * Awaitable refresh of ONE fleet record before its card reopens (§19.9.1 п. 4,
 * as `refreshCarrier`): the resource's lists refetch — joining the refetch the
 * save already started (`cancelRefetch: false`) — and the record is fetched
 * fresh by id, `[...resourceKey, 'detail', id]` (the key of `useVehicle` /
 * `useTrailer` / `useDriver`). Resolves with the record, or `null` when it is
 * gone (404 deleted, 403 out of scope) — no global toast for that: the caller
 * goes back to the table. Never rejects.
 */
export async function refreshFleetRecord<T>(
  qc: QueryClient,
  resourceKey: QueryKey,
  id: string,
  fetchOne: (id: string) => Promise<T>,
): Promise<T | null> {
  const [, detail] = await Promise.allSettled([
    qc.invalidateQueries({ queryKey: [...resourceKey, 'list'] }, { cancelRefetch: false }),
    qc.fetchQuery({
      queryKey: [...resourceKey, 'detail', id],
      queryFn: () => fetchOne(id),
      staleTime: 0,
      meta: SUPPRESS_GLOBAL_ERROR,
    }),
  ]);
  return detail.status === 'fulfilled' ? detail.value : null;
}

/**
 * The row anchor: an attribute on the identity cell's wrapper, so the page can
 * find the `<tr>` of a record (`DataTable` keeps its rows to itself).
 */
export const ROW_ANCHOR_ATTR = 'data-row-anchor';

/** Spread onto the identity cell's wrapper: `<span {...rowAnchorProps(row.id)}>`. */
export function rowAnchorProps(id: string): { 'data-row-anchor': string } {
  return { [ROW_ANCHOR_ATTR]: id } as { 'data-row-anchor': string };
}

/** `[data-row-anchor="<id>"]`, the id quoted for a CSS string. */
export function rowAnchorSelector(id: string): string {
  return `[${ROW_ANCHOR_ATTR}="${id.replace(/["\\]/g, '\\$&')}"]`;
}

/**
 * Focuses the `<tr>` holding the record's row anchor (§19.11.4 «в таблицу —
 * `<tr>` строки»). `false` when the row is not on screen (it left the list) —
 * focus then stays where the dialog put it.
 */
export function focusTableRow(root: ParentNode, id: string): boolean {
  const row = root.querySelector(rowAnchorSelector(id))?.closest('tr');
  if (!row) return false;
  row.focus();
  return true;
}

/**
 * The accessible name of a `DataTable` row (§19.11.6 A): `name`, plus the tail
 * `pendingData.rowHint` («, do uzupełnienia») when the record has catalogued
 * marks — exactly when its row badge renders. The badge inside a
 * `role="button"` row is not read with the row, so the row says it.
 */
export function withPendingRowHint(
  name: string,
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
  hint: string,
): string {
  return pendingKeysOf(entity, pendingFields).length > 0 ? `${name}${hint}` : name;
}
