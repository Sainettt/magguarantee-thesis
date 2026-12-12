// docs/14 §19.11.4 / §19.11.5 / §19.11.6 A (stage 4 of §19.11.13) — the card ↔
// edit form relay of `/employee/vehicles`, `/employee/trailers` and
// `/employee/drivers`.
//
// No DOM in the web tests (vitest.config.ts): the decisions live in
// `fleetEditRelay.ts` and are pinned first — the return target, «saved» read
// from a REAL TanStack mutation cache (the forms call the same `onClose` after
// a save and after «Anuluj»), the refetch against a real QueryClient, the row
// focus on a fake root. The `sources` block pins how the hook and the three
// pages wire them.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { PENDABLE_FIELDS } from '@magguarantee/shared';

import {
  ROW_ANCHOR_ATTR,
  cardReturnAfterRefresh,
  fleetEditReturn,
  focusTableRow,
  fresherRecord,
  refreshFleetRecord,
  rowAnchorProps,
  rowAnchorSelector,
  savedSince,
  withPendingRowHint,
  type FleetEditOrigin,
  type FleetEditOutcome,
} from './fleetEditRelay';

const ORIGINS: FleetEditOrigin[] = ['create', 'rowAction', 'cardEdit', 'rowBadge', 'cardBadge'];
const OUTCOMES: FleetEditOutcome[] = ['saved', 'cancelled'];

describe('fleetEditReturn — where the form hands over (§19.11.4)', () => {
  it.each(['create', 'rowAction'] as const)('%s → the table, as before, whatever happened', (origin) => {
    for (const outcome of OUTCOMES) {
      for (const inList of [true, false]) {
        expect(fleetEditReturn(origin, outcome, inList)).toBe('table');
      }
    }
  });

  it('the card «Edytuj» keeps its old return — the table, never the card (decision 15)', () => {
    for (const outcome of OUTCOMES) {
      for (const inList of [true, false]) {
        expect(fleetEditReturn('cardEdit', outcome, inList)).toBe('table');
      }
    }
  });

  it('the row badge → the table with focus on the row, saved or cancelled', () => {
    for (const outcome of OUTCOMES) {
      for (const inList of [true, false]) {
        expect(fleetEditReturn('rowBadge', outcome, inList)).toBe('row');
      }
    }
  });

  it('a card badge, cancelled → the card at once', () => {
    expect(fleetEditReturn('cardBadge', 'cancelled', true)).toBe('card');
  });

  it('a card badge, saved → the card only after the refetch (no blink of the fixed badge)', () => {
    expect(fleetEditReturn('cardBadge', 'saved', true)).toBe('cardAfterRefresh');
    expect(fleetEditReturn('cardBadge', 'saved', false)).toBe('cardAfterRefresh');
  });

  it('a card badge, cancelled, the record left the list meanwhile → the refetch decides', () => {
    expect(fleetEditReturn('cardBadge', 'cancelled', false)).toBe('cardAfterRefresh');
  });

  it('only a card badge ever leads back to a card', () => {
    for (const origin of ORIGINS) {
      for (const outcome of OUTCOMES) {
        for (const inList of [true, false]) {
          const to = fleetEditReturn(origin, outcome, inList);
          expect(to === 'card' || to === 'cardAfterRefresh').toBe(origin === 'cardBadge');
        }
      }
    }
  });
});

describe('cardReturnAfterRefresh — table vs card vs table-because-gone', () => {
  it('the record came back → the card, on that fresh copy', () => {
    const record = { id: 'v1', updatedAt: '2026-11-19T10:00:00.000Z' };
    expect(cardReturnAfterRefresh(record)).toEqual({ to: 'card', record });
  });

  it('gone (deleted, out of scope) → the table; the card does not reopen', () => {
    expect(cardReturnAfterRefresh(null)).toEqual({ to: 'table' });
  });

  it('the whole path: saved from a card badge, then gone → the table', () => {
    expect(fleetEditReturn('cardBadge', 'saved', true)).toBe('cardAfterRefresh');
    expect(cardReturnAfterRefresh(null).to).toBe('table');
  });
});

describe('fresherRecord — the card reads the live row, unless the copy is newer', () => {
  const row = (updatedAt: string, tag: string) => ({ id: 'v1', updatedAt, tag });
  const OLD = '2026-11-19T10:00:00.000Z';
  const NEW = '2026-11-19T10:05:00.000Z';

  it('the live row wins a tie (status changes do not touch updatedAt)', () => {
    expect(fresherRecord(row(OLD, 'live'), row(OLD, 'snap'))?.tag).toBe('live');
  });

  it('a newer live row wins over the click-time snapshot', () => {
    expect(fresherRecord(row(NEW, 'live'), row(OLD, 'snap'))?.tag).toBe('live');
  });

  it('the refetched copy wins while the list still holds the pre-save row', () => {
    expect(fresherRecord(row(OLD, 'live'), row(NEW, 'snap'))?.tag).toBe('snap');
  });

  it('either alone; neither → null', () => {
    expect(fresherRecord(null, row(OLD, 'snap'))?.tag).toBe('snap');
    expect(fresherRecord(row(OLD, 'live'), null)?.tag).toBe('live');
    expect(fresherRecord(undefined, undefined)).toBeNull();
  });
});

/** A promise to settle by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('savedSince — «saved» from the mutation cache, not a form prop', () => {
  type Vars = { id: string; body: Record<string, unknown> };

  it('the form closes from the update onSuccess → already counts as saved there', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    let atClose: boolean | undefined;
    // The forms: `useUpdateX({ onSuccess: () => { toast…; onClose(); } })`.
    const mutation = cache.build(qc, {
      mutationFn: async (vars: Vars) => vars.id,
      onSuccess: () => {
        atClose = savedSince(cache, 'v1', since);
      },
    });
    await mutation.execute({ id: 'v1', body: {} });
    expect(atClose).toBe(true);
    // …and after TanStack has marked it `success`.
    expect(mutation.state.status).toBe('success');
    expect(savedSince(cache, 'v1', since)).toBe(true);
  });

  it('nothing submitted → a cancel', () => {
    const qc = new QueryClient();
    expect(savedSince(qc.getMutationCache(), 'v1', Date.now())).toBe(false);
  });

  it('a failed save, then «Anuluj» → a cancel', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    const mutation = cache.build(qc, {
      mutationFn: async (vars: Vars): Promise<string> => {
        throw new Error(`409 ${vars.id}`);
      },
    });
    await expect(mutation.execute({ id: 'v1', body: {} })).rejects.toThrow('409');
    expect(savedSince(cache, 'v1', since)).toBe(false);
  });

  it('«Anuluj» while the save still runs → saved (the record is changing)', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    const gate = deferred<void>();
    const mutation = cache.build(qc, {
      mutationFn: (vars: Vars) => gate.promise.then(() => vars.id),
    });
    const done = mutation.execute({ id: 'v1', body: {} });
    await vi.waitFor(() => expect(mutation.state.status).toBe('pending'));
    expect(savedSince(cache, 'v1', since)).toBe(true);
    gate.resolve();
    await done;
  });

  it('a save of an earlier opening of the form → not this one', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const earlier = cache.build(qc, { mutationFn: async (vars: Vars) => vars.id });
    await earlier.execute({ id: 'v1', body: {} });
    expect(savedSince(cache, 'v1', earlier.state.submittedAt)).toBe(true);
    expect(savedSince(cache, 'v1', earlier.state.submittedAt + 1)).toBe(false);
  });

  it('a save of another record → not this one', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    const other = cache.build(qc, { mutationFn: async (vars: Vars) => vars.id });
    await other.execute({ id: 'v2', body: {} });
    expect(savedSince(cache, 'v1', since)).toBe(false);
    expect(savedSince(cache, 'v2', since)).toBe(true);
  });

  it('another variables shape (e.g. a deactivate keyed by a bare id) → not an edit save', async () => {
    const qc = new QueryClient();
    const cache = qc.getMutationCache();
    const since = Date.now();
    const bare = cache.build(qc, { mutationFn: async (id: string) => id });
    await bare.execute('v3');
    expect(savedSince(cache, 'v3', since)).toBe(false);
  });
});

describe('refreshFleetRecord — the refetch before the card reopens', () => {
  const KEY = ['vehicles'] as const;
  const detailKey = (id: string) => [...KEY, 'detail', id];

  it('resolves with the record fetched fresh by id, into the detail entry of useVehicle', async () => {
    const qc = new QueryClient();
    qc.setQueryData(detailKey('v1'), { id: 'v1', updatedAt: 'old' });
    const fetchOne = vi.fn(async (id: string) => ({ id, updatedAt: 'new' }));
    const found = await refreshFleetRecord(qc, KEY, 'v1', fetchOne);
    expect(found).toEqual({ id: 'v1', updatedAt: 'new' });
    expect(fetchOne).toHaveBeenCalledWith('v1');
    expect(qc.getQueryData(detailKey('v1'))).toEqual(found);
  });

  it('gone (404 / 403) → null, never rejects, and no global error toast', async () => {
    const qc = new QueryClient();
    const fetchOne = vi.fn(async (): Promise<{ id: string }> => {
      throw new Error('404');
    });
    await expect(refreshFleetRecord(qc, KEY, 'v1', fetchOne)).resolves.toBeNull();
    expect(qc.getQueryCache().find({ queryKey: detailKey('v1') })?.meta).toEqual({
      suppressGlobalError: true,
    });
  });

  it('waits for the active list — joining the refetch the save already started', async () => {
    const qc = new QueryClient();
    let version = 0;
    const listKey = [...KEY, 'list', { limit: 200 }];
    const listFn = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      version += 1;
      return { items: [], version };
    });
    const observer = new QueryObserver(qc, { queryKey: listKey, queryFn: listFn });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(qc.getQueryData(listKey)).toEqual({ items: [], version: 1 }));

    // The update mutation's own invalidation…
    void qc.invalidateQueries({ queryKey: KEY });
    // …is joined (`cancelRefetch: false`), not cancelled and restarted.
    await refreshFleetRecord(qc, KEY, 'v1', async (id) => ({ id }));
    expect(qc.getQueryData(listKey)).toEqual({ items: [], version: 2 });
    expect(listFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe('the row anchor and the <tr> focus (§19.11.4 «в таблицу — <tr> строки»)', () => {
  it('rowAnchorProps / rowAnchorSelector agree', () => {
    expect(rowAnchorProps('v1')).toEqual({ [ROW_ANCHOR_ATTR]: 'v1' });
    expect(rowAnchorSelector('v1')).toBe('[data-row-anchor="v1"]');
    expect(rowAnchorSelector('a"b\\c')).toBe('[data-row-anchor="a\\"b\\\\c"]');
  });

  function fakeRoot(anchors: Record<string, { closest: (s: string) => unknown }>) {
    const querySelector = vi.fn((selector: string) => {
      const id = Object.keys(anchors).find((key) => rowAnchorSelector(key) === selector);
      return id === undefined ? null : anchors[id];
    });
    return { root: { querySelector } as unknown as ParentNode, querySelector };
  }

  it("focuses the anchor's <tr>", () => {
    const focus = vi.fn();
    const closest = vi.fn((selector: string) => (selector === 'tr' ? { focus } : null));
    const { root } = fakeRoot({ v1: { closest } });
    expect(focusTableRow(root, 'v1')).toBe(true);
    expect(closest).toHaveBeenCalledWith('tr');
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('the row is not on screen (left the list) → false, nothing focused', () => {
    const { root, querySelector } = fakeRoot({});
    expect(focusTableRow(root, 'v9')).toBe(false);
    expect(querySelector).toHaveBeenCalledWith('[data-row-anchor="v9"]');
  });

  it('an anchor outside a <tr> → false', () => {
    const { root } = fakeRoot({ v1: { closest: () => null } });
    expect(focusTableRow(root, 'v1')).toBe(false);
  });
});

function translator(locale: 'pl' | 'en') {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  });
}

describe('withPendingRowHint — the row name of §19.11.6 A', () => {
  const pl = translator('pl');
  const en = translator('en');

  it('a marked row gets «, do uzupełnienia» after the §6.4.3 name', () => {
    const name = pl('fleet.a11y.showDetails', { name: 'WGM1234 · 117' });
    expect(withPendingRowHint(name, 'vehicle', ['type'], pl('pendingData.rowHint'))).toBe(
      'Pokaż szczegóły: WGM1234 · 117, do uzupełnienia',
    );
    const enName = en('fleet.a11y.showDetails', { name: 'Jan Kowalski' });
    expect(withPendingRowHint(enName, 'driver', ['phone'], en('pendingData.rowHint'))).toBe(
      'Show details: Jan Kowalski, to complete',
    );
  });

  it('exactly when the row badge renders: catalogued own marks only', () => {
    const hint = ', H';
    expect(withPendingRowHint('N', 'trailer', null, hint)).toBe('N');
    expect(withPendingRowHint('N', 'trailer', [], hint)).toBe('N');
    expect(withPendingRowHint('N', 'trailer', ['junk'], hint)).toBe('N');
    expect(withPendingRowHint('N', 'trailer', ['phone'], hint)).toBe('N'); // a driver key
    for (const entity of ['vehicle', 'trailer', 'driver'] as const) {
      for (const key of PENDABLE_FIELDS[entity]) {
        expect(withPendingRowHint('N', entity, [key], hint)).toBe('N, H');
      }
    }
  });
});

describe('sources', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  /** Comments out — a note may mention anything. */
  const code = (path: string) =>
    read(path)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  /** No whitespace, no trailing commas — formatting-proof matching. */
  const squash = (src: string) => src.replace(/\s+/g, '').replace(/,([)\]}])/g, '$1');

  const PAGES = {
    vehicle: {
      file: '../../app/(employee)/employee/vehicles/VehiclesView.tsx',
      dto: 'VehicleDto',
      key: 'VEHICLES_KEY',
      fetchOne: 'getVehicle',
      identity: 'plate',
      card: 'VehicleDetailModal',
      cardProp: 'vehicle',
      form: 'VehicleFormDialog',
      name: 'formatVehicleLabel(r)',
      bareBadges: 1, // Typ
    },
    trailer: {
      file: '../../app/(employee)/employee/trailers/TrailersView.tsx',
      dto: 'TrailerDto',
      key: 'TRAILERS_KEY',
      fetchOne: 'getTrailer',
      identity: 'plate',
      card: 'TrailerDetailModal',
      cardProp: 'trailer',
      form: 'TrailerFormDialog',
      name: 'r.plateNumber',
      bareBadges: 1, // Typ
    },
    driver: {
      file: '../../app/(employee)/employee/drivers/DriversView.tsx',
      dto: 'DriverDto',
      key: 'DRIVERS_KEY',
      fetchOne: 'getDriver',
      identity: 'name',
      card: 'DriverDetailModal',
      cardProp: 'driver',
      form: 'DriverFormDialog',
      name: '`${r.firstName} ${r.lastName}`',
      bareBadges: 2, // Telefon, Dokument
    },
  } as const;

  for (const [entity, page] of Object.entries(PAGES)) {
    const src = code(page.file);
    const flat = squash(src);

    it(`${entity}: the relay owns the card and the form (live list, by id)`, () => {
      expect(flat).toContain(
        squash(
          `const relay = useFleetEditRelay<${page.dto}>({ rows: data?.items, resourceKey: ${page.key}, fetchOne: ${page.fetchOne} });`,
        ),
      );
      expect(flat).toContain(squash('onRowClick={relay.openDetail}'));
      // The old per-page state is gone.
      expect(src).not.toMatch(/\b(sheetOpen|setSheetOpen|detailTarget|setDetailTarget|editFromDetail)\b/);
      // The delete dialog cancels a card return in flight, like every opener.
      expect(flat).toMatch(/constopenDelete=useCallback\(\([^)]*\)=>\{cancelPendingReturn\(\);/);
    });

    it(`${entity}: the row badge — identity cell, context="tableRow", fleet.write, 'first'`, () => {
      expect(src).toContain("const canWriteFleet = useCan('fleet.write');");
      // The identity column is the first one, and holds the anchor + the badge.
      const columns = src.slice(src.indexOf('const columns = useMemo'));
      const firstColumn = columns.slice(0, columns.indexOf('\n      },'));
      expect(firstColumn).toContain(`id: '${page.identity}'`);
      expect(squash(firstColumn)).toContain(squash('{...rowAnchorProps(row.id)}'));
      expect(squash(firstColumn)).toContain(
        squash(
          `<PendingDataBadge entity="${entity}" pendingFields={row.pendingFields} context="tableRow" ` +
            `{...pendingHeaderBadgeProps(pendingFillAction(canWriteFleet, (key) => fillFromRow(row, key)), '${entity}', row.pendingFields)} />`,
        ),
      );
    });

    it(`${entity}: the bare badges of the other cells stay static (§19.11.5)`, () => {
      expect(src.match(/context="tableRow"/g)).toHaveLength(1);
      const tags = [...src.matchAll(/<PendingDataBadge\b[\s\S]*?\/>/g)].map((m) => squash(m[0]));
      expect(tags.filter((tag) => tag === '<PendingDataBadge/>')).toHaveLength(page.bareBadges);
      expect(tags).toHaveLength(page.bareBadges + 1);
      expect(src).not.toMatch(/\bonSelect=|\bfieldLabel=/);
    });

    it(`${entity}: the row name — §6.4.3 «Pokaż szczegóły: …» + the rowHint tail`, () => {
      expect(src).toContain("const tA11y = useTranslations('fleet.a11y');");
      expect(src).toContain("const tPending = useTranslations('pendingData');");
      expect(flat).toContain(
        squash(
          `rowAriaLabel={(r) => withPendingRowHint(tA11y('showDetails', { name: ${page.name} }), '${entity}', r.pendingFields, tPending('rowHint'))}`,
        ),
      );
    });

    it(`${entity}: the card — live record, «Edytuj» and the badges through the relay`, () => {
      expect(flat).toContain(
        squash(
          `<${page.card} open={relay.detail.open} onOpenChange={relay.detail.onOpenChange} ` +
            `${page.cardProp}={relay.detail.record} onEdit={relay.detail.onEdit} onFillPending={relay.detail.onFillPending} />`,
        ),
      );
    });

    it(`${entity}: the form — the relay's record, jump request and close`, () => {
      expect(flat).toContain(
        squash(
          `<${page.form} open={relay.form.open} ${page.cardProp}={relay.form.record} ` +
            `focusPendingField={relay.form.focusPendingField} onClose={relay.form.onClose} />`,
        ),
      );
    });
  }

  describe('the hook', () => {
    const hook = squash(code('./useFleetEditRelay.ts'));

    it('each opener names its origin; «Edytuj» of the card is `cardEdit` (→ the table)', () => {
      expect(hook).toContain(squash("const openCreate = useCallback(() => openForm(null, 'create'), [openForm]);"));
      expect(hook).toContain(squash("const openEdit = useCallback((row: T) => openForm(row, 'rowAction'), [openForm]);"));
      expect(hook).toContain(squash("(row: T, key: PendingJumpRequest) => openForm(row, 'rowBadge', key)"));
      expect(hook).toMatch(
        /consteditFromDetail=useCallback\(\(\)=>\{constrecord=latest\.current\.detailRecord;if\(record\)openForm\(record,'cardEdit'\);\}/,
      );
      expect(hook).toMatch(
        /constfillFromDetail=useCallback\(\(key:PendingJumpRequest\)=>\{constrecord=latest\.current\.detailRecord;if\(!record\)return;setDetailOpen\(false\);openForm\(record,'cardBadge',key\);\}/,
      );
      expect(hook).toContain(squash('onEdit: editFromDetail, onFillPending: fillFromDetail'));
    });

    it('every opening cancels a card return in flight (the ticket)', () => {
      expect(hook).toMatch(/constopenForm=useCallback\([^]*?\{pendingReturn\.current\+=1;session\.current=/);
      expect(hook).toMatch(/constopenDetail=useCallback\(\(row:T\)=>\{pendingReturn\.current\+=1;/);
      expect(hook).toContain(squash('const ticket = ++pendingReturn.current;'));
      expect(hook).toContain(squash('if (pendingReturn.current !== ticket) return;'));
    });

    it('the close: once per opening, «saved» since the opening, the decision of fleetEditReturn', () => {
      expect(hook).toContain(squash('const current = session.current; if (!current) return; session.current = null;'));
      expect(hook).toContain(squash('savedSince(qc.getMutationCache(), record.id, current.openedAt)'));
      expect(hook).toContain(squash('switch (fleetEditReturn(current.origin, outcome, inList))'));
      expect(hook).toContain(squash('const next = cardReturnAfterRefresh(found); if (next.to === \'table\') return;'));
    });

    it('the row focus runs as an effect — after the form dialog restored its own focus', () => {
      expect(hook).toContain(squash('useEffect(() => { if (rowFocus) focusTableRow(document, rowFocus.id); }, [rowFocus]);'));
    });
  });

  // What the relay relies on outside its own files.
  describe('assumptions', () => {
    it.each([
      ['../../app/(employee)/employee/vehicles/VehicleFormDialog.tsx', 'useUpdateVehicle'],
      ['../../app/(employee)/employee/trailers/TrailerFormDialog.tsx', 'useUpdateTrailer'],
      ['../../app/(employee)/employee/drivers/DriverFormDialog.tsx', 'useUpdateDriver'],
    ])('%s: a successful edit closes through onClose (savedSince reads it)', (file, hook) => {
      expect(squash(code(file))).toContain(
        squash(`const updateM = ${hook}({ onSuccess: () => { toast.success(tCommon('saved')); onClose(); },`),
      );
    });

    it.each([
      ['../hooks/useVehicles.ts', 'VEHICLES_KEY', 'UpdateVehicleVars'],
      ['../hooks/useTrailers.ts', 'TRAILERS_KEY', 'UpdateTrailerVars'],
      ['../hooks/useDrivers.ts', 'DRIVERS_KEY', 'UpdateDriverVars'],
    ])('%s: detail key [...KEY, "detail", id], update variables carry `id`', (file, key, vars) => {
      const src = squash(code(file));
      expect(src).toContain(squash(`queryKey: [...${key}, 'detail', id],`));
      expect(src).toMatch(new RegExp(`exportinterface${vars}\\{id:string;`));
    });

    // The reopened card focuses its first focusable (`DialogContent`): the
    // header badge — nothing focusable sits before it in the header.
    it.each([
      ['../../components/vehicles/VehicleDetailModal.tsx', 'vehicle'],
      ['../../components/trailers/TrailerDetailModal.tsx', 'trailer'],
      ['../../components/drivers/DriverDetailModal.tsx', 'driver'],
    ])('%s: only a status badge precedes the header «Do uzupełnienia»', (file, entity) => {
      const src = code(file);
      const start = src.indexOf('const badges: ReactNode = (');
      const before = src.slice(start, src.indexOf(`<PendingDataBadge\n        entity="${entity}"`, start));
      expect(start).toBeGreaterThan(-1);
      expect(before.length).toBeGreaterThan(0);
      expect(before).not.toMatch(/<button|<Button|<Link|href=|onClick|tabIndex/);
    });
  });
});
