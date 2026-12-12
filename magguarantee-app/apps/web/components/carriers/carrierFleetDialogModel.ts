// The framework-free side of <CarrierFleetDialog> (docs/14 §19.11.3, stage 6
// of §19.11.13): which tab is shown, what a row says (main / second line /
// accessible name), the row order, the client-side search and when it resets,
// which body state the list is in, the write gates of «Dodaj …» and of the row
// badge, and where focus lands when the dialog (re)opens. React-free (the
// component passes next-intl's `t`, the test a `createTranslator` over the
// real bundles), so `carrierFleetDialogModel.test.ts` runs in node without a
// DOM. Named `…Model.ts`, not `carrierFleetDialog.ts`: a case-only twin of
// `CarrierFleetDialog.tsx` breaks imports on Windows (W21).

import {
  formatVehicleLabel,
  vehicleLabelParts,
  type DriverDto,
  type PendingEntity,
  type TrailerDto,
  type VehicleDto,
} from '@magguarantee/shared';

import type { PendingTranslate } from '@/components/fleet/pendingDataBadgeModel';
import { pendingHeaderBadgeProps, type PendingFillBadgeProps } from '@/components/fleet/pendingFill';
import { withPendingRowHint } from '@/lib/forms/fleetEditRelay';
import { pendingKeysOf } from '@/lib/forms/pendingFields';
import {
  CARRIER_FLEET_TYPES,
  type CarrierFleetItems,
  type CarrierFleetType,
} from '@/lib/hooks/useCarrierFleet';
import { digitQueryMatches, matchesSearch, normalizeSearch } from '@/lib/search/searchText';

// ─── Types and constants ─────────────────────────────────

/**
 * `(type, row)` of a row callback as a discriminated tuple: a host narrows
 * `row` by `type` — `(type, row) => { if (type === 'vehicles') row.sideNumber }`.
 */
export type CarrierFleetRowArgs = {
  [K in CarrierFleetType]: [type: K, row: CarrierFleetItems[K]];
}[CarrierFleetType];

/** `onOpenItem` / `onFillPending` of the dialog. */
export type CarrierFleetRowHandler = (...args: CarrierFleetRowArgs) => void;

/** The pending-data entity of each fleet type. */
export const CARRIER_FLEET_ENTITY = {
  vehicles: 'vehicle',
  trailers: 'trailer',
  drivers: 'driver',
} as const satisfies Record<CarrierFleetType, PendingEntity>;

/** «Dodaj ciągnik / naczepę / kierowcę» — the onboarding chips' labels (§19.11.10). */
export const CARRIER_FLEET_ADD_KEY = {
  vehicles: 'onboardingMissing.addAction.vehicle',
  trailers: 'onboardingMissing.addAction.trailer',
  drivers: 'onboardingMissing.addAction.driver',
} as const satisfies Record<CarrierFleetType, string>;

/** What the model reads of each row type (a full DTO fits). */
export interface CarrierFleetRowSource {
  vehicles: Pick<VehicleDto, 'id' | 'active' | 'pendingFields' | 'plateNumber' | 'sideNumber' | 'type'>;
  trailers: Pick<TrailerDto, 'id' | 'active' | 'pendingFields' | 'plateNumber' | 'trailerType'>;
  drivers: Pick<DriverDto, 'id' | 'active' | 'pendingFields' | 'firstName' | 'lastName' | 'phone'>;
}

export function isCarrierFleetType(value: string): value is CarrierFleetType {
  return (CARRIER_FLEET_TYPES as readonly string[]).includes(value);
}

// ─── Title and tab ───────────────────────────────────────

/** «Flota — {carrier}»: the name, or the login when it has none (or a blank one). */
export function carrierFleetDialogTitle(
  t: PendingTranslate,
  carrier: { name: string | null; login: string },
): string {
  const name = carrier.name?.trim();
  return t('carrierFleet.title', { carrier: name ? name : carrier.login });
}

/**
 * The tab the dialog shows: the host's `tab` when the viewer may read it,
 * otherwise the first readable one in the strip order (a tab without its
 * `<type>.read` is not rendered, §19.11.9), `null` with none. The host's own
 * state is not touched — the next tab click reports the real choice.
 */
export function carrierFleetDialogTab(
  requested: CarrierFleetType,
  fleet: Record<CarrierFleetType, { canRead: boolean }>,
): CarrierFleetType | null {
  if (fleet[requested].canRead) return requested;
  return CARRIER_FLEET_TYPES.find((type) => fleet[type].canRead) ?? null;
}

// ─── Rows ────────────────────────────────────────────────

/** What a row shows, how it sorts and what the search reads (§19.11.3). */
export interface CarrierFleetRowFacts {
  id: string;
  active: boolean;
  /**
   * Catalogued marks (`pendingKeysOf`) — exactly when the row's «Do
   * uzupełnienia» badge renders and its name gets the `rowHint` tail. Any row,
   * inactive ones included (§19.11.1).
   */
  marked: boolean;
  /** Main text as a string: `formatVehicleLabel` / plate / «first last». */
  label: string;
  /** Accessible name of the row button: `label` + `pendingData.rowHint` when marked (§19.11.6 B). */
  name: string;
  /** The `text-xs` second text, or `null` — none, or its field is marked (the badge says it). */
  secondary: string | null;
  /** Main text the group is sorted by — a tractor: its plate (`vehicleLabelParts`' primary). */
  sortKey: string;
  /** Tie-break after `sortKey` (a tractor: its plate — now equal to `sortKey`), then the id. */
  tieKey: string;
  /** Normalized search texts (`normalizeSearch`, `lib/search/`), each also without spaces. */
  haystack: readonly string[];
  /** A driver's phone as digits — matched by a phone-like query. */
  phoneDigits: string | null;
}

type RowFactsBuilders = {
  [K in CarrierFleetType]: (row: CarrierFleetRowSource[K], rowHint: string) => CarrierFleetRowFacts;
};

function isMarked(entity: PendingEntity, pendingFields: readonly string[] | null | undefined): boolean {
  return pendingKeysOf(entity, pendingFields).length > 0;
}

/**
 * Normalized texts plus their space-free twins («WGM 1234A» is found by
 * «wgm1234a»). Only spaces are dropped here, not the wider `gluedTwin` of
 * `lib/search/` — the «Flota» rule stays as it was (docs/14 §26.7).
 */
function haystackOf(texts: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    const normal = normalizeSearch(text ?? '');
    if (normal === '') continue;
    out.push(normal);
    const compact = normal.replace(/ /g, '');
    if (compact !== normal) out.push(compact);
  }
  return out;
}

/** «[XL] Firanka», or the name alone without a short code. */
export function trailerTypeLabel(trailerType: { name: string; shortCode: string | null }): string {
  return trailerType.shortCode ? `[${trailerType.shortCode}] ${trailerType.name}` : trailerType.name;
}

/** «firstName lastName», without a stray space when one half is blank. */
export function driverFullName(driver: { firstName: string; lastName: string }): string {
  return [driver.firstName.trim(), driver.lastName.trim()].filter(Boolean).join(' ');
}

/**
 * The facts of a row per type (§19.11.3 «Строка»):
 *   - Ciągnik — `<VehicleLabel stacked>` (plate large, side number under it);
 *     second text `type`; sorted by the plate; searched by both numbers;
 *   - Naczepa — the plate; second text `[shortCode] name`; searched by plate;
 *   - Kierowca — `firstName lastName`; second text `phone`; searched by both
 *     names and the phone.
 * A second text whose field is marked is `null` — the badge says it.
 */
export const carrierFleetRowFacts: RowFactsBuilders = {
  vehicles: (vehicle, rowHint) => {
    const label = formatVehicleLabel(vehicle);
    return {
      id: vehicle.id,
      active: vehicle.active,
      marked: isMarked('vehicle', vehicle.pendingFields),
      label,
      name: withPendingRowHint(label, 'vehicle', vehicle.pendingFields, rowHint),
      secondary: vehicle.pendingFields.includes('type') ? null : vehicle.type,
      sortKey: vehicleLabelParts(vehicle).primary,
      tieKey: vehicle.plateNumber.trim(),
      haystack: haystackOf([vehicle.sideNumber, vehicle.plateNumber]),
      phoneDigits: null,
    };
  },
  trailers: (trailer, rowHint) => {
    const label = trailer.plateNumber.trim();
    return {
      id: trailer.id,
      active: trailer.active,
      marked: isMarked('trailer', trailer.pendingFields),
      label,
      name: withPendingRowHint(label, 'trailer', trailer.pendingFields, rowHint),
      secondary: trailer.pendingFields.includes('trailerTypeId') ? null : trailerTypeLabel(trailer.trailerType),
      sortKey: label,
      tieKey: '',
      haystack: haystackOf([trailer.plateNumber]),
      phoneDigits: null,
    };
  },
  drivers: (driver, rowHint) => {
    const label = driverFullName(driver);
    const phoneMarked = driver.pendingFields.includes('phone');
    const phone = driver.phone.trim();
    return {
      id: driver.id,
      active: driver.active,
      marked: isMarked('driver', driver.pendingFields),
      label,
      name: withPendingRowHint(label, 'driver', driver.pendingFields, rowHint),
      secondary: phoneMarked || phone === '' ? null : phone,
      sortKey: label,
      tieKey: '',
      haystack: haystackOf([label]),
      phoneDigits: phoneMarked ? null : phone.replace(/\D/g, '') || null,
    };
  },
};

// ─── Order ───────────────────────────────────────────────

/**
 * The row's group (decisions 5, 6): 0 active with marks, 1 active, 2 inactive
 * with marks, 3 inactive. The marker counts only group 0 (`pendingFleet`,
 * §19.11.1); group 2 still has its badge — something to complete, not
 * something that blocks a new departure.
 */
export function carrierFleetRowGroup(facts: Pick<CarrierFleetRowFacts, 'active' | 'marked'>): 0 | 1 | 2 | 3 {
  if (facts.active) return facts.marked ? 0 : 1;
  return facts.marked ? 2 : 3;
}

/** `localeCompare(…, 'pl', { numeric: true })` as one collator: «9» < «10» < «117», «L» < «Ł». */
const COLLATOR = new Intl.Collator('pl', { numeric: true });

/** Group, then the main text, then the tie key, then the id (a stable, total order). */
export function compareCarrierFleetRows(a: CarrierFleetRowFacts, b: CarrierFleetRowFacts): number {
  return (
    carrierFleetRowGroup(a) - carrierFleetRowGroup(b) ||
    COLLATOR.compare(a.sortKey, b.sortKey) ||
    COLLATOR.compare(a.tieKey, b.tieKey) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** A sorted copy (the api hands «newest first»; for finding by eye that is worse). */
export function sortCarrierFleetRows<T extends { facts: CarrierFleetRowFacts }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => compareCarrierFleetRows(a.facts, b.facts));
}

// ─── Search ──────────────────────────────────────────────
//
// The normalization, the «every word» match and the digit path live in
// `lib/search/searchText.ts` (docs/14 §26.7; `normalizeSearch` is the former
// `normalizeFleetSearch`). The phone pattern below stays this dialog's own.

/** A query made of digits and phone punctuation only — compared digit by digit. */
const PHONE_QUERY = /^[\d +\-().\/]+$/;

/**
 * Whether a row matches the search (client-side, over the loaded rows):
 *   - an empty query matches everything;
 *   - every word of the query is found in one of the row's texts — words in
 *     any order («zielinska anna»), a plate with or without its spaces;
 *   - or, for a driver, a phone-like query is found in the phone's digits
 *     («600 123 456», «+48600123456»).
 */
export function carrierFleetRowMatches(
  facts: Pick<CarrierFleetRowFacts, 'haystack' | 'phoneDigits'>,
  query: string,
): boolean {
  const q = normalizeSearch(query);
  if (q === '') return true;
  if (digitQueryMatches(facts.phoneDigits, q, PHONE_QUERY)) return true;
  return matchesSearch(facts.haystack, q);
}

export function filterCarrierFleetRows<T extends { facts: CarrierFleetRowFacts }>(
  rows: readonly T[],
  query: string,
): T[] {
  if (normalizeSearch(query) === '') return [...rows];
  return rows.filter((row) => carrierFleetRowMatches(row.facts, query));
}

/**
 * The search lives in one «scope»: the shown tab while the dialog is open,
 * `null` while it is closed. A new scope empties it — on a tab change and on
 * every (re)open, the return from a card or a form included (§19.11.3,
 * §19.11.4): closing passes through `null`, so even the same tab starts empty.
 */
export function carrierFleetSearchScope(open: boolean, tab: CarrierFleetType | null): CarrierFleetType | null {
  return open ? tab : null;
}

export interface CarrierFleetSearch {
  scope: CarrierFleetType | null;
  value: string;
}

/** The search for `scope`: the same object while the scope holds, an empty one after it changed. */
export function carrierFleetSearchFor(
  search: CarrierFleetSearch,
  scope: CarrierFleetType | null,
): CarrierFleetSearch {
  return search.scope === scope ? search : { scope, value: '' };
}

// ─── Body state ──────────────────────────────────────────

/**
 * What the list area shows (§19.11.3 «Состояния»):
 *   - `loading` — 4 skeleton rows;
 *   - `error` — the request failed and there is nothing to show: <ErrorState>;
 *   - `empty` — the carrier has no record of the type: <EmptyState> (+ «Dodaj …»);
 *   - `noResults` — rows exist, the search hides them all: `SearchX` + «Wyczyść filtry»;
 *   - `rows` — the list.
 */
export type CarrierFleetBodyState = 'loading' | 'error' | 'empty' | 'noResults' | 'rows';

export function carrierFleetBodyState(input: {
  isLoading: boolean;
  isError: boolean;
  /** Loaded rows (`items.length`). */
  total: number;
  /** Rows left after the search. */
  shown: number;
}): CarrierFleetBodyState {
  if (input.isLoading) return 'loading';
  if (input.total === 0) return input.isError ? 'error' : 'empty';
  return input.shown === 0 ? 'noResults' : 'rows';
}

/**
 * A failed refetch over rows still on screen: the compact <ErrorState
 * variant="banner"> above them, as `DataTable` does — not the block, which
 * would hide the list the user is looking at.
 */
export function carrierFleetStaleBanner(state: CarrierFleetBodyState, isError: boolean): boolean {
  return isError && (state === 'rows' || state === 'noResults');
}

/** «Pokazano pierwsze 100 pozycji.» — past the page (`nextCursor !== null`), under a list or a search miss. */
export function carrierFleetLimitNotice(state: CarrierFleetBodyState, overflow: boolean): boolean {
  return overflow && (state === 'rows' || state === 'noResults');
}

// ─── Write gates (§19.11.9) ──────────────────────────────

/**
 * A write action of the dialog — «Dodaj …» (`onAdd`) or the row badge
 * (`onFillPending`): the host's callback only with `fleet.write`; otherwise
 * `undefined` — no «Dodaj», a static badge.
 */
export function carrierFleetWriteAction<F>(canWrite: boolean, action: F | undefined): F | undefined {
  return canWrite && action ? action : undefined;
}

/**
 * The row badge: a button that asks for the FIRST marked field (`fill` —
 * already gated and bound to the row) when the record has catalogued marks of
 * its own; otherwise `{}` — the static badge (or none). The stage-3 rule of a
 * card header badge (`pendingHeaderBadgeProps`).
 */
export function carrierFleetBadgeProps(
  fill: (() => void) | undefined,
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
): PendingFillBadgeProps {
  return pendingHeaderBadgeProps(fill && (() => fill()), entity, pendingFields);
}

// ─── Focus on (re)open (§19.11.4) ────────────────────────

/** Where the host wants focus when the dialog opens: a row's main button or its badge. */
export interface CarrierFleetFocusRequest {
  type: CarrierFleetType;
  /** The record id. */
  id: string;
  target: 'row' | 'badge';
}

/** The DOM id of a row's main button / badge — unique per dialog (`baseId` from `useId`). */
export function carrierFleetElementId(
  baseId: string,
  type: CarrierFleetType,
  id: string,
  target: 'row' | 'badge',
): string {
  return `${baseId}-${type}-${target}-${id}`;
}

/**
 * The elements to try, in order: the badge (when the user left from it), then
 * the row's main button. A request for another tab than the shown one tries
 * nothing. The component then falls back to the selected tab.
 */
export function carrierFleetFocusIds(
  baseId: string,
  tab: CarrierFleetType | null,
  request: CarrierFleetFocusRequest | null | undefined,
): string[] {
  if (!request || request.type !== tab) return [];
  const row = carrierFleetElementId(baseId, request.type, request.id, 'row');
  if (request.target === 'row') return [row];
  return [carrierFleetElementId(baseId, request.type, request.id, 'badge'), row];
}

/** The first id that `lookup` resolves to a focusable element, or `null`. */
export function firstFocusable<E>(ids: readonly string[], lookup: (id: string) => E | null): E | null {
  for (const id of ids) {
    const element = lookup(id);
    if (element !== null) return element;
  }
  return null;
}
