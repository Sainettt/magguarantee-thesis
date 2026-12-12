// The chain of `/employee/carriers` (docs/14 §19.11.4, stages 7–8 of
// §19.11.13) — the framework-free half. The page holds ONE state «what is
// open + what it keeps of its parents», never a flag per dialog (§6.0: one
// dialog at a time):
//
//   carrier card → fleet dialog (tab) → item card (type, id) → item form
//
// plus the §19.9.1 relay of the card (a «Brak: …» chip → the single create
// form, a «Brakujące dokumenty» row → the upload dialog), which is the same
// «form under the carrier card» step. Stage 8 wires every «Do uzupełnienia»
// of the page into it (§19.11.5): the card's badges → the carrier form → the
// card; the carrier ROW badge → the carrier form (case 1) or the fleet dialog
// (case 2) without the card first → back to the table, focus on the row; a
// fleet row's badge → the item form → the fleet dialog; an item card's badges
// → the item form → the card. React-free, so `carrierChainModel.test.ts` pins
// the transitions, the returns, the refetch before a return and the focus
// rules in node, without a DOM.
//
// What is decided here:
//   - `carrierChainReducer` — every synchronous step: open a level, go one
//     level up (×, Esc, «Zamknij» / «Wstecz»), switch the tab, start a form;
//   - `carrierChainReturn` — where a closing form / upload dialog hands over,
//     at once («Anuluj») or after the refetch (a save), and
//     `carrierChainAfterRefresh` — the item card, or its fleet tab when the
//     record is gone;
//   - `refreshCarrierChain` — that refetch (§19.9.1 п. 4) plus one TanStack
//     notification hop, so the parent opens on fresh rows (W17);
//   - `carrierChainView` — which dialog is open and with what;
//   - `carrierChainItemRecord` — the record an item card shows (live row, or
//     the copy refetched by id when it is newer; a primer while none);
//   - `carrierCardFocusTarget` — where focus goes when the carrier card opens;
//   - `carrierRowBadgeAction` / `carrierRowBadgeProps` / `carrierRowAriaLabel`
//     — the carrier row's badge (cases 1–3 of §19.11.5) and the row's name.
// Named `…Model.ts` like its siblings (W21).

import type { QueryClient } from '@tanstack/react-query';
import type { CarrierDto, CarrierMissingDocument } from '@magguarantee/shared';

import type { PendingBadgeAction } from '@/components/fleet/pendingDataBadgeModel';
import { pendingFleetTotal } from '@/components/fleet/pendingDataLabels';
import {
  cardReturnAfterRefresh,
  fleetEditReturn,
  fresherRecord,
  refreshFleetRecord,
  type FleetEditOutcome,
} from '@/lib/forms/fleetEditRelay';
import { pendingKeysOf } from '@/lib/forms/pendingFields';
import { PENDING_JUMP_FIRST, type PendingJumpRequest } from '@/lib/forms/pendingJump';
import {
  CARRIER_FLEET_TYPES,
  carrierFleetListKey,
  type CarrierFleetItems,
  type CarrierFleetType,
} from '@/lib/hooks/useCarrierFleet';
import { DRIVERS_KEY } from '@/lib/hooks/useDrivers';
import { TRAILERS_KEY } from '@/lib/hooks/useTrailers';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';

import type { CarrierFleetFocusRequest, CarrierFleetRowArgs } from './carrierFleetDialogModel';
import type { MissingFleetEntity } from './onboardingMissing';

// ─── State ───────────────────────────────────────────────

/** What the carrier card handed over to (§19.9.1) — a brak of the card. */
export type CarrierCardTask =
  | { kind: 'fleet'; entity: MissingFleetEntity }
  | { kind: 'document'; item: CarrierMissingDocument };

/** A fleet record of the chain — its tab is its type. */
export interface CarrierChainItem {
  type: CarrierFleetType;
  id: string;
}

/**
 * Where focus goes when the carrier card opens (read at open):
 *   - `null` — the card's default (braki first, §19.9.6 / W37);
 *   - a fleet type — back from the fleet dialog: that strip button;
 *   - `'pending'` — back from the carrier form a «Do uzupełnienia» badge of
 *     the card opened: the first remaining badge (the header one), none → the
 *     default (§19.11.4).
 */
export type CarrierCardFocus = CarrierFleetType | 'pending' | null;

/**
 * The open level and what it keeps of its parents. Every level under the
 * fleet dialog keeps `from` — the strip button the dialog was opened from —
 * so the way back up lands on it (§19.11.4); an item level's fleet tab is the
 * item's type.
 */
export type CarrierChainLevel =
  /** The carrier card; `focus` is read when it opens. */
  | { level: 'carrier'; focus: CarrierCardFocus }
  /**
   * The carrier form at a «Do uzupełnienia» field (`field`, §19.11.7) — from a
   * badge of the card (`back: 'card'`) or the row badge, case 1 of §19.11.5
   * (`back: 'table'`). The card's «Edytuj» is not a level: it opens the
   * page's edit sheet and returns to the table, as before (decision 15).
   */
  | { level: 'carrierEdit'; back: 'card' | 'table'; field: PendingJumpRequest }
  /** §19.9.1 — the single create of a «Brak: …» chip, or the upload of a missing document. */
  | { level: 'cardTask'; task: CarrierCardTask }
  /** The fleet dialog on `tab`; `focus` is read when it opens (`focusOnOpen`). */
  | { level: 'fleet'; from: CarrierFleetType; tab: CarrierFleetType; focus: CarrierFleetFocusRequest | null }
  /** An item card (the editable `VehicleDetailModal` / `TrailerDetailModal` / `DriverDetailModal`). */
  | { level: 'item'; from: CarrierFleetType; item: CarrierChainItem }
  /**
   * The item's edit form: from its card — «Edytuj» (`field: null`) or a
   * badge (`field`), `back: 'item'` — or from the badge of its fleet row
   * (`back: 'fleet'`, `field: 'first'`).
   */
  | {
      level: 'itemEdit';
      from: CarrierFleetType;
      item: CarrierChainItem;
      back: 'item' | 'fleet';
      field: PendingJumpRequest | null;
    }
  /** A create form (`lockedCarrier`), from «Dodaj …» of the fleet dialog. */
  | { level: 'itemCreate'; from: CarrierFleetType; type: CarrierFleetType };

export interface CarrierChain {
  /**
   * The chain's carrier. Kept after the chain closes: the card, the fleet
   * dialog and the forms stay mounted closed, so the next open gets the
   * dialog's initial focus (W6).
   */
  carrierId: string | null;
  /** What is open; `null` — only the table. */
  open: CarrierChainLevel | null;
  /**
   * `false` while a save's return waits for its refetch: nothing is drawn,
   * but the chain is alive — the fleet lists stay enabled, so the
   * invalidation refetches them.
   */
  shown: boolean;
  /**
   * The chain began at the carrier ROW's «Do uzupełnienia» badge (§19.11.5
   * cases 1–2), not at the row. Every dialog of it hands focus back to that
   * badge — which a save may remove — so the way back to the table focuses
   * the row's `<tr>` (`tableFocus`).
   */
  fromRowBadge: boolean;
  /**
   * One-shot: back in the table, focus this carrier's `<tr>` (§19.11.4 «в
   * таблицу — `<tr>` строки»). Set when a chain begun at the row badge
   * closes; any other action of the page (`abandon`) drops it.
   */
  tableFocus: { id: string } | null;
}

export const CARRIER_CHAIN_CLOSED: CarrierChain = {
  carrierId: null,
  open: null,
  shown: true,
  fromRowBadge: false,
  tableFocus: null,
};

/** The fleet type of a «Brak: …» chip. */
export const CARRIER_FLEET_TYPE_OF: Record<MissingFleetEntity, CarrierFleetType> = {
  vehicle: 'vehicles',
  trailer: 'trailers',
  driver: 'drivers',
};

// ─── Transitions ─────────────────────────────────────────

export type CarrierChainEvent =
  /** A table row — the carrier card; a new chain. */
  | { type: 'openCarrier'; carrierId: string }
  /** The row badge, case 1 of §19.11.5 — the carrier form at the first marked field, no card; a new chain. */
  | { type: 'fillCarrierFromRow'; carrierId: string }
  /** The row badge, case 2 of §19.11.5 — the fleet dialog on `tab`, the card (not shown) its parent; a new chain. */
  | { type: 'openFleetFromRow'; carrierId: string; tab: CarrierFleetType }
  /** ×, Esc, the overlay, «Zamknij» / «Wstecz» of the open card or dialog — one level up. */
  | { type: 'up' }
  /** A strip button — the fleet dialog on its tab. */
  | { type: 'openFleet'; tab: CarrierFleetType }
  /** A tab of the fleet dialog. */
  | { type: 'tab'; tab: CarrierFleetType }
  /** A row of the fleet dialog — its item card. */
  | { type: 'openItem'; item: CarrierChainItem }
  /** «Edytuj» of the item card (only with `fleet.write`). */
  | { type: 'editItem'; item: CarrierChainItem }
  /** A «Do uzupełnienia» of the carrier card (the card gates `carriers.write`) — the carrier form at `field`. */
  | { type: 'fillCarrier'; field: PendingJumpRequest }
  /**
   * A «Do uzupełnienia» of the open item card (`field` — its key or `'first'`)
   * or of a fleet row (`'first'`); the card / the dialog gates `fleet.write`.
   */
  | { type: 'fillItem'; item: CarrierChainItem; field: PendingJumpRequest }
  /** «Dodaj …» of the fleet dialog (the dialog gates `fleet.write`). */
  | { type: 'addItem'; itemType: CarrierFleetType }
  /** A brak of the carrier card (§19.9.1). */
  | { type: 'startTask'; task: CarrierCardTask }
  /** A save's return: the target level, drawn only after the refetch (`show`). */
  | { type: 'await'; to: CarrierChainLevel }
  /** A return arrives — the target level, drawn now; `null` — the table. */
  | { type: 'show'; to: CarrierChainLevel | null }
  /** Another action of the page: a return still waiting (and a pending row focus) is dropped (the ticket). */
  | { type: 'abandon' };

/** ×, Esc, the overlay and «Zamknij» / «Wstecz» — one level up (decision 9). Forms close through `carrierChainReturn`. */
export function carrierChainUp(open: CarrierChainLevel): CarrierChainLevel | null {
  switch (open.level) {
    case 'carrier':
      return null;
    case 'fleet':
      return { level: 'carrier', focus: open.from };
    case 'item':
      return {
        level: 'fleet',
        from: open.from,
        tab: open.item.type,
        focus: { type: open.item.type, id: open.item.id, target: 'row' },
      };
    case 'carrierEdit':
    case 'cardTask':
    case 'itemEdit':
    case 'itemCreate':
      return open;
  }
}

function sameItem(a: CarrierChainItem | null | undefined, b: CarrierChainItem): boolean {
  if (!a) return false;
  return a.type === b.type && a.id === b.id;
}

/** A new chain for `carrierId`, drawn at `open`. */
function newChain(carrierId: string, open: CarrierChainLevel, fromRowBadge: boolean): CarrierChain {
  return { carrierId, open, shown: true, fromRowBadge, tableFocus: null };
}

/** The table again; a chain begun at the row badge asks for the row's `<tr>`. */
function closeToTable(state: CarrierChain): CarrierChain {
  const tableFocus = state.fromRowBadge && state.carrierId !== null ? { id: state.carrierId } : null;
  return { ...state, open: null, shown: true, tableFocus };
}

/**
 * Every synchronous step of the chain. An event that does not fit the open
 * level returns the SAME state (nothing happens). `editItem` is also taken one
 * level up, on the fleet dialog that `up` has just put back for the same row:
 * `EntityDetailModal`'s «Edytuj» closes the card (`onOpenChange(false)`) right
 * before it calls `onEdit`. A badge never closes its card itself (stage 3):
 * `fillCarrier` / `fillItem` are taken on the open card or fleet dialog.
 */
export function carrierChainReducer(state: CarrierChain, event: CarrierChainEvent): CarrierChain {
  const open = state.shown ? state.open : null;
  switch (event.type) {
    case 'openCarrier':
      return newChain(event.carrierId, { level: 'carrier', focus: null }, false);
    case 'fillCarrierFromRow':
      return newChain(
        event.carrierId,
        { level: 'carrierEdit', back: 'table', field: PENDING_JUMP_FIRST },
        true,
      );
    case 'openFleetFromRow':
      return newChain(event.carrierId, { level: 'fleet', from: event.tab, tab: event.tab, focus: null }, true);
    case 'up': {
      if (open === null) return state;
      const next = carrierChainUp(open);
      if (next === open) return state;
      return next === null ? closeToTable(state) : { ...state, open: next };
    }
    case 'openFleet':
      if (open?.level !== 'carrier') return state;
      return { ...state, open: { level: 'fleet', from: event.tab, tab: event.tab, focus: null } };
    case 'tab':
      if (open?.level !== 'fleet' || open.tab === event.tab) return state;
      return { ...state, open: { ...open, tab: event.tab, focus: null } };
    case 'openItem':
      if (open?.level !== 'fleet') return state;
      return { ...state, open: { level: 'item', from: open.from, item: event.item } };
    case 'editItem': {
      const fromCard = open?.level === 'item' && sameItem(open.item, event.item);
      const fromClosingCard =
        open?.level === 'fleet' && open.focus?.target === 'row' && sameItem(open.focus, event.item);
      if (open === null || (!fromCard && !fromClosingCard)) return state;
      if (open.level !== 'item' && open.level !== 'fleet') return state;
      return {
        ...state,
        open: { level: 'itemEdit', from: open.from, item: event.item, back: 'item', field: null },
      };
    }
    case 'fillCarrier':
      if (open?.level !== 'carrier') return state;
      return { ...state, open: { level: 'carrierEdit', back: 'card', field: event.field } };
    case 'fillItem':
      // The item card's own badge → back to that card; a fleet row's → back to the dialog.
      if (open?.level === 'item' && sameItem(open.item, event.item)) {
        return {
          ...state,
          open: { level: 'itemEdit', from: open.from, item: event.item, back: 'item', field: event.field },
        };
      }
      if (open?.level === 'fleet') {
        return {
          ...state,
          open: { level: 'itemEdit', from: open.from, item: event.item, back: 'fleet', field: event.field },
        };
      }
      return state;
    case 'addItem':
      if (open?.level !== 'fleet') return state;
      return { ...state, open: { level: 'itemCreate', from: open.from, type: event.itemType } };
    case 'startTask':
      if (open?.level !== 'carrier') return state;
      return { ...state, open: { level: 'cardTask', task: event.task } };
    case 'await':
      if (state.carrierId === null) return state;
      return { ...state, open: event.to, shown: false };
    case 'show':
      if (state.carrierId === null) return state;
      return event.to === null ? closeToTable(state) : { ...state, open: event.to, shown: true };
    case 'abandon':
      if (!state.shown) return { ...state, open: null, shown: true, tableFocus: null };
      return state.tableFocus === null ? state : { ...state, tableFocus: null };
  }
}

// ─── Returns of the forms ────────────────────────────────

/** Where a closing form hands over, and whether only after the refetch. */
export interface CarrierChainReturn {
  /** The level to open; `null` — the table (never waits). */
  to: CarrierChainLevel | null;
  /** `true` — after `refreshCarrierChain` (a save, §19.9.1 п. 4); `false` — at once. */
  wait: boolean;
}

/**
 * §19.11.4 — the step after a form of the chain (or the upload dialog):
 *   - a brak of the carrier card → the carrier card (as §19.9.1 always did);
 *   - the carrier form a badge of the card opened → the REFRESHED card, focus
 *     on the first remaining badge: a cancel at once, a save after the refetch;
 *   - the carrier form of the row badge (case 1) → the table, at once on a
 *     save too (as a fleet page's row badge, `fleetEditReturn('rowBadge', …)`:
 *     no dialog to reopen); the row's `<tr>` takes focus (`tableFocus`);
 *   - the item's edit form from its card («Edytuj» or a badge) → that card
 *     (decision 10). Like a card badge of the fleet pages
 *     (`fleetEditReturn('cardBadge', …)`, stage 4): a cancel at once while the
 *     record is still a row of the carrier's list (`inList`), otherwise — and
 *     after a save — once it is refetched;
 *   - the item's edit form from its fleet row's badge → the fleet dialog, same
 *     tab, focus on that badge (gone → the row, stage 6): a cancel at once, a
 *     save after the refetch;
 *   - a create of «Dodaj …» → the fleet dialog, same tab; a save puts focus on
 *     the new row (`createdId`), a cancel asks for nothing (the selected tab).
 * `null` — the level is not a form.
 */
export function carrierChainReturn(
  open: CarrierChainLevel,
  outcome: FleetEditOutcome,
  context: { inList: boolean; createdId?: string | null },
): CarrierChainReturn | null {
  switch (open.level) {
    case 'cardTask':
      return { to: { level: 'carrier', focus: null }, wait: outcome === 'saved' };
    case 'carrierEdit':
      return open.back === 'card'
        ? { to: { level: 'carrier', focus: 'pending' }, wait: outcome === 'saved' }
        : { to: null, wait: false };
    case 'itemEdit':
      if (open.back === 'fleet') {
        return {
          to: {
            level: 'fleet',
            from: open.from,
            tab: open.item.type,
            focus: { type: open.item.type, id: open.item.id, target: 'badge' },
          },
          wait: outcome === 'saved',
        };
      }
      return {
        to: { level: 'item', from: open.from, item: open.item },
        wait: fleetEditReturn('cardBadge', outcome, context.inList) === 'cardAfterRefresh',
      };
    case 'itemCreate': {
      const focus: CarrierFleetFocusRequest | null =
        outcome === 'saved' && context.createdId
          ? { type: open.type, id: context.createdId, target: 'row' }
          : null;
      return { to: { level: 'fleet', from: open.from, tab: open.type, focus }, wait: outcome === 'saved' };
    }
    case 'carrier':
    case 'fleet':
    case 'item':
      return null;
  }
}

/**
 * After the refetch: an item card opens only for a record that came back AND
 * still belongs to the chain's carrier; gone (deleted, out of scope — 404 /
 * 403, or moved to another carrier) → the fleet dialog on the record's tab, no
 * toast (the row is gone too) and no row to focus (the selected tab). Any other
 * target is unchanged — the fleet dialog of a fleet row's badge included: its
 * badge request falls back to the row, a gone row to the tab (stage 6).
 */
export function carrierChainAfterRefresh(
  to: CarrierChainLevel,
  found: CarrierFleetRowArgs | null,
  carrierId: string,
): CarrierChainLevel {
  if (to.level !== 'item') return to;
  const record =
    found !== null &&
    found[0] === to.item.type &&
    found[1].id === to.item.id &&
    found[1].carrierId === carrierId
      ? found[1]
      : null;
  return cardReturnAfterRefresh(record).to === 'card'
    ? to
    : { level: 'fleet', from: to.from, tab: to.item.type, focus: null };
}

// ─── The refetch before a return ─────────────────────────

/** What a save's return refetches before the parent opens. The carrier always. */
export interface CarrierChainRefreshPlan {
  /**
   * The type's per-carrier list (`carrierFleetListKey`) — a create: the new
   * row, the strip / tab count; an edit from a fleet row: that row's badge.
   */
  list: CarrierFleetType | null;
  /** The record by id — an edit from its card: the card reopens on it (`refreshFleetRecord`). */
  record: CarrierChainItem | null;
}

export function carrierChainRefreshPlan(open: CarrierChainLevel): CarrierChainRefreshPlan | null {
  switch (open.level) {
    case 'cardTask':
      return {
        list: open.task.kind === 'fleet' ? CARRIER_FLEET_TYPE_OF[open.task.entity] : null,
        record: null,
      };
    case 'carrierEdit':
      // The carrier only (`refreshCarrier`): the card reopens on it.
      return { list: null, record: null };
    case 'itemEdit':
      return open.back === 'fleet'
        ? { list: open.item.type, record: null }
        : { list: null, record: open.item };
    case 'itemCreate':
      return { list: open.type, record: null };
    case 'carrier':
    case 'fleet':
    case 'item':
      return null;
  }
}

/** `VEHICLES_KEY` / `TRAILERS_KEY` / `DRIVERS_KEY` — the resource keys `refreshFleetRecord` works on. */
export const CARRIER_FLEET_RESOURCE_KEY = {
  vehicles: VEHICLES_KEY,
  trailers: TRAILERS_KEY,
  drivers: DRIVERS_KEY,
} as const satisfies Record<CarrierFleetType, readonly string[]>;

export interface CarrierChainRefreshDeps {
  /** `refreshCarrier` of `useCarriers` (awaitable, never rejects). */
  refreshCarrier: (qc: QueryClient, id: string) => Promise<void>;
  /** `getVehicle` / `getTrailer` / `getDriver`. */
  fetchOne: { [K in CarrierFleetType]: (id: string) => Promise<CarrierFleetItems[K]> };
}

async function refreshChainRecord(
  qc: QueryClient,
  item: CarrierChainItem,
  fetchOne: CarrierChainRefreshDeps['fetchOne'],
): Promise<CarrierFleetRowArgs | null> {
  switch (item.type) {
    case 'vehicles': {
      const found = await refreshFleetRecord(qc, CARRIER_FLEET_RESOURCE_KEY.vehicles, item.id, fetchOne.vehicles);
      return found ? ['vehicles', found] : null;
    }
    case 'trailers': {
      const found = await refreshFleetRecord(qc, CARRIER_FLEET_RESOURCE_KEY.trailers, item.id, fetchOne.trailers);
      return found ? ['trailers', found] : null;
    }
    case 'drivers': {
      const found = await refreshFleetRecord(qc, CARRIER_FLEET_RESOURCE_KEY.drivers, item.id, fetchOne.drivers);
      return found ? ['drivers', found] : null;
    }
  }
}

/**
 * One macrotask. A `useQuery` hook subscribes through
 * `notifyManager.batchCalls`, which hands a result over in `setTimeout(0)`
 * (TanStack's default scheduler): the hook sees refetched rows one task AFTER
 * the refetch promise resolved (the lag of W17). Waiting for this hop lets the
 * parent open on the fresh rows — the fleet dialog finds the new row to focus,
 * the cards do not blink a fixed brak.
 */
export function afterQueryNotifications(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * §19.9.1 п. 4 for the chain: the carrier (markers, chips), the plan's list
 * and record — each joining a refetch the save already started — then the
 * notification hop. Resolves with the record refetched by id (`null` — gone,
 * or no record in the plan). Never rejects.
 */
export async function refreshCarrierChain(
  qc: QueryClient,
  plan: CarrierChainRefreshPlan,
  carrierId: string,
  deps: CarrierChainRefreshDeps,
): Promise<CarrierFleetRowArgs | null> {
  const [, , found] = await Promise.all([
    deps.refreshCarrier(qc, carrierId).catch(() => undefined),
    plan.list
      ? qc
          .invalidateQueries({ queryKey: carrierFleetListKey(plan.list, carrierId) }, { cancelRefetch: false })
          .catch(() => undefined)
      : undefined,
    plan.record ? refreshChainRecord(qc, plan.record, deps.fetchOne).catch(() => null) : null,
  ]);
  await afterQueryNotifications();
  return found;
}

/**
 * The «ticket» of a waiting return (§19.11.4): `take()` when the return
 * starts, `valid(ticket)` when its refetch is back. Any other action of the
 * page calls `cancel()` — the return is dropped.
 */
export function returnTickets(): {
  take: () => number;
  cancel: () => void;
  valid: (ticket: number) => boolean;
} {
  let current = 0;
  return {
    take: () => ++current,
    cancel: () => {
      current += 1;
    },
    valid: (ticket) => ticket === current,
  };
}

// ─── What is drawn ───────────────────────────────────────

export interface CarrierChainView {
  /** The carrier card. */
  card: boolean;
  /** Its focus request, read when it opens. */
  cardFocus: CarrierCardFocus;
  /** The open carrier form's `focusPendingField` (§19.11.7); `null` — the chain's carrier form is closed. */
  carrierForm: PendingJumpRequest | null;
  /** The fleet dialog. */
  fleet: boolean;
  /** Its tab (meaningful while it or a level under it is in play). */
  fleetTab: CarrierFleetType;
  /** Its `focusOnOpen`. */
  fleetFocus: CarrierFleetFocusRequest | null;
  /** The open item card's type. */
  item: CarrierFleetType | null;
  /**
   * The open fleet form: a create (chip or «Dodaj …», `lockedCarrier`) or the
   * item's edit; `field` — its `focusPendingField` (a badge opened it).
   */
  form: { type: CarrierFleetType; mode: 'create' | 'edit'; field: PendingJumpRequest | null } | null;
  /** The open upload dialog's document. */
  document: CarrierMissingDocument | null;
  /**
   * `useCarrierFleet` runs — while ANY level is open or a return waits (stage 6
   * note 2), except the carrier form of the row badge (case 1): it goes back to
   * the table, no level of it shows the fleet.
   */
  fleetEnabled: boolean;
}

function chainTab(open: CarrierChainLevel | null): CarrierFleetType {
  switch (open?.level) {
    case 'fleet':
      return open.tab;
    case 'item':
    case 'itemEdit':
      return open.item.type;
    case 'itemCreate':
      return open.type;
    default:
      return CARRIER_FLEET_TYPES[0];
  }
}

function chainForm(open: CarrierChainLevel | null): CarrierChainView['form'] {
  switch (open?.level) {
    case 'itemEdit':
      return { type: open.item.type, mode: 'edit', field: open.field };
    case 'itemCreate':
      return { type: open.type, mode: 'create', field: null };
    case 'cardTask':
      return open.task.kind === 'fleet'
        ? { type: CARRIER_FLEET_TYPE_OF[open.task.entity], mode: 'create', field: null }
        : null;
    default:
      return null;
  }
}

/** Exactly one of card / carrier form / fleet / item / form / document while shown; none while a return waits. */
export function carrierChainView(chain: CarrierChain): CarrierChainView {
  const open = chain.shown ? chain.open : null;
  const tableOnly = chain.open?.level === 'carrierEdit' && chain.open.back === 'table';
  return {
    card: open?.level === 'carrier',
    cardFocus: open?.level === 'carrier' ? open.focus : null,
    carrierForm: open?.level === 'carrierEdit' ? open.field : null,
    fleet: open?.level === 'fleet',
    fleetTab: chainTab(chain.open),
    fleetFocus: open?.level === 'fleet' ? open.focus : null,
    item: open?.level === 'item' ? open.item.type : null,
    form: chainForm(open),
    document: open?.level === 'cardTask' && open.task.kind === 'document' ? open.task.item : null,
    fleetEnabled: chain.open !== null && !tableOnly,
  };
}

// ─── Records of the item cards ───────────────────────────

/** One record per fleet type — the last item card of each (or the edit form's record). */
export type CarrierFleetRecords = { [K in CarrierFleetType]: CarrierFleetItems[K] | null };

export const NO_FLEET_RECORDS: CarrierFleetRecords = { vehicles: null, trailers: null, drivers: null };

/** The record is still a row of the carrier's live list (`useCarrierFleet`). */
export function carrierFleetHas(
  fleet: Record<CarrierFleetType, { items: readonly { id: string }[] }>,
  item: CarrierChainItem,
): boolean {
  return fleet[item.type].items.some((row) => row.id === item.id);
}

/** `records` with `row` as its type's record — `withFleetRecord(prev, ...args)` of a row callback. */
export function withFleetRecord(records: CarrierFleetRecords, ...[type, row]: CarrierFleetRowArgs): CarrierFleetRecords {
  switch (type) {
    case 'vehicles':
      return { ...records, vehicles: row };
    case 'trailers':
      return { ...records, trailers: row };
    case 'drivers':
      return { ...records, drivers: row };
  }
}

/**
 * The record an item card shows, by id from the live per-carrier list
 * (§19.9.1 п. 4): the list row, unless the copy the page holds is newer (the
 * record refetched by id on a return — `fresherRecord`, as on the fleet pages,
 * W17); gone from the list → that copy. No record yet → the list's first row,
 * as a PRIMER: the card is mounted closed on it, so its first open gets the
 * dialog's initial focus (W6). `null` — nothing to mount.
 */
export function carrierChainItemRecord<T extends { id: string; updatedAt: string }>(
  last: T | null,
  live: readonly T[],
): T | null {
  if (last === null) return live[0] ?? null;
  return fresherRecord(live.find((row) => row.id === last.id) ?? null, last);
}

// ─── Focus when the carrier card opens ───────────────────

/** The part of an element the focus rule calls (a DOM `HTMLElement` fits). */
export interface CarrierCardFocusable {
  focus: () => void;
}

/** The part of a zone (`<div ref>`) it reads (a DOM `Element` fits). */
export interface CarrierCardFocusZone {
  contains: (node: Node | null) => boolean;
  querySelectorAll: (selectors: string) => ArrayLike<CarrierCardFocusable>;
}

/** A missing document's «Dodaj» / «Wybierz rejestr» in the card's lead. */
export const CARRIER_CARD_BRAK_ACTION = 'button:not(:disabled)';

/**
 * The strip button of a type: the strip renders one `<button>` per READABLE
 * type, in `CARRIER_FLEET_TYPES` order (`carrierFleetStripEntries`). `-1` — no
 * button for it.
 */
export function carrierFleetStripIndex(
  fleet: Record<CarrierFleetType, { canRead: boolean }>,
  type: CarrierFleetType,
): number {
  return CARRIER_FLEET_TYPES.filter((t) => fleet[t].canRead).indexOf(type);
}

/**
 * Where focus moves once the carrier card has opened (after `DialogContent`
 * has focused its first focusable — `active`), or `null` — leave it:
 *   1. back from a form a «Do uzupełnienia» badge opened (`'pending'`) — the
 *      first remaining badge: the header one, the first of them in the card,
 *      when it is still there as a button (`pending`). A «Brak: …» chip may
 *      precede it, so the default would not land on it (§19.11.4);
 *   2. back from the fleet dialog (a fleet type) — the strip button it was
 *      opened from (§19.11.4);
 *   3. braki first (§19.9.6): the strip sits between the header chips and
 *      «Brakujące dokumenty». When the default focus landed on the strip, no
 *      chip and no header badge button is left; a document action in the lead
 *      is the first brak — it gets focus, as before the strip existed.
 * A request that finds nothing falls through to the default (3).
 */
export function carrierCardFocusTarget(input: {
  request: CarrierCardFocus;
  fleet: Record<CarrierFleetType, { canRead: boolean }> | null;
  strip: CarrierCardFocusZone | null;
  lead: CarrierCardFocusZone | null;
  active: Node | null;
  /** The header «Do uzupełnienia» when it renders as a button; `null` / omitted — none. */
  pending?: CarrierCardFocusable | null;
}): CarrierCardFocusable | null {
  const { request, fleet, strip, lead, active, pending = null } = input;
  if (request === 'pending' && pending !== null) return pending;
  if (strip === null || fleet === null) return null;
  if (request !== null && request !== 'pending') {
    const index = carrierFleetStripIndex(fleet, request);
    const button = index >= 0 ? strip.querySelectorAll('button')[index] : undefined;
    if (button) return button;
  }
  if (lead !== null && strip.contains(active)) {
    return lead.querySelectorAll(CARRIER_CARD_BRAK_ACTION)[0] ?? null;
  }
  return null;
}

/**
 * The header badge behind its marker (`CarrierDetailModal`): a hidden element
 * placed right before <PendingDataBadge>, which takes no ref. Its next sibling
 * is the badge when it renders; a button only when it is clickable.
 */
export function pendingBadgeAfter(marker: Element | null): HTMLButtonElement | null {
  const next = marker?.nextElementSibling ?? null;
  return next !== null && next.tagName === 'BUTTON' ? (next as HTMLButtonElement) : null;
}

// ─── The carrier row's «Do uzupełnienia» (§19.11.5) ──────

/** What the row reads of a carrier (a full `CarrierDto` fits). */
export type CarrierRowPending = Pick<CarrierDto, 'pendingFields' | 'pendingFleet'>;

/** What the viewer may do from the row (§19.11.9). */
export interface CarrierRowRights {
  /** `carriers.write` — case 1. */
  canWriteCarrier: boolean;
  /** `<type>.read` — the tabs case 2 may open on. */
  canRead: Record<CarrierFleetType, boolean>;
}

/**
 * The row badge — it combines the carrier's own `pendingFields` and its
 * `pendingFleet` (§19.11.5 «Строка перевозчика»):
 *   1. own catalogued marks AND `carriers.write` → `fill`: the carrier form at
 *      the first marked field, no card, back to the table. Own data first —
 *      the fleet marks stay in the badge's `title` and on the card's strip;
 *   2. otherwise (fleet marks only, or own marks without `carriers.write`) →
 *      `openFleet` on the FIRST tab in Ciągniki → Naczepy → Kierowcy order
 *      with a `pendingFleet` marker AND the viewer's read right;
 *   3. neither → `null`: the badge stays static.
 */
export type CarrierRowBadgeAction = { kind: 'fill' } | { kind: 'openFleet'; tab: CarrierFleetType } | null;

export function carrierRowBadgeAction(row: CarrierRowPending, rights: CarrierRowRights): CarrierRowBadgeAction {
  if (rights.canWriteCarrier && pendingKeysOf('carrier', row.pendingFields).length > 0) {
    return { kind: 'fill' };
  }
  const tab = CARRIER_FLEET_TYPES.find((type) => rights.canRead[type] && row.pendingFleet[type] > 0);
  return tab === undefined ? null : { kind: 'openFleet', tab };
}

/** What the row spreads onto <PendingDataBadge context="tableRow">; `{}` keeps the static face. */
export interface CarrierRowBadgeProps {
  onSelect?: () => void;
  action?: PendingBadgeAction;
}

/**
 * The badge props of an action: `fill` — the default name «… — uzupełnij
 * dane»; `openFleet` — `action="openFleet"`, named «… — pokaż flotę»
 * (§19.11.8), since the click opens a list, not a form.
 */
export function carrierRowBadgeProps(
  action: CarrierRowBadgeAction,
  handlers: { fill: () => void; openFleet: (tab: CarrierFleetType) => void },
): CarrierRowBadgeProps {
  if (action === null) return {};
  if (action.kind === 'fill') return { onSelect: handlers.fill };
  const { tab } = action;
  return { onSelect: () => handlers.openFleet(tab), action: 'openFleet' };
}

/** The row badge renders: own catalogued marks or fleet records with marks (`pendingBadgeText` ≠ `null`). */
export function carrierRowMarked(row: CarrierRowPending): boolean {
  return pendingKeysOf('carrier', row.pendingFields).length > 0 || pendingFleetTotal(row.pendingFleet) > 0;
}

/**
 * The row's accessible name (§6.4.3, §19.11.6 A): `name` plus the tail
 * `pendingData.rowHint` exactly when the row badge renders — whatever the
 * viewer's rights: the badge inside a `role="button"` row is not read with it.
 */
export function carrierRowAriaLabel(name: string, row: CarrierRowPending, hint: string): string {
  return carrierRowMarked(row) ? `${name}${hint}` : name;
}
