// docs/14 §19.11.4 / §19.11.5 (stages 7–8 of §19.11.13) — the chain of
// `/employee/carriers`: carrier card → fleet dialog (tab) → item card → item
// form, plus the §19.9.1 relay under the card, plus (stage 8) every «Do
// uzupełnienia» of the page: the card's badges → the carrier form → the card,
// the carrier row's badge (cases 1–3), a fleet row's badge → the item form →
// the fleet dialog, an item card's badges → the item form → the card.
//
// No DOM in the web tests (vitest.config.ts): the decisions live in
// `carrierChainModel.ts` and are pinned first — the transitions of the
// §19.11.4 table, the returns of the forms (cancel / save / gone), the ticket,
// «one dialog at a time», the refetch before a return against a REAL
// QueryClient (including the TanStack notification hop of W17), the item card
// records, the focus rules (carrier card on a fake DOM, fleet dialog, the
// table row), the carrier row's badge and name. The `sources` blocks pin how
// `CarriersView`, `CarrierDetailModal` and the three item cards wire them —
// and what stays untouched (the `Fleet*` modals, the opieka page, the fleet
// pages, the static badges of §19.11.5).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { notifyManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { DriverDto, TrailerDto, VehicleDto } from '@magguarantee/shared';

import { pendingBadgeText, type PendingTranslate } from '@/components/fleet/pendingDataBadgeModel';
import { fleetEditReturn, savedSince } from '@/lib/forms/fleetEditRelay';
import { PENDING_JUMP_FIRST } from '@/lib/forms/pendingJump';
import { CARRIER_FLEET_TYPES, carrierFleetListKey, type CarrierFleetType } from '@/lib/hooks/useCarrierFleet';
import type { UpdateCarrierVars } from '@/lib/hooks/useCarriers';
import { DRIVERS_KEY } from '@/lib/hooks/useDrivers';

import {
  CARRIER_CARD_BRAK_ACTION,
  CARRIER_CHAIN_CLOSED,
  CARRIER_FLEET_TYPE_OF,
  NO_FLEET_RECORDS,
  afterQueryNotifications,
  carrierCardFocusTarget,
  carrierChainAfterRefresh,
  carrierChainItemRecord,
  carrierChainReducer,
  carrierChainRefreshPlan,
  carrierChainReturn,
  carrierChainUp,
  carrierChainView,
  carrierFleetHas,
  carrierFleetStripIndex,
  carrierRowAriaLabel,
  carrierRowBadgeAction,
  carrierRowBadgeProps,
  carrierRowMarked,
  pendingBadgeAfter,
  refreshCarrierChain,
  returnTickets,
  withFleetRecord,
  type CarrierCardFocusZone,
  type CarrierChain,
  type CarrierChainEvent,
  type CarrierChainLevel,
  type CarrierChainRefreshDeps,
  type CarrierRowPending,
  type CarrierRowRights,
} from './carrierChainModel';
import { carrierFleetFocusIds, firstFocusable, type CarrierFleetRowArgs } from './carrierFleetDialogModel';
import { carrierFleetStripEntries } from './carrierFleetStripModel';

function translator(locale: 'pl' | 'en'): PendingTranslate {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  }) as PendingTranslate;
}

const pl = translator('pl');
const en = translator('en');

// ─── Fixtures ────────────────────────────────────────────

const C = 'carrier-1';
const OTHER = 'carrier-2';
const OLD = '2026-11-19T10:00:00.000Z';
const NEW = '2026-11-19T10:05:00.000Z';

/** Only what the chain reads of a fleet DTO; the rest of the DTO never matters here. */
function dto<T>(fields: { id: string; carrierId?: string; updatedAt?: string; tag?: string }): T {
  return { carrierId: C, updatedAt: OLD, ...fields } as unknown as T;
}
const vehicle = (id: string, over: { carrierId?: string; updatedAt?: string; tag?: string } = {}) =>
  dto<VehicleDto>({ id, ...over });
const trailer = (id: string, over: { carrierId?: string; updatedAt?: string; tag?: string } = {}) =>
  dto<TrailerDto>({ id, ...over });
const driver = (id: string, over: { carrierId?: string; updatedAt?: string; tag?: string } = {}) =>
  dto<DriverDto>({ id, ...over });

const reduce = (events: CarrierChainEvent[], start: CarrierChain = CARRIER_CHAIN_CLOSED) =>
  events.reduce(carrierChainReducer, start);

/** A chain of carrier `C` at `open` (entered from the row, nothing to focus in the table). */
const chainAt = (open: CarrierChainLevel | null, over: Partial<CarrierChain> = {}): CarrierChain => ({
  ...CARRIER_CHAIN_CLOSED,
  carrierId: C,
  open,
  ...over,
});

const AT_CARD = reduce([{ type: 'openCarrier', carrierId: C }]);
const AT_FLEET = reduce([{ type: 'openFleet', tab: 'trailers' }], AT_CARD);
const T1 = { type: 'trailers', id: 't1' } as const;
const AT_ITEM = reduce([{ type: 'openItem', item: T1 }], AT_FLEET);

/** The item's edit form of the card's «Edytuj». */
const EDIT_T1: CarrierChainLevel = { level: 'itemEdit', from: 'trailers', item: T1, back: 'item', field: null };

// ─── Transitions (§19.11.4) ──────────────────────────────

describe('transitions — the §19.11.4 table, levels of stage 7', () => {
  it('a table row → the carrier card; a new chain, whatever was open', () => {
    expect(AT_CARD).toEqual(chainAt({ level: 'carrier', focus: null }));
    expect(reduce([{ type: 'openCarrier', carrierId: OTHER }], AT_ITEM)).toEqual({
      ...chainAt({ level: 'carrier', focus: null }),
      carrierId: OTHER,
    });
  });

  it('carrier card ×, Esc, «Zamknij» → the table; the carrier is kept (its dialogs stay mounted)', () => {
    // Entered from the row: the dialogs give focus back to the `<tr>` themselves.
    expect(reduce([{ type: 'up' }], AT_CARD)).toEqual(chainAt(null));
  });

  it('a strip button → the fleet dialog on that tab, nothing asked for focus (the selected tab)', () => {
    expect(AT_FLEET.open).toEqual({ level: 'fleet', from: 'trailers', tab: 'trailers', focus: null });
  });

  it('fleet ×, Esc, «Wstecz» → the carrier card, focus on the strip button it was opened from', () => {
    expect(reduce([{ type: 'up' }], AT_FLEET).open).toEqual({ level: 'carrier', focus: 'trailers' });
    // …even after the user moved to another tab: «из которой ушли».
    const moved = reduce([{ type: 'tab', tab: 'drivers' }, { type: 'up' }], AT_FLEET);
    expect(moved.open).toEqual({ level: 'carrier', focus: 'trailers' });
  });

  it('the tab lives in the chain; the same tab changes nothing', () => {
    const drivers = reduce([{ type: 'tab', tab: 'drivers' }], AT_FLEET);
    expect(drivers.open).toEqual({ level: 'fleet', from: 'trailers', tab: 'drivers', focus: null });
    expect(reduce([{ type: 'tab', tab: 'trailers' }], AT_FLEET)).toBe(AT_FLEET);
  });

  it('a fleet row → its item card (the strip origin kept)', () => {
    expect(AT_ITEM.open).toEqual({ level: 'item', from: 'trailers', item: T1 });
  });

  it('item card ×, Esc, «Wstecz» → the fleet dialog, the item\'s tab, focus on its row', () => {
    const back = reduce([{ type: 'tab', tab: 'drivers' }, { type: 'openItem', item: { type: 'drivers', id: 'd7' } }, { type: 'up' }], AT_FLEET);
    expect(back.open).toEqual({
      level: 'fleet',
      from: 'trailers',
      tab: 'drivers',
      focus: { type: 'drivers', id: 'd7', target: 'row' },
    });
  });

  it('«Edytuj» of the item card: EntityDetailModal closes the card, then calls onEdit → the edit form', () => {
    const viaClose = reduce([{ type: 'up' }, { type: 'editItem', item: T1 }], AT_ITEM);
    const direct = reduce([{ type: 'editItem', item: T1 }], AT_ITEM);
    for (const state of [viaClose, direct]) {
      expect(state.open).toEqual(EDIT_T1);
    }
  });

  it('«Edytuj» for another record, or from a level that is not its card → nothing', () => {
    expect(reduce([{ type: 'editItem', item: { type: 'trailers', id: 't2' } }], AT_ITEM)).toBe(AT_ITEM);
    expect(reduce([{ type: 'editItem', item: T1 }], AT_FLEET)).toBe(AT_FLEET); // no row request for it
    expect(reduce([{ type: 'editItem', item: T1 }], AT_CARD)).toBe(AT_CARD);
  });

  it('«Dodaj …» of the fleet dialog → the create form of that type', () => {
    expect(reduce([{ type: 'addItem', itemType: 'trailers' }], AT_FLEET).open).toEqual({
      level: 'itemCreate',
      from: 'trailers',
      type: 'trailers',
    });
  });

  it('§19.9.1 — a brak of the card → its task under the card (unchanged relay)', () => {
    expect(reduce([{ type: 'startTask', task: { kind: 'fleet', entity: 'driver' } }], AT_CARD).open).toEqual({
      level: 'cardTask',
      task: { kind: 'fleet', entity: 'driver' },
    });
    expect(reduce([{ type: 'startTask', task: { kind: 'document', item: 'insurance' } }], AT_CARD).open).toEqual({
      level: 'cardTask',
      task: { kind: 'document', item: 'insurance' },
    });
  });

  it('an event that does not fit the open level changes nothing (the same state object)', () => {
    const AT_EDIT = reduce([{ type: 'editItem', item: T1 }], AT_ITEM);
    const AT_CREATE = reduce([{ type: 'addItem', itemType: 'vehicles' }], AT_FLEET);
    const AT_TASK = reduce([{ type: 'startTask', task: { kind: 'document', item: 'insurance' } }], AT_CARD);
    const cases: Array<[CarrierChain, CarrierChainEvent]> = [
      [CARRIER_CHAIN_CLOSED, { type: 'up' }],
      [CARRIER_CHAIN_CLOSED, { type: 'openFleet', tab: 'vehicles' }],
      [AT_FLEET, { type: 'openFleet', tab: 'vehicles' }],
      [AT_CARD, { type: 'openItem', item: T1 }],
      [AT_CARD, { type: 'tab', tab: 'drivers' }],
      [AT_ITEM, { type: 'addItem', itemType: 'trailers' }],
      [AT_FLEET, { type: 'startTask', task: { kind: 'document', item: 'insurance' } }],
      // Forms close through `carrierChainReturn`, never `up`.
      [AT_EDIT, { type: 'up' }],
      [AT_CREATE, { type: 'up' }],
      [AT_TASK, { type: 'up' }],
      [CARRIER_CHAIN_CLOSED, { type: 'await', to: { level: 'carrier', focus: null } }],
      [CARRIER_CHAIN_CLOSED, { type: 'show', to: { level: 'carrier', focus: null } }],
    ];
    for (const [state, event] of cases) {
      expect(carrierChainReducer(state, event)).toBe(state);
    }
  });

  it('carrierChainUp — one level up, the forms are not its business', () => {
    expect(carrierChainUp({ level: 'carrier', focus: 'drivers' })).toBeNull();
    for (const form of [
      { level: 'itemCreate', from: 'vehicles', type: 'vehicles' },
      { level: 'carrierEdit', back: 'card', field: 'phone' },
      { level: 'carrierEdit', back: 'table', field: PENDING_JUMP_FIRST },
      { ...EDIT_T1, back: 'fleet', field: PENDING_JUMP_FIRST },
    ] as const satisfies readonly CarrierChainLevel[]) {
      expect(carrierChainUp(form)).toBe(form);
    }
  });
});

// ─── Returns of the forms ────────────────────────────────

describe('carrierChainReturn — cancel / save of each form of the chain', () => {
  const edit = EDIT_T1;
  const card = { level: 'item', from: 'trailers', item: T1 };

  it('the item edit, cancelled while its row is still listed → the item card at once', () => {
    expect(carrierChainReturn(edit, 'cancelled', { inList: true })).toEqual({ to: card, wait: false });
  });

  it('the item edit, saved → the REFRESHED item card, only after the refetch (decision 10)', () => {
    for (const inList of [true, false]) {
      expect(carrierChainReturn(edit, 'saved', { inList })).toEqual({ to: card, wait: true });
    }
  });

  it('the item edit, cancelled after a live update took the row → the refetch decides', () => {
    expect(carrierChainReturn(edit, 'cancelled', { inList: false })).toEqual({ to: card, wait: true });
  });

  it('…exactly the return of a card badge on the fleet pages (stage 4)', () => {
    for (const outcome of ['saved', 'cancelled'] as const) {
      for (const inList of [true, false]) {
        const wait = carrierChainReturn(edit, outcome, { inList })?.wait;
        expect(wait).toBe(fleetEditReturn('cardBadge', outcome, inList) === 'cardAfterRefresh');
      }
    }
  });

  it('«Dodaj …» cancelled → the fleet dialog at once, same tab, nothing to focus (the tab)', () => {
    const create: CarrierChainLevel = { level: 'itemCreate', from: 'vehicles', type: 'drivers' };
    expect(carrierChainReturn(create, 'cancelled', { inList: true })).toEqual({
      to: { level: 'fleet', from: 'vehicles', tab: 'drivers', focus: null },
      wait: false,
    });
  });

  it('«Dodaj …» saved → the fleet dialog after the refetch, focus on the NEW row', () => {
    const create: CarrierChainLevel = { level: 'itemCreate', from: 'vehicles', type: 'drivers' };
    expect(carrierChainReturn(create, 'saved', { inList: true, createdId: 'd-new' })).toEqual({
      to: { level: 'fleet', from: 'vehicles', tab: 'drivers', focus: { type: 'drivers', id: 'd-new', target: 'row' } },
      wait: true,
    });
    // No record reported — nothing to focus.
    expect(carrierChainReturn(create, 'saved', { inList: true })?.to).toEqual({
      level: 'fleet',
      from: 'vehicles',
      tab: 'drivers',
      focus: null,
    });
  });

  it('§19.9.1 — a brak task → the carrier card: a cancel at once, a save after the refetch', () => {
    for (const task of [{ kind: 'fleet', entity: 'vehicle' }, { kind: 'document', item: 'registry_unset' }] as const) {
      const level: CarrierChainLevel = { level: 'cardTask', task };
      expect(carrierChainReturn(level, 'cancelled', { inList: true })).toEqual({
        to: { level: 'carrier', focus: null },
        wait: false,
      });
      expect(carrierChainReturn(level, 'saved', { inList: true })).toEqual({
        to: { level: 'carrier', focus: null },
        wait: true,
      });
    }
  });

  it('a level that is no form → null', () => {
    for (const level of [AT_CARD.open, AT_FLEET.open, AT_ITEM.open]) {
      expect(carrierChainReturn(level!, 'saved', { inList: true })).toBeNull();
    }
  });
});

describe('carrierChainAfterRefresh — the item card, or its fleet tab when the record is gone', () => {
  const card: CarrierChainLevel = { level: 'item', from: 'vehicles', item: T1 };
  const fleetTab = { level: 'fleet', from: 'vehicles', tab: 'trailers', focus: null };

  it('came back, same carrier → the item card', () => {
    expect(carrierChainAfterRefresh(card, ['trailers', trailer('t1')], C)).toBe(card);
  });

  it('gone (404 / 403 → null) → the fleet dialog on the same tab, no row to focus', () => {
    expect(carrierChainAfterRefresh(card, null, C)).toEqual(fleetTab);
  });

  it('now another carrier\'s, or not this record → gone for this chain', () => {
    expect(carrierChainAfterRefresh(card, ['trailers', trailer('t1', { carrierId: OTHER })], C)).toEqual(fleetTab);
    expect(carrierChainAfterRefresh(card, ['trailers', trailer('t2')], C)).toEqual(fleetTab);
    expect(carrierChainAfterRefresh(card, ['drivers', driver('t1')], C)).toEqual(fleetTab);
  });

  it('any other target is unchanged', () => {
    const carrier: CarrierChainLevel = { level: 'carrier', focus: null };
    const fleet: CarrierChainLevel = { level: 'fleet', from: 'drivers', tab: 'drivers', focus: null };
    expect(carrierChainAfterRefresh(carrier, null, C)).toBe(carrier);
    expect(carrierChainAfterRefresh(fleet, null, C)).toBe(fleet);
  });
});

describe('carrierChainRefreshPlan — what a save refetches before its return', () => {
  it('a chip create: the carrier + the type\'s list (the strip count); a document: the carrier', () => {
    for (const entity of ['vehicle', 'trailer', 'driver'] as const) {
      expect(carrierChainRefreshPlan({ level: 'cardTask', task: { kind: 'fleet', entity } })).toEqual({
        list: CARRIER_FLEET_TYPE_OF[entity],
        record: null,
      });
    }
    expect(carrierChainRefreshPlan({ level: 'cardTask', task: { kind: 'document', item: 'insurance' } })).toEqual({
      list: null,
      record: null,
    });
  });

  it('an edit: the record by id; «Dodaj …»: the type\'s list', () => {
    expect(carrierChainRefreshPlan(EDIT_T1)).toEqual({ list: null, record: T1 });
    expect(carrierChainRefreshPlan({ level: 'itemCreate', from: 'trailers', type: 'vehicles' })).toEqual({
      list: 'vehicles',
      record: null,
    });
  });

  it('no form → no plan', () => {
    for (const level of [AT_CARD.open, AT_FLEET.open, AT_ITEM.open]) {
      expect(carrierChainRefreshPlan(level!)).toBeNull();
    }
  });
});

// ─── Waiting, the ticket, one dialog at a time ───────────

describe('a waiting return and its ticket', () => {
  const card: CarrierChainLevel = { level: 'item', from: 'trailers', item: T1 };
  const AT_EDIT = reduce([{ type: 'editItem', item: T1 }], AT_ITEM);
  const WAITING = reduce([{ type: 'await', to: card }], AT_EDIT);

  it('await: nothing drawn, the chain alive (its fleet lists keep refetching)', () => {
    expect(WAITING).toEqual(chainAt(card, { shown: false }));
    const view = carrierChainView(WAITING);
    expect([view.card, view.fleet, view.item, view.form, view.document]).toEqual([false, false, null, null, null]);
    expect(view.fleetEnabled).toBe(true);
  });

  it('show: the target drawn', () => {
    expect(carrierChainView(reduce([{ type: 'show', to: card }], WAITING)).item).toBe('trailers');
  });

  it('another action of the page (abandon) drops the waiting return — the table', () => {
    expect(reduce([{ type: 'abandon' }], WAITING)).toEqual(chainAt(null));
    // A chain on screen is not touched.
    expect(reduce([{ type: 'abandon' }], AT_ITEM)).toBe(AT_ITEM);
  });

  it('while waiting, nothing else moves it (no dialog to click in)', () => {
    for (const event of [
      { type: 'up' },
      { type: 'openFleet', tab: 'vehicles' },
      { type: 'openItem', item: T1 },
      { type: 'editItem', item: T1 },
    ] as const satisfies readonly CarrierChainEvent[]) {
      expect(carrierChainReducer(WAITING, event)).toBe(WAITING);
    }
  });

  it('returnTickets: a ticket is valid until anything cancels or a newer return takes over', () => {
    const tickets = returnTickets();
    const first = tickets.take();
    expect(tickets.valid(first)).toBe(true);
    tickets.cancel();
    expect(tickets.valid(first)).toBe(false);
    const second = tickets.take();
    const third = tickets.take();
    expect(tickets.valid(second)).toBe(false);
    expect(tickets.valid(third)).toBe(true);
  });
});

describe('carrierChainView — exactly one dialog while shown (§6.0)', () => {
  const LEVELS: CarrierChainLevel[] = [
    { level: 'carrier', focus: null },
    { level: 'carrier', focus: 'drivers' },
    { level: 'cardTask', task: { kind: 'fleet', entity: 'vehicle' } },
    { level: 'cardTask', task: { kind: 'document', item: 'cabotage_de_insurance' } },
    { level: 'fleet', from: 'vehicles', tab: 'trailers', focus: null },
    { level: 'item', from: 'vehicles', item: { type: 'drivers', id: 'd1' } },
    { level: 'itemEdit', from: 'vehicles', item: { type: 'drivers', id: 'd1' }, back: 'item', field: null },
    { level: 'itemCreate', from: 'vehicles', type: 'trailers' },
    // Stage 8.
    { level: 'carrier', focus: 'pending' },
    { level: 'carrierEdit', back: 'card', field: 'phone' },
    { level: 'itemEdit', from: 'vehicles', item: { type: 'drivers', id: 'd1' }, back: 'item', field: 'languages' },
    { level: 'itemEdit', from: 'vehicles', item: { type: 'drivers', id: 'd1' }, back: 'fleet', field: PENDING_JUMP_FIRST },
  ];
  const openCount = (chain: CarrierChain) => {
    const v = carrierChainView(chain);
    return [v.card, v.carrierForm !== null, v.fleet, v.item !== null, v.form !== null, v.document !== null].filter(
      Boolean,
    ).length;
  };

  it.each(LEVELS)('%j: one when shown, none while waiting; the fleet lists on either way', (open) => {
    expect(openCount(chainAt(open))).toBe(1);
    expect(openCount(chainAt(open, { shown: false }))).toBe(0);
    expect(carrierChainView(chainAt(open)).fleetEnabled).toBe(true);
    expect(carrierChainView(chainAt(open, { shown: false })).fleetEnabled).toBe(true);
  });

  it('closed (the table): nothing open, the fleet lists off', () => {
    for (const chain of [CARRIER_CHAIN_CLOSED, chainAt(null)]) {
      expect(openCount(chain)).toBe(0);
      expect(carrierChainView(chain).fleetEnabled).toBe(false);
    }
  });

  it('the forms: a chip and «Dodaj …» open the type\'s CREATE, «Edytuj» its EDIT; a document its dialog', () => {
    const view = (open: CarrierChainLevel) => carrierChainView(chainAt(open));
    expect(view(LEVELS[2]!).form).toEqual({ type: 'vehicles', mode: 'create', field: null });
    expect(view(LEVELS[3]!).document).toBe('cabotage_de_insurance');
    expect(view(LEVELS[6]!).form).toEqual({ type: 'drivers', mode: 'edit', field: null });
    expect(view(LEVELS[7]!).form).toEqual({ type: 'trailers', mode: 'create', field: null });
  });

  it('the fleet dialog keeps its tab under it; focus requests reach only their own dialog', () => {
    const view = (open: CarrierChainLevel) => carrierChainView(chainAt(open));
    expect(view(LEVELS[4]!).fleetTab).toBe('trailers');
    expect(view(LEVELS[5]!).fleetTab).toBe('drivers');
    expect(view(LEVELS[7]!).fleetTab).toBe('trailers');
    expect(view(LEVELS[1]!).cardFocus).toBe('drivers');
    expect(view(LEVELS[5]!).cardFocus).toBeNull();
    const row = { type: 'drivers', id: 'd1', target: 'row' } as const;
    expect(view({ level: 'fleet', from: 'vehicles', tab: 'drivers', focus: row }).fleetFocus).toBe(row);
    expect(view(LEVELS[5]!).fleetFocus).toBeNull();
  });
});

// ─── The refetch before a return (real QueryClient) ──────

/** A promise to settle by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function fakeDeps(over: Partial<CarrierChainRefreshDeps['fetchOne']> = {}) {
  return {
    refreshCarrier: vi.fn(async () => undefined),
    fetchOne: {
      vehicles: vi.fn(async (id: string) => vehicle(id, { updatedAt: NEW })),
      trailers: vi.fn(async (id: string) => trailer(id, { updatedAt: NEW })),
      drivers: vi.fn(async (id: string) => driver(id, { updatedAt: NEW })),
      ...over,
    },
  } satisfies CarrierChainRefreshDeps;
}

/**
 * A list observed the way `useQuery` observes it — through
 * `notifyManager.batchCalls` — recording each version the HOOK would see.
 */
function observeList(qc: QueryClient, type: CarrierFleetType, carrierId: string) {
  let version = 0;
  /** Distinct versions in the order the hook got them (fetch-state updates repeat the old data). */
  const seen: number[] = [];
  const observer = new QueryObserver(qc, {
    queryKey: carrierFleetListKey(type, carrierId),
    queryFn: async () => {
      await new Promise((r) => setTimeout(r, 2));
      version += 1;
      return { items: [], nextCursor: null, version };
    },
  });
  const unsubscribe = observer.subscribe(
    notifyManager.batchCalls((result: { data?: { version: number } }) => {
      if (result.data && result.data.version !== seen[seen.length - 1]) seen.push(result.data.version);
    }),
  );
  return { seen, unsubscribe, last: () => seen[seen.length - 1], fetches: () => version };
}

describe('refreshCarrierChain — §19.9.1 п. 4 plus the notification hop', () => {
  it('why the hop: a hook sees refetched rows one task AFTER the refetch promise (W17)', async () => {
    const qc = new QueryClient();
    const list = observeList(qc, 'trailers', C);
    await vi.waitFor(() => expect(list.last()).toBe(1));
    await qc.invalidateQueries({ queryKey: carrierFleetListKey('trailers', C) }, { cancelRefetch: false });
    expect(list.last()).toBe(1); // the cache has v2, the hook not yet
    await afterQueryNotifications();
    expect(list.last()).toBe(2);
    list.unsubscribe();
  });

  it('a create: the carrier and the type\'s list — the hook holds the new rows when it resolves', async () => {
    const qc = new QueryClient();
    const list = observeList(qc, 'drivers', C);
    await vi.waitFor(() => expect(list.last()).toBe(1));
    const deps = fakeDeps();
    await expect(refreshCarrierChain(qc, { list: 'drivers', record: null }, C, deps)).resolves.toBeNull();
    expect(list.last()).toBe(2);
    expect(deps.refreshCarrier).toHaveBeenCalledWith(qc, C);
    expect(deps.fetchOne.drivers).not.toHaveBeenCalled();
    list.unsubscribe();
  });

  it('a create joins the refetch the save already started (cancelRefetch: false)', async () => {
    const qc = new QueryClient();
    const list = observeList(qc, 'vehicles', C);
    await vi.waitFor(() => expect(list.last()).toBe(1));
    void qc.invalidateQueries({ queryKey: ['vehicles'] }); // the create mutation's own invalidation
    await refreshCarrierChain(qc, { list: 'vehicles', record: null }, C, fakeDeps());
    expect(list.seen).toEqual([1, 2]);
    expect(list.fetches()).toBe(2); // joined, not cancelled and restarted
    list.unsubscribe();
  });

  it('an edit: the record fetched fresh by id (detail entry) and its lists, the carrier; resolves with it', async () => {
    const qc = new QueryClient();
    const list = observeList(qc, 'drivers', C);
    await vi.waitFor(() => expect(list.last()).toBe(1));
    const deps = fakeDeps();
    const found = await refreshCarrierChain(qc, { list: null, record: { type: 'drivers', id: 'd1' } }, C, deps);
    expect(found).toEqual(['drivers', driver('d1', { updatedAt: NEW })]);
    expect(deps.fetchOne.drivers).toHaveBeenCalledWith('d1');
    expect(qc.getQueryData([...DRIVERS_KEY, 'detail', 'd1'])).toEqual(found?.[1]);
    expect(list.last()).toBe(2); // the carrier's list of the resource refetched too
    expect(deps.refreshCarrier).toHaveBeenCalledWith(qc, C);
    list.unsubscribe();
  });

  it.each(CARRIER_FLEET_TYPES)('an edit of %s resolves with its own type', async (type) => {
    const found = await refreshCarrierChain(new QueryClient(), { list: null, record: { type, id: 'x1' } }, C, fakeDeps());
    expect(found?.[0]).toBe(type);
    expect(found?.[1].id).toBe('x1');
  });

  it('gone (404 / 403) → null; nothing rejects, not even a failing carrier refresh', async () => {
    const deps = {
      ...fakeDeps({
        vehicles: vi.fn(async (): Promise<VehicleDto> => {
          throw new Error('404');
        }),
      }),
      refreshCarrier: vi.fn(async () => {
        throw new Error('500');
      }),
    };
    await expect(
      refreshCarrierChain(new QueryClient(), { list: 'vehicles', record: { type: 'vehicles', id: 'v1' } }, C, deps),
    ).resolves.toBeNull();
  });

  it('resolves only once every part is back', async () => {
    const gate = deferred<void>();
    const deps = { ...fakeDeps(), refreshCarrier: vi.fn(() => gate.promise) };
    let done = false;
    const run = refreshCarrierChain(new QueryClient(), { list: null, record: null }, C, deps).then(() => {
      done = true;
    });
    await afterQueryNotifications();
    expect(done).toBe(false);
    gate.resolve();
    await run;
    expect(done).toBe(true);
  });
});

// ─── Records of the item cards ───────────────────────────

describe('item card records', () => {
  it('no record yet → the list\'s first row as a primer (mounted closed, W6); empty → null', () => {
    const rows = [vehicle('v1'), vehicle('v2')];
    expect(carrierChainItemRecord(null, rows)).toBe(rows[0]);
    expect(carrierChainItemRecord(null, [])).toBeNull();
  });

  it('by id from the live list; the copy refetched on a return wins while it is newer', () => {
    const live = vehicle('v2', { updatedAt: OLD, tag: 'live' });
    const fresh = vehicle('v2', { updatedAt: NEW, tag: 'fresh' });
    expect(carrierChainItemRecord(vehicle('v2', { tag: 'click' }), [vehicle('v1'), live])).toBe(live);
    expect(carrierChainItemRecord(fresh, [vehicle('v1'), live])).toBe(fresh);
    // Gone from the live list — the copy the page holds.
    expect(carrierChainItemRecord(fresh, [vehicle('v1')])).toBe(fresh);
  });

  it('withFleetRecord sets the row of its own type only', () => {
    const t = trailer('t1');
    const records = withFleetRecord(NO_FLEET_RECORDS, 'trailers', t);
    expect(records).toEqual({ vehicles: null, trailers: t, drivers: null });
    expect(NO_FLEET_RECORDS).toEqual({ vehicles: null, trailers: null, drivers: null });
    const d = driver('d1');
    expect(withFleetRecord(records, 'drivers', d)).toEqual({ vehicles: null, trailers: t, drivers: d });
  });

  it('carrierFleetHas — a row of the carrier\'s live list of that type', () => {
    const fleet = {
      vehicles: { items: [vehicle('x')] },
      trailers: { items: [trailer('t1')] },
      drivers: { items: [] },
    };
    expect(carrierFleetHas(fleet, T1)).toBe(true);
    expect(carrierFleetHas(fleet, { type: 'drivers', id: 't1' })).toBe(false);
    expect(carrierFleetHas(fleet, { type: 'vehicles', id: 'y' })).toBe(false);
  });
});

// ─── Focus when the carrier card opens ───────────────────

type FakeElement = { name: string; focus: () => void };

/** A zone of named buttons; any selector but the two the rule uses is a test error. */
function zone(names: string[]): { zone: CarrierCardFocusZone; elements: FakeElement[] } {
  const elements = names.map((name) => ({ name, focus: vi.fn() }));
  return {
    elements,
    zone: {
      contains: (node) => elements.some((element) => (element as unknown) === node),
      querySelectorAll: (selectors) => {
        if (selectors !== 'button' && selectors !== CARRIER_CARD_BRAK_ACTION) {
          throw new Error(`unexpected selector ${selectors}`);
        }
        return elements;
      },
    },
  };
}

const ALL_READ = { vehicles: { canRead: true }, trailers: { canRead: true }, drivers: { canRead: true } };
const asNode = (element: FakeElement | undefined) => (element ?? null) as unknown as Node | null;

describe('carrierCardFocusTarget — focus when the carrier card opens', () => {
  it('back from the fleet dialog → the strip button it was opened from', () => {
    const strip = zone(['Ciągniki', 'Naczepy', 'Kierowcy']);
    const lead = zone(['Dodaj: OCP']);
    const target = carrierCardFocusTarget({
      request: 'trailers',
      fleet: ALL_READ,
      strip: strip.zone,
      lead: lead.zone,
      active: asNode(strip.elements[0]),
    });
    expect(target).toBe(strip.elements[1]);
  });

  it('the index counts readable types only (the strip has no button without `<type>.read`)', () => {
    const strip = zone(['Naczepy', 'Kierowcy']);
    const fleet = { ...ALL_READ, vehicles: { canRead: false } };
    expect(
      carrierCardFocusTarget({ request: 'drivers', fleet, strip: strip.zone, lead: null, active: null }),
    ).toBe(strip.elements[1]);
  });

  it('carrierFleetStripIndex = the position in carrierFleetStripEntries, for every rights mix', () => {
    for (let mask = 0; mask < 8; mask += 1) {
      const fleet = Object.fromEntries(
        CARRIER_FLEET_TYPES.map((type, i) => [
          type,
          { canRead: (mask & (1 << i)) !== 0, query: { isError: false, data: undefined }, total: 0, overflow: false },
        ]),
      ) as Parameters<typeof carrierFleetStripEntries>[1];
      const entries = carrierFleetStripEntries(pl, fleet, null).map((entry) => entry.type);
      for (const type of CARRIER_FLEET_TYPES) {
        expect(carrierFleetStripIndex(fleet, type)).toBe(entries.indexOf(type));
      }
    }
  });

  it('braki first (§19.9.6): the default landed on the strip → the first document action', () => {
    const strip = zone(['Ciągniki', 'Naczepy', 'Kierowcy']);
    const lead = zone(['Dodaj: OCP', 'Wybierz rejestr']);
    expect(
      carrierCardFocusTarget({ request: null, fleet: ALL_READ, strip: strip.zone, lead: lead.zone, active: asNode(strip.elements[0]) }),
    ).toBe(lead.elements[0]);
  });

  it('a chip came first (focus outside the strip), or no document action → leave the default', () => {
    const strip = zone(['Ciągniki']);
    const lead = zone(['Dodaj: OCP']);
    const chip = zone(['Brak: Kierowca']);
    expect(
      carrierCardFocusTarget({ request: null, fleet: ALL_READ, strip: strip.zone, lead: lead.zone, active: asNode(chip.elements[0]) }),
    ).toBeNull();
    expect(
      carrierCardFocusTarget({ request: null, fleet: ALL_READ, strip: strip.zone, lead: null, active: asNode(strip.elements[0]) }),
    ).toBeNull();
    expect(
      carrierCardFocusTarget({ request: null, fleet: ALL_READ, strip: strip.zone, lead: zone([]).zone, active: asNode(strip.elements[0]) }),
    ).toBeNull();
  });

  it('no strip (no readable type, or a card without a host) → leave the default', () => {
    const lead = zone(['Dodaj: OCP']);
    expect(
      carrierCardFocusTarget({ request: 'vehicles', fleet: ALL_READ, strip: null, lead: lead.zone, active: null }),
    ).toBeNull();
  });

  it('a request for a type without its button falls back to the braki rule', () => {
    const strip = zone(['Ciągniki']);
    const lead = zone(['Dodaj: OCP']);
    const fleet = { vehicles: { canRead: true }, trailers: { canRead: false }, drivers: { canRead: false } };
    expect(
      carrierCardFocusTarget({ request: 'drivers', fleet, strip: strip.zone, lead: lead.zone, active: asNode(strip.elements[0]) }),
    ).toBe(lead.elements[0]);
  });
});

// ─── The header badge without pendingFleet (decision 12) ─

describe('the carrier card header badge — own marks only (§19.11.2, decision 12)', () => {
  it.each([pl, en])('fleet-only marks: no header badge at all (the strip shows them)', (t) => {
    expect(pendingBadgeText(t, { entity: 'carrier', pendingFields: [] })).toBeNull();
    expect(pendingBadgeText(t, { entity: 'carrier', pendingFields: ['junk'] })).toBeNull();
  });

  it('own marks: the badge, its title without the «Flota: …» line', () => {
    const text = pendingBadgeText(pl, { entity: 'carrier', pendingFields: ['phone'] });
    expect(text?.title).toBe('Do uzupełnienia: Telefon');
    expect(text?.title).not.toContain('Flota');
  });
});

// ─── Stage 8 — «Do uzupełnienia» joins the chain ────────

/**
 * What `returnFromForm` of the page does with a closing form, synchronously:
 * the model's return, and — for a save — `await` then `show` with the record
 * the refetch found (`found`; `null` — gone, or no record in the plan).
 */
function finishForm(
  state: CarrierChain,
  outcome: 'saved' | 'cancelled',
  opts: { found?: Parameters<typeof carrierChainAfterRefresh>[1]; inList?: boolean } = {},
): { waited: boolean; state: CarrierChain } {
  const open = state.shown ? state.open : null;
  if (open === null || state.carrierId === null) throw new Error('no form open');
  const next = carrierChainReturn(open, outcome, { inList: opts.inList ?? true });
  if (next === null) throw new Error(`${open.level} is no form`);
  if (!next.wait || next.to === null) {
    return { waited: false, state: carrierChainReducer(state, { type: 'show', to: next.to }) };
  }
  const waiting = carrierChainReducer(state, { type: 'await', to: next.to });
  expect(carrierChainView(waiting).fleetEnabled).toBe(true); // the lists refetch meanwhile
  const to = carrierChainAfterRefresh(next.to, opts.found ?? null, state.carrierId);
  return { waited: true, state: carrierChainReducer(waiting, { type: 'show', to }) };
}

const D1 = { type: 'drivers', id: 'd1' } as const;
const AT_DRIVERS = reduce([{ type: 'openFleet', tab: 'vehicles' }, { type: 'tab', tab: 'drivers' }], AT_CARD);
const AT_D1 = reduce([{ type: 'openItem', item: D1 }], AT_DRIVERS);

describe('stage 8 transitions — the badges open the forms (§19.11.4 / §19.11.5)', () => {
  it('a badge of the carrier card → the carrier form at THAT field / the first, back to the card', () => {
    expect(reduce([{ type: 'fillCarrier', field: 'insuranceValue' }], AT_CARD).open).toEqual({
      level: 'carrierEdit',
      back: 'card',
      field: 'insuranceValue',
    });
    expect(reduce([{ type: 'fillCarrier', field: PENDING_JUMP_FIRST }], AT_CARD).open).toEqual({
      level: 'carrierEdit',
      back: 'card',
      field: 'first',
    });
  });

  it('the row badge, case 1 → a NEW chain at the carrier form (first field), no card, from the badge', () => {
    expect(reduce([{ type: 'fillCarrierFromRow', carrierId: OTHER }], AT_ITEM)).toEqual({
      carrierId: OTHER,
      open: { level: 'carrierEdit', back: 'table', field: 'first' },
      shown: true,
      fromRowBadge: true,
      tableFocus: null,
    });
  });

  it('the row badge, case 2 → a NEW chain at the fleet dialog on that tab, the card not shown', () => {
    const state = reduce([{ type: 'openFleetFromRow', carrierId: OTHER, tab: 'trailers' }], AT_ITEM);
    expect(state).toEqual({
      carrierId: OTHER,
      open: { level: 'fleet', from: 'trailers', tab: 'trailers', focus: null },
      shown: true,
      fromRowBadge: true,
      tableFocus: null,
    });
    expect(carrierChainView(state).card).toBe(false);
    expect(carrierChainView(state).fleet).toBe(true);
  });

  it('a fleet row\'s badge → the item edit at the first field, back to the fleet dialog', () => {
    expect(reduce([{ type: 'fillItem', item: D1, field: PENDING_JUMP_FIRST }], AT_DRIVERS).open).toEqual({
      level: 'itemEdit',
      from: 'vehicles',
      item: D1,
      back: 'fleet',
      field: 'first',
    });
  });

  it('an item card\'s badge → the item edit at THAT field / the first, back to the card', () => {
    for (const field of ['languages', PENDING_JUMP_FIRST]) {
      expect(reduce([{ type: 'fillItem', item: D1, field }], AT_D1).open).toEqual({
        level: 'itemEdit',
        from: 'vehicles',
        item: D1,
        back: 'item',
        field,
      });
    }
  });

  it('the forms open with their field (focusPendingField), «Edytuj» without one', () => {
    const view = (state: CarrierChain) => carrierChainView(state);
    expect(view(reduce([{ type: 'fillCarrier', field: 'phone' }], AT_CARD)).carrierForm).toBe('phone');
    expect(view(reduce([{ type: 'fillItem', item: D1, field: 'phone' }], AT_D1)).form).toEqual({
      type: 'drivers',
      mode: 'edit',
      field: 'phone',
    });
    expect(view(reduce([{ type: 'editItem', item: D1 }], AT_D1)).form).toEqual({ type: 'drivers', mode: 'edit', field: null });
    expect(view(AT_CARD).carrierForm).toBeNull();
  });

  it('an event that does not fit the open level changes nothing', () => {
    const cases: Array<[CarrierChain, CarrierChainEvent]> = [
      [CARRIER_CHAIN_CLOSED, { type: 'fillCarrier', field: 'phone' }],
      [AT_FLEET, { type: 'fillCarrier', field: 'phone' }],
      [AT_ITEM, { type: 'fillCarrier', field: 'phone' }],
      [AT_CARD, { type: 'fillItem', item: T1, field: 'first' }],
      [AT_ITEM, { type: 'fillItem', item: { type: 'trailers', id: 't2' }, field: 'first' }], // another record
      [CARRIER_CHAIN_CLOSED, { type: 'fillItem', item: T1, field: 'first' }],
    ];
    for (const [state, event] of cases) {
      expect(carrierChainReducer(state, event)).toBe(state);
    }
  });

  it('the row-badge carrier form fetches no fleet lists (nothing of it shows the fleet); the card\'s does', () => {
    const fromRow = reduce([{ type: 'fillCarrierFromRow', carrierId: C }]);
    expect(carrierChainView(fromRow).fleetEnabled).toBe(false);
    expect(carrierChainView(fromRow).carrierForm).toBe('first');
    expect(carrierChainView(reduce([{ type: 'fillCarrier', field: 'phone' }], AT_CARD)).fleetEnabled).toBe(true);
  });
});

describe('stage 8 returns — every new path of the §19.11.4 table', () => {
  const CARRIER_FORM = reduce([{ type: 'fillCarrier', field: 'phone' }], AT_CARD);
  const ROW_FORM = reduce([{ type: 'fillCarrierFromRow', carrierId: C }]);
  const FLEET_ROW_FORM = reduce([{ type: 'fillItem', item: D1, field: PENDING_JUMP_FIRST }], AT_DRIVERS);
  const ITEM_BADGE_FORM = reduce([{ type: 'fillItem', item: D1, field: 'languages' }], AT_D1);

  it('carrier form from the card, cancelled → the card at once, focus on the first remaining badge', () => {
    const { waited, state } = finishForm(CARRIER_FORM, 'cancelled');
    expect(waited).toBe(false);
    expect(state.open).toEqual({ level: 'carrier', focus: 'pending' });
    expect(carrierChainView(state).cardFocus).toBe('pending');
  });

  it('carrier form from the card, saved → the REFRESHED card, only after the refetch (the carrier only)', () => {
    expect(carrierChainReturn(CARRIER_FORM.open!, 'saved', { inList: true })).toEqual({
      to: { level: 'carrier', focus: 'pending' },
      wait: true,
    });
    expect(carrierChainRefreshPlan(CARRIER_FORM.open!)).toEqual({ list: null, record: null });
    const { waited, state } = finishForm(CARRIER_FORM, 'saved');
    expect(waited).toBe(true);
    expect(state.open).toEqual({ level: 'carrier', focus: 'pending' });
    expect(state.tableFocus).toBeNull();
  });

  it.each(['saved', 'cancelled'] as const)('row badge carrier form (case 1), %s → the table at once, focus on its <tr>', (outcome) => {
    expect(carrierChainReturn(ROW_FORM.open!, outcome, { inList: true })).toEqual({ to: null, wait: false });
    // …exactly the row badge of the fleet pages: back to the table, no dialog to reopen.
    expect(fleetEditReturn('rowBadge', outcome, true)).toBe('row');
    const { waited, state } = finishForm(ROW_FORM, outcome);
    expect(waited).toBe(false);
    expect(state).toEqual({ carrierId: C, open: null, shown: true, fromRowBadge: true, tableFocus: { id: C } });
    expect(carrierChainView(state).fleetEnabled).toBe(false);
  });

  it('a fleet row\'s badge, cancelled → the fleet dialog at once, same tab, focus on that badge', () => {
    const { waited, state } = finishForm(FLEET_ROW_FORM, 'cancelled');
    expect(waited).toBe(false);
    expect(state.open).toEqual({
      level: 'fleet',
      from: 'vehicles',
      tab: 'drivers',
      focus: { type: 'drivers', id: 'd1', target: 'badge' },
    });
    // Even when a live update took the row: there is no card to reopen.
    expect(finishForm(FLEET_ROW_FORM, 'cancelled', { inList: false }).waited).toBe(false);
  });

  it('a fleet row\'s badge, saved → the fleet dialog after the refetch of the type\'s list (the badge, the marker)', () => {
    expect(carrierChainRefreshPlan(FLEET_ROW_FORM.open!)).toEqual({ list: 'drivers', record: null });
    const { waited, state } = finishForm(FLEET_ROW_FORM, 'saved');
    expect(waited).toBe(true);
    expect(carrierChainView(state).fleetFocus).toEqual({ type: 'drivers', id: 'd1', target: 'badge' });
    expect(carrierChainView(state).fleetTab).toBe('drivers');
  });

  it('a fleet row\'s badge, record gone → the same dialog and request; the dialog falls back (stage 6)', () => {
    const { state } = finishForm(FLEET_ROW_FORM, 'saved', { found: null });
    expect(carrierChainView(state).fleet).toBe(true);
    expect(carrierChainView(state).fleetTab).toBe('drivers');
    // The dialog tries the badge, then the row; neither on screen → the selected tab.
    const ids = carrierFleetFocusIds('b', 'drivers', carrierChainView(state).fleetFocus);
    expect(ids).toEqual(['b-drivers-badge-d1', 'b-drivers-row-d1']);
    expect(firstFocusable(ids, () => null)).toBeNull();
    // Badge gone after the save, row still there → the row.
    expect(firstFocusable(ids, (id) => (id.includes('-row-') ? id : null))).toBe('b-drivers-row-d1');
  });

  it('an item card\'s badge: back to the card — like «Edytuj» (cancel at once while listed, else after the refetch)', () => {
    for (const outcome of ['saved', 'cancelled'] as const) {
      for (const inList of [true, false]) {
        const badge = carrierChainReturn(ITEM_BADGE_FORM.open!, outcome, { inList });
        const edit = carrierChainReturn({ ...ITEM_BADGE_FORM.open!, field: null } as CarrierChainLevel, outcome, { inList });
        expect(badge).toEqual(edit);
        expect(badge?.to).toEqual({ level: 'item', from: 'vehicles', item: D1 });
      }
    }
    expect(carrierChainRefreshPlan(ITEM_BADGE_FORM.open!)).toEqual({ list: null, record: D1 });
    expect(finishForm(ITEM_BADGE_FORM, 'cancelled').state.open).toEqual({ level: 'item', from: 'vehicles', item: D1 });
    expect(finishForm(ITEM_BADGE_FORM, 'saved', { found: ['drivers', driver('d1')] }).state.open).toEqual({
      level: 'item',
      from: 'vehicles',
      item: D1,
    });
  });

  it('an item card\'s badge, record gone (404 / 403 / another carrier) → the fleet dialog, same tab, the tab focused', () => {
    const elsewhere: CarrierFleetRowArgs = ['drivers', driver('d1', { carrierId: OTHER })];
    for (const found of [null, elsewhere]) {
      expect(finishForm(ITEM_BADGE_FORM, 'saved', { found }).state.open).toEqual({
        level: 'fleet',
        from: 'vehicles',
        tab: 'drivers',
        focus: null,
      });
    }
  });
});

describe('stage 8 — the table focus and the ticket', () => {
  it('case 2: «Wstecz» → the card (focus on the tab\'s strip button), its × → the table, focus on the <tr>', () => {
    const fleet = reduce([{ type: 'openFleetFromRow', carrierId: C, tab: 'drivers' }]);
    const card = reduce([{ type: 'up' }], fleet);
    expect(card.open).toEqual({ level: 'carrier', focus: 'drivers' });
    expect(carrierChainView(card).card).toBe(true);
    expect(reduce([{ type: 'up' }], card)).toEqual({
      carrierId: C,
      open: null,
      shown: true,
      fromRowBadge: true,
      tableFocus: { id: C },
    });
  });

  it('case 2, deeper: fleet → item card → «Wstecz» → fleet → «Wstecz» → card → × → the table, focus on the <tr>', () => {
    const end = reduce(
      [
        { type: 'openFleetFromRow', carrierId: C, tab: 'trailers' },
        { type: 'openItem', item: T1 },
        { type: 'up' },
        { type: 'up' },
        { type: 'up' },
      ],
    );
    expect(end.tableFocus).toEqual({ id: C });
  });

  it('a chain begun at the ROW (not its badge) asks for nothing: the dialogs restore the <tr> themselves', () => {
    expect(reduce([{ type: 'up' }], AT_CARD).tableFocus).toBeNull();
    const saved = finishForm(reduce([{ type: 'fillCarrier', field: 'phone' }], AT_CARD), 'saved').state;
    expect(reduce([{ type: 'up' }], saved).tableFocus).toBeNull();
  });

  it('the card\'s «Edytuj» in a row-badge chain: `up` asks for the row, the sheet\'s opener (abandon) drops it', () => {
    const card = reduce([{ type: 'openFleetFromRow', carrierId: C, tab: 'drivers' }, { type: 'up' }]);
    const closed = reduce([{ type: 'up' }], card);
    expect(closed.tableFocus).toEqual({ id: C });
    // EntityDetailModal: onOpenChange(false), then onEdit → openEdit → cancelPendingReturn (one batch).
    expect(reduce([{ type: 'abandon' }], closed)).toEqual({ ...closed, tableFocus: null });
  });

  it('a new chain drops a pending row focus', () => {
    const closed = finishForm(reduce([{ type: 'fillCarrierFromRow', carrierId: C }]), 'cancelled').state;
    expect(closed.tableFocus).toEqual({ id: C });
    for (const event of [
      { type: 'openCarrier', carrierId: OTHER },
      { type: 'fillCarrierFromRow', carrierId: OTHER },
      { type: 'openFleetFromRow', carrierId: OTHER, tab: 'vehicles' },
    ] as const satisfies readonly CarrierChainEvent[]) {
      expect(reduce([event], closed).tableFocus).toBeNull();
    }
  });

  it('a save of the card\'s carrier form waits under the ticket; another action drops it — the table, no row focus', () => {
    const form = reduce([{ type: 'fillCarrier', field: 'phone' }], reduce([{ type: 'openFleetFromRow', carrierId: C, tab: 'drivers' }, { type: 'up' }]));
    const next = carrierChainReturn(form.open!, 'saved', { inList: true })!;
    const waiting = reduce([{ type: 'await', to: next.to! }], form);
    expect(carrierChainView(waiting).card).toBe(false);
    const tickets = returnTickets();
    const ticket = tickets.take();
    tickets.cancel(); // e.g. a row click meanwhile
    expect(tickets.valid(ticket)).toBe(false);
    expect(reduce([{ type: 'abandon' }], waiting)).toEqual({
      carrierId: C,
      open: null,
      shown: true,
      fromRowBadge: true,
      tableFocus: null,
    });
  });
});

describe('stage 8 — the carrier card focus: the first remaining badge', () => {
  const badge = { name: 'Do uzupełnienia', focus: vi.fn() };

  it('back from a badge\'s form: the header badge, even when a «Brak: …» chip took the default', () => {
    const strip = zone(['Ciągniki']);
    const chip = zone(['Brak: Kierowca']);
    expect(
      carrierCardFocusTarget({
        request: 'pending',
        fleet: ALL_READ,
        strip: strip.zone,
        lead: null,
        active: asNode(chip.elements[0]),
        pending: badge,
      }),
    ).toBe(badge);
    // No fleet, no strip (another host) — still the badge.
    expect(
      carrierCardFocusTarget({ request: 'pending', fleet: null, strip: null, lead: null, active: null, pending: badge }),
    ).toBe(badge);
  });

  it('no badge left (all filled, or static) → the default: braki first, else leave it', () => {
    const strip = zone(['Ciągniki']);
    const lead = zone(['Dodaj: OCP']);
    expect(
      carrierCardFocusTarget({ request: 'pending', fleet: ALL_READ, strip: strip.zone, lead: lead.zone, active: asNode(strip.elements[0]), pending: null }),
    ).toBe(lead.elements[0]);
    const chip = zone(['Brak: Kierowca']);
    expect(
      carrierCardFocusTarget({ request: 'pending', fleet: ALL_READ, strip: strip.zone, lead: lead.zone, active: asNode(chip.elements[0]), pending: null }),
    ).toBeNull();
  });

  it('other requests never take the badge', () => {
    const strip = zone(['Ciągniki', 'Naczepy', 'Kierowcy']);
    expect(
      carrierCardFocusTarget({ request: 'drivers', fleet: ALL_READ, strip: strip.zone, lead: null, active: null, pending: badge }),
    ).toBe(strip.elements[2]);
    expect(
      carrierCardFocusTarget({ request: null, fleet: ALL_READ, strip: strip.zone, lead: null, active: asNode(badge as unknown as FakeElement), pending: badge }),
    ).toBeNull();
  });

  it('pendingBadgeAfter: the marker\'s next sibling, only when it is a button', () => {
    const marker = (next: { tagName: string } | null) => ({ nextElementSibling: next }) as unknown as Element;
    const button = { tagName: 'BUTTON' };
    expect(pendingBadgeAfter(marker(button))).toBe(button);
    expect(pendingBadgeAfter(marker({ tagName: 'SPAN' }))).toBeNull(); // the static badge
    expect(pendingBadgeAfter(marker(null))).toBeNull(); // no own marks: no badge
    expect(pendingBadgeAfter(null)).toBeNull(); // the card not rendered
  });
});

// ─── The carrier row's badge (§19.11.5 cases 1–3) ───────

const NO_FLEET = { vehicles: 0, trailers: 0, drivers: 0 };
const rowOf = (pendingFields: string[], pendingFleet: Partial<typeof NO_FLEET> = {}): CarrierRowPending => ({
  pendingFields,
  pendingFleet: { ...NO_FLEET, ...pendingFleet },
});
const rights = (canWriteCarrier: boolean, read: Partial<Record<CarrierFleetType, boolean>> = {}): CarrierRowRights => ({
  canWriteCarrier,
  canRead: { vehicles: true, trailers: true, drivers: true, ...read },
});

describe('carrierRowBadgeAction — cases 1–3 of the carrier row', () => {
  it('case 1: own catalogued marks + carriers.write → the carrier form (own data first, even with fleet marks)', () => {
    expect(carrierRowBadgeAction(rowOf(['phone']), rights(true))).toEqual({ kind: 'fill' });
    expect(carrierRowBadgeAction(rowOf(['phone'], { vehicles: 2, drivers: 1 }), rights(true))).toEqual({ kind: 'fill' });
  });

  it('case 2: fleet marks only → the fleet dialog on the first marked tab, Ciągniki → Naczepy → Kierowcy', () => {
    expect(carrierRowBadgeAction(rowOf([], { drivers: 1 }), rights(true))).toEqual({ kind: 'openFleet', tab: 'drivers' });
    expect(carrierRowBadgeAction(rowOf([], { trailers: 1, drivers: 3 }), rights(true))).toEqual({
      kind: 'openFleet',
      tab: 'trailers',
    });
    expect(carrierRowBadgeAction(rowOf([], { vehicles: 1, trailers: 1, drivers: 1 }), rights(true))).toEqual({
      kind: 'openFleet',
      tab: 'vehicles',
    });
  });

  it('case 2: own marks but no carriers.write → the fleet dialog when the fleet is marked', () => {
    expect(carrierRowBadgeAction(rowOf(['phone', 'nip'], { trailers: 2 }), rights(false))).toEqual({
      kind: 'openFleet',
      tab: 'trailers',
    });
  });

  it('case 2 skips a marked tab the viewer may not read — the first marked READABLE one', () => {
    expect(
      carrierRowBadgeAction(rowOf([], { vehicles: 1, drivers: 1 }), rights(false, { vehicles: false })),
    ).toEqual({ kind: 'openFleet', tab: 'drivers' });
  });

  it('case 3: nothing fits → static', () => {
    // own marks, no carriers.write, no fleet marks
    expect(carrierRowBadgeAction(rowOf(['phone']), rights(false))).toBeNull();
    // fleet marks only on tabs the viewer cannot read
    expect(carrierRowBadgeAction(rowOf([], { vehicles: 1 }), rights(true, { vehicles: false }))).toBeNull();
    // only an unknown key (no catalogued mark — the badge does not even render)
    expect(carrierRowBadgeAction(rowOf(['junk']), rights(true))).toBeNull();
    // nothing marked
    expect(carrierRowBadgeAction(rowOf([]), rights(true))).toBeNull();
  });

  it('an unknown key next to fleet marks is not «own marks» → case 2', () => {
    expect(carrierRowBadgeAction(rowOf(['junk'], { drivers: 1 }), rights(true))).toEqual({
      kind: 'openFleet',
      tab: 'drivers',
    });
  });
});

describe('carrierRowBadgeProps — the button face and its accessible name (§19.11.8)', () => {
  const handlers = () => ({ fill: vi.fn(), openFleet: vi.fn() });

  it('case 1: onSelect → fill, the default action (named «… — uzupełnij dane»)', () => {
    const h = handlers();
    const props = carrierRowBadgeProps({ kind: 'fill' }, h);
    expect(Object.keys(props)).toEqual(['onSelect']);
    props.onSelect?.();
    expect(h.fill).toHaveBeenCalledTimes(1);
    expect(h.openFleet).not.toHaveBeenCalled();
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: ['phone'],
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
      interactive: true,
    });
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Telefon — uzupełnij dane');
    expect(text?.title).toBe('Do uzupełnienia: Telefon · Flota: 1 ciągn., 0 nacz., 0 kier.');
  });

  it('case 2: onSelect → openFleet(tab), action="openFleet" (named «… — pokaż flotę»)', () => {
    const h = handlers();
    const props = carrierRowBadgeProps({ kind: 'openFleet', tab: 'trailers' }, h);
    expect(props.action).toBe('openFleet');
    props.onSelect?.();
    expect(h.openFleet).toHaveBeenCalledWith('trailers');
    expect(h.fill).not.toHaveBeenCalled();
    for (const [t, name] of [
      [pl, 'Do uzupełnienia: Flota: 0 ciągn., 2 nacz., 0 kier. — pokaż flotę'],
      [en, 'To complete: Fleet: 0 veh., 2 trl., 0 drv. — show the fleet'],
    ] as const) {
      const text = pendingBadgeText(t, {
        entity: 'carrier',
        pendingFields: [],
        pendingFleet: { vehicles: 0, trailers: 2, drivers: 0 },
        interactive: true,
        action: props.action,
      });
      expect(text?.ariaLabel).toBe(name);
    }
  });

  it('case 3: {} — the static badge (no onSelect, no action)', () => {
    expect(carrierRowBadgeProps(null, handlers())).toEqual({});
  });
});

describe('carrierRowAriaLabel — the rowHint tail exactly when the row badge renders', () => {
  const NAME = 'Pokaż szczegóły: transpol01 — Trans-Pol';
  const hint = (t: PendingTranslate) => t('pendingData.rowHint');

  it.each([
    [[], {}],
    [['phone'], {}],
    [['junk'], {}],
    [[], { drivers: 1 }],
    [['junk'], { trailers: 2 }],
    [['nip', 'email'], { vehicles: 1, trailers: 1, drivers: 1 }],
  ] as const)('%j + fleet %j', (pendingFields, fleet) => {
    const row = rowOf([...pendingFields], fleet);
    const renders = pendingBadgeText(pl, { entity: 'carrier', pendingFields: row.pendingFields, pendingFleet: row.pendingFleet }) !== null;
    expect(carrierRowMarked(row)).toBe(renders);
    // Independent of the viewer's rights — the static badge says it too.
    expect(carrierRowAriaLabel(NAME, row, hint(pl))).toBe(renders ? `${NAME}, do uzupełnienia` : NAME);
    expect(carrierRowAriaLabel(NAME, row, hint(en))).toBe(renders ? `${NAME}, to complete` : NAME);
  });
});

describe('«saved» of the carrier form — the mutation cache, as the item forms (W15 / W40)', () => {
  it('an update of THIS carrier (`UpdateCarrierVars.id`) submitted after the opening → saved; another carrier → not', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    const mutation = cache.build(qc, { mutationFn: async (vars: UpdateCarrierVars) => vars.id });
    const vars: UpdateCarrierVars = { id: C, body: {} };
    await mutation.execute(vars);
    expect(savedSince(cache, C, since)).toBe(true);
    expect(savedSince(cache, OTHER, since)).toBe(false);
  });

  it('nothing submitted (Anuluj / Esc / ×) → cancelled', () => {
    expect(savedSince(new QueryClient().getMutationCache(), C, Date.now())).toBe(false);
  });
});

// ─── Sources ─────────────────────────────────────────────

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
/** No whitespace, no trailing commas — formatting-proof matching. */
const squash = (src: string) => src.replace(/\s+/g, '').replace(/,([)\]}])/g, '$1');

const VIEW = '../../app/(employee)/employee/carriers/CarriersView.tsx';
const CARD = './CarrierDetailModal.tsx';
const ITEM_CARDS = {
  vehicles: { file: '../vehicles/VehicleDetailModal.tsx', component: 'VehicleDetailModal', prop: 'vehicle', record: 'vehicleItem' },
  trailers: { file: '../trailers/TrailerDetailModal.tsx', component: 'TrailerDetailModal', prop: 'trailer', record: 'trailerItem' },
  drivers: { file: '../drivers/DriverDetailModal.tsx', component: 'DriverDetailModal', prop: 'driver', record: 'driverItem' },
} as const;
const FORMS = {
  vehicles: { component: 'VehicleFormDialog', prop: 'vehicle' },
  trailers: { component: 'TrailerFormDialog', prop: 'trailer' },
  drivers: { component: 'DriverFormDialog', prop: 'driver' },
} as const;

describe('sources — CarriersView: one chain state', () => {
  const src = code(VIEW);
  const flat = squash(src);

  it('one reducer state, no flag per dialog (the old relay state is gone)', () => {
    expect(src).toContain('const [chain, dispatch] = useReducer(carrierChainReducer, CARRIER_CHAIN_CLOSED);');
    expect(src).toContain('const view = carrierChainView(chain);');
    expect(src).not.toMatch(
      /\b(detailOpen|setDetailOpen|detailId|setDetailId|detailTask|setDetailTask|startDetailTask|backToDetail|backToDetailAfterSave|taskOf|documentTask|pendingReturn)\b/,
    );
  });

  it('useCarrierFleet lives here, on while any level is open or a return waits', () => {
    expect(src).toContain('const fleet = useCarrierFleet(carrierId, { enabled: view.fleetEnabled });');
    expect(src.match(/useCarrierFleet\(/g)).toHaveLength(1);
  });

  it('the carrier card: strip data + opener + its focus request; braki relay as before; its badges', () => {
    expect(src).toContain('const cardCarrier = detailCarrier ?? data?.items[0] ?? null;');
    expect(flat).toContain(
      squash(`<CarrierDetailModal open={view.card} onOpenChange={up} carrier={cardCarrier}
        onEdit={editFromDetail}
        onAddFleet={(entity) => startTask({ kind: 'fleet', entity })}
        onAddDocument={(item) => startTask({ kind: 'document', item })}
        onFillPending={fillCarrier}
        fleet={fleet} onOpenFleet={openFleet} focusOnOpen={view.cardFocus} />`),
    );
  });

  it('the fleet dialog: always mounted (never inside a condition), controlled tab, focus request, row badges', () => {
    expect(flat).toContain(
      squash(`<CarrierFleetDialog open={view.fleet} onOpenChange={up} carrier={detailCarrier ?? NO_FLEET_CARRIER}
        fleet={fleet} tab={view.fleetTab} onTabChange={selectFleetTab} onOpenItem={openItem} onAdd={addItem}
        onFillPending={fillFromFleetRow} focusOnOpen={view.fleetFocus} />`),
    );
    // A sibling right after the (unconditional) carrier card — same level of
    // the returned tree, before the `lockedCarrier &&` block of the forms.
    expect(src).toMatch(/focusOnOpen=\{view\.cardFocus\}\s*\/>\s*<CarrierFleetDialog\b/);
    // …and the card itself follows the «Robocze / Archiwum» tabs that hold the
    // table (docs/14 §19.17.1; its JSX comment stripped to `{}`).
    expect(src).toMatch(/<\/Tabs>\s*\{\}\s*<CarrierDetailModal\b/);
    expect(src.indexOf('<CarrierFleetDialog')).toBeLessThan(src.indexOf('{lockedCarrier && ('));
    expect(src.match(/<CarrierFleetDialog\b/g)).toHaveLength(1);
  });

  it.each(Object.entries(ITEM_CARDS))('%s: the EDITABLE card, «Wstecz», «Edytuj» only with fleet.write, its badges', (type, card) => {
    expect(src).toContain(`import { ${card.component} } from '@/components/${card.file.split('/')[1]}/${card.component}';`);
    expect(flat).toContain(
      squash(`<${card.component} open={view.item === '${type}'} onOpenChange={up} ${card.prop}={${card.record}}
        onEdit={canWriteFleet && ${card.record} ? () => editItem('${type}', ${card.record}) : undefined}
        onFillPending={${card.record} ? (field) => fillItem(field, '${type}', ${card.record}) : undefined}
        closeVariant="back" />`),
    );
    expect(src).toContain(`const ${card.record} = carrierChainItemRecord(lastItem.${type}, fleet.${type}.items);`);
  });

  it('no read-only Fleet* card, no planista card on this page', () => {
    expect(src).not.toMatch(/Fleet(Vehicle|Trailer|Driver)DetailModal|PlanistaVehicleDetailModal/);
  });

  it.each(Object.entries(FORMS))('%s: one form for the chip create, «Dodaj …» and the edit (at a field from a badge)', (type, form) => {
    expect(flat).toContain(
      squash(`<${form.component} open={formMode('${type}') !== null}
        ${form.prop}={formMode('${type}') === 'edit' ? editRecord.${type} : null}
        lockedCarrier={lockedCarrier} focusPendingField={formField('${type}')}
        onClose={formClosed} onCompleted={createCompleted} />`),
    );
  });

  it('the upload dialog of §19.9.3, back to the card through the same close', () => {
    expect(flat).toContain(
      squash(`<CarrierDocumentUploadDialog carrier={view.document ? detailCarrier : null} item={view.document}
        onClose={formClosed} onSaved={documentSaved} />`),
    );
  });

  it('«saved» of an edit from the mutation cache (W15); a create from onCompleted; once per opening', () => {
    expect(flat).toContain(
      squash('savedSince(qc.getMutationCache(), session.recordId, session.openedAt);'),
    );
    expect(flat).toContain(squash("returnFromForm(saved ? 'saved' : 'cancelled', null);"));
    expect(flat).toContain(squash("if (!takeFormSession()) return; returnFromForm('saved', created.id);"));
    expect(flat).toContain(
      squash('const session = formSession.current; formSession.current = null; return session;'),
    );
    // Each form opening starts a session: a brak task, «Dodaj …», «Edytuj» (with its record).
    expect(flat).toContain(squash("beginForm(null); dispatch({ type: 'startTask', task });"));
    expect(flat).toContain(squash("beginForm(null); dispatch({ type: 'addItem', itemType: type });"));
    expect(flat).toContain(squash('beginForm(args[1].id);'));
  });

  it('the return: the model decides, a save waits for the refetch under a ticket; the table never waits', () => {
    expect(flat).toContain(squash('const next = carrierChainReturn(open, outcome, { inList, createdId });'));
    expect(flat).toContain(
      squash("const inList = open.level === 'itemEdit' ? carrierFleetHas(nowFleet, open.item) : true;"),
    );
    expect(flat).toContain(
      squash("if (!next.wait || next.to === null) { dispatch({ type: 'show', to: next.to }); return; }"),
    );
    expect(flat).toContain(
      squash(`const target = next.to; const ticket = tickets.take(); dispatch({ type: 'await', to: target });
        void refreshCarrierChain(qc, plan, id, CHAIN_REFRESH).then((found) => {
          if (!tickets.valid(ticket)) return;
          const to = carrierChainAfterRefresh(target, found, id);`),
    );
    expect(flat).toContain(
      squash('fetchOne: { vehicles: getVehicle, trailers: getTrailer, drivers: getDriver }'),
    );
  });

  it('the ticket: every opener of the page drops a waiting return', () => {
    expect(flat).toContain(
      squash("const cancelPendingReturn = useCallback(() => { tickets.cancel(); dispatch({ type: 'abandon' }); }, [tickets]);"),
    );
    for (const opener of [
      'openResetPassword',
      'openEdit',
      'resumeOnboarding',
      // docs/39 — «Archiwizuj» / «Przywróć» / «Usuń trwale» of a row.
      'openLifecycle',
      // Stage 8 — the carrier row badge starts a chain of its own.
      'fillCarrierFromRow',
      'openFleetFromRow',
    ]) {
      expect(flat).toMatch(new RegExp(`const${opener}=useCallback\\(\\([^)]*\\)=>\\{cancelPendingReturn\\(\\);`));
    }
    expect(flat).toMatch(/constopenCreate=\(\)=>\{cancelPendingReturn\(\);/);
    expect(flat).toMatch(/constopenDetail=\(row:CarrierDto\)=>\{cancelPendingReturn\(\);/);
    // §19.17.1 — so does the «Robocze / Archiwum» switch.
    expect(flat).toMatch(/constswitchView=\(next:string\)=>\{[^}]*cancelPendingReturn\(\);/);
  });

  it('×, Esc, «Zamknij» / «Wstecz» of the card, the fleet dialog and the item cards: one handler, one level up', () => {
    expect(flat).toContain(squash("const up = useCallback((open: boolean) => { if (!open) dispatch({ type: 'up' }); }, []);"));
    expect(src.match(/onOpenChange=\{up\}/g)).toHaveLength(5);
  });
});

// ─── Stage 8 — «Do uzupełnienia» on the carriers page ───

describe('sources — CarriersView: every «Do uzupełnienia» wired (stage 8)', () => {
  const src = code(VIEW);
  const flat = squash(src);

  it('the carrier TABLE row badge: own marks + the fleet, `tableRow`, a button by cases 1–2', () => {
    expect(flat).toContain(
      squash(`<PendingDataBadge entity="carrier" pendingFields={row.pendingFields} pendingFleet={row.pendingFleet}
        context="tableRow"
        {...carrierRowBadgeProps(carrierRowBadgeAction(row, rowRights), {
          fill: () => fillCarrierFromRow(row),
          openFleet: (tab) => openFleetFromRow(row, tab),
        })} />`),
    );
    // One row badge; the NIP cell's bare badge stays static (§19.11.5).
    expect(src.match(/<PendingDataBadge\b/g)).toHaveLength(2);
    expect(flat).toContain(squash("row.pendingFields.includes('nip') ? ( <PendingDataBadge /> )"));
  });

  it('the row rights: carriers.write for case 1, the tab read rights (the fleet hook\'s) for case 2', () => {
    expect(src).toContain("const canWriteCarrier = useCan('carriers.write');");
    expect(flat).toContain(
      squash(`canRead: { vehicles: canReadVehicles, trailers: canReadTrailers, drivers: canReadDrivers }`),
    );
    expect(flat).toContain(squash('const canReadVehicles = fleet.vehicles.canRead;'));
  });

  it('case 1 / case 2: a new chain each, the row as the snapshot; case 1 opens a form session', () => {
    expect(flat).toContain(
      squash(`cancelPendingReturn(); setDetailSnapshot(row); beginForm(row.id);
        dispatch({ type: 'fillCarrierFromRow', carrierId: row.id });`),
    );
    expect(flat).toContain(
      squash(`cancelPendingReturn(); setDetailSnapshot(row);
        dispatch({ type: 'openFleetFromRow', carrierId: row.id, tab });`),
    );
  });

  it('the row: an anchor on the identity cell, the name with the rowHint tail (§6.4.3, §19.11.6 A)', () => {
    expect(flat).toContain(squash('<div {...rowAnchorProps(row.id)} className="flex flex-col gap-1 min-w-0">'));
    expect(flat).toContain(
      squash(`rowAriaLabel={(r) =>
        carrierRowAriaLabel(tA11y('showDetails', { name: carrierLabelOf(r) }), r, tPending('rowHint'))
      }`),
    );
    expect(src).toContain("const tA11y = useTranslations('fleet.a11y');");
    expect(src).toContain("const tPending = useTranslations('pendingData');");
  });

  it('back in the table: the row\'s <tr> takes focus — a passive effect on the one-shot request', () => {
    expect(flat).toContain(
      squash('useEffect(() => { if (chain.tableFocus) focusTableRow(document, chain.tableFocus.id); }, [chain.tableFocus]);'),
    );
  });

  it('the card\'s badges: a form session on the carrier, then the level', () => {
    expect(flat).toContain(
      squash(`const fillCarrier = (field: PendingJumpRequest) => {
        if (carrierId === null) return;
        beginForm(carrierId);
        dispatch({ type: 'fillCarrier', field });
      };`),
    );
  });

  it('the item badges: a form session on the record, its edit record, then the level; a fleet row asks for the first', () => {
    expect(flat).toContain(
      squash(`const fillItem = (field: PendingJumpRequest, ...args: CarrierFleetRowArgs) => {
        beginForm(args[1].id);
        setEditRecord(withFleetRecord(NO_FLEET_RECORDS, ...args));
        dispatch({ type: 'fillItem', item: { type: args[0], id: args[1].id }, field });
      };`),
    );
    expect(flat).toContain(
      squash('const fillFromFleetRow: CarrierFleetRowHandler = (...args) => fillItem(PENDING_JUMP_FIRST, ...args);'),
    );
    expect(flat).toContain(
      squash("const formField = (type: CarrierFleetType) => view.form?.type === type ? (view.form.field ?? undefined) : undefined;"),
    );
  });

  it('the chain\'s carrier form: mounted closed once a carrier primes it, at the field, the chain\'s close', () => {
    expect(flat).toContain(
      squash(`{cardCarrier && (
        <CarrierFormDialog open={view.carrierForm !== null} carrier={cardCarrier}
          focusPendingField={view.carrierForm ?? undefined} onClose={formClosed} />
      )}`),
    );
    // The edit sheet («⋯ → Edytuj», the card's «Edytuj») — unchanged, back to the table (decision 15).
    expect(flat).toContain(
      squash('<CarrierFormDialog open={sheetOpen} carrier={target} onClose={() => setSheetOpen(false)} />'),
    );
    expect(flat).toContain(squash('const editFromDetail = () => { if (detailCarrier) openEdit(detailCarrier); };'));
    expect(src.match(/<CarrierFormDialog\b/g)).toHaveLength(2);
  });

  it('every badge host on this page passes onFillPending: the card, the fleet dialog, the three item cards', () => {
    expect(src.match(/onFillPending=/g)).toHaveLength(5);
  });

  // What the chain relies on outside its files (no change there).
  it('assumption: a successful carrier edit closes through onClose (savedSince reads it); the jump is edit-only', () => {
    const form = squash(code('../../app/(employee)/employee/carriers/CarrierFormDialog.tsx'));
    expect(form).toContain(
      squash("const updateM = useUpdateCarrier({ onSuccess: () => { toast.success(tCommon('saved')); onClose(); },"),
    );
    expect(form).toContain(squash('updateM.mutate({ id: carrier.id, body: rest as UpdateCarrierDto, files });'));
    expect(form).toContain(squash('usePendingJump(open, isEdit ? focusPendingField : undefined);'));
    expect(squash(code('../../lib/hooks/useCarriers.ts'))).toMatch(/exportinterfaceUpdateCarrierVars\{id:string;/);
  });
});

describe('sources — CarrierDetailModal', () => {
  const src = code(CARD);
  const flat = squash(src);

  it('the header badge: own pendingFields only, no pendingFleet (decision 12)', () => {
    expect(src).toMatch(
      /const badges: ReactNode = \([\s\S]*?<PendingDataBadge\s+entity="carrier"\s+pendingFields=\{carrier\.pendingFields\}\s+\{\.\.\.pendingHeaderBadgeProps\(fill, 'carrier', carrier\.pendingFields\)\}\s*\/>\s*<\/>\s*\);/,
    );
    expect(src).not.toContain('pendingFleet=');
  });

  it('the strip in headerExtra, only with the host\'s fleet + opener AND a readable type', () => {
    expect(flat).toContain(
      squash(`const strip: ReactNode = fleet && onOpenFleet && carrierFleetStripVisible(fleet) ? (
        <div ref={stripRef}><CarrierFleetStrip carrier={carrier} fleet={fleet} onOpen={onOpenFleet} /></div>
      ) : undefined;`),
    );
    expect(flat).toContain(squash('headerExtra={strip}'));
    expect(flat).toContain(squash('<div ref={leadRef}><MissingDocumentsNotice'));
  });

  it('focus on open: an effect on `open` (after DialogContent\'s), request read at open, hooks before the bail', () => {
    expect(flat).toContain(
      squash(`useEffect(() => {
        if (!open) return;
        const { request, fleet: openFleet } = openFocus.current;
        carrierCardFocusTarget({
          request,
          fleet: openFleet ?? null,
          strip: stripRef.current,
          lead: leadRef.current,
          active: document.activeElement,
          pending: pendingBadgeAfter(pendingMarkRef.current),
        })?.focus();
      }, [open]);`),
    );
    expect(src.indexOf('useEffect(')).toBeLessThan(src.indexOf('if (!carrier) return null;'));
    expect(src).toContain('focusOnOpen = null,');
    expect(src).toContain('focusOnOpen?: CarrierCardFocus;');
  });

  it('the header badge\'s marker: a hidden span right before it, nothing between', () => {
    expect(src).toMatch(
      /<span ref=\{pendingMarkRef\} hidden \/>\s*\{\}\s*<PendingDataBadge\s+entity="carrier"\s+pendingFields=\{carrier\.pendingFields\}/,
    );
    expect(src.match(/pendingMarkRef/g)).toHaveLength(3); // the ref, the marker, the effect
  });

  it('the strip renders nothing but its entry buttons (the focus rule counts them)', () => {
    const strip = code('./CarrierFleetStrip.tsx');
    expect(strip.match(/<Button\b/g)).toHaveLength(1);
    expect(strip).not.toMatch(/<button\b/);
    expect(strip.indexOf('<Button')).toBeGreaterThan(strip.indexOf('entries.map('));
  });
});

describe('sources — the three item cards: a close-variant pass-through, «Zamknij» by default', () => {
  it.each(Object.values(ITEM_CARDS))('$component', (card) => {
    const src = code(card.file);
    expect(src).toContain("closeVariant?: EntityDetailModalProps['closeVariant'];");
    expect(src).toContain("closeVariant = 'close',");
    expect(src.match(/closeVariant=\{closeVariant\}/g)).toHaveLength(1);
  });
});

describe('untouched surfaces', () => {
  const READ_ONLY = [
    '../fleet/FleetVehicleDetailModal.tsx',
    '../fleet/FleetTrailerDetailModal.tsx',
    '../fleet/FleetDriverDetailModal.tsx',
    '../fleet/PlanistaVehicleDetailModal.tsx',
    '../carrier/CarrierFleetPanel.tsx',
    // docs/42 stage 4 — the phone cards of the same read-only tabs.
    '../carrier/CarrierFleetCards.tsx',
  ];

  it.each(READ_ONLY)('%s: no «Wstecz», no badge buttons, no chain', (file) => {
    const src = read(file);
    for (const token of ['closeVariant', 'onFillPending', 'CarrierFleetDialog', 'CarrierFleetStrip', 'onOpenFleet']) {
      expect(src).not.toContain(token);
    }
  });

  // 2026-11-23 — the opieka drill-down's badges are buttons (the list pages'
  // relay), but it is still no chain: no «Wstecz», no fleet dialog / strip.
  it('OpiekunCarrierDetailView: badge buttons through the relay, no chain', () => {
    const src = read('../../app/(employee)/employee/opieka/carriers/[login]/OpiekunCarrierDetailView.tsx');
    for (const token of ['closeVariant', 'CarrierFleetDialog', 'CarrierFleetStrip', 'onOpenFleet']) {
      expect(src).not.toContain(token);
    }
    expect(src).toContain('useFleetEditRelay');
    expect(src).toContain('onFillPending');
  });

  it.each([
    '../../app/(employee)/employee/vehicles/VehiclesView.tsx',
    '../../app/(employee)/employee/trailers/TrailersView.tsx',
    '../../app/(employee)/employee/drivers/DriversView.tsx',
  ])('%s: the fleet pages keep «Zamknij» and their stage-4 relay (decision 15)', (file) => {
    const src = read(file);
    expect(src).not.toContain('closeVariant');
    expect(src).toContain('useFleetEditRelay');
  });
});
