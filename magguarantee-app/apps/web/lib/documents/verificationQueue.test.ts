// docs/14 §19.4 C.2, C.4, C.5, C.8 — the pure queue model: URL filters, the
// carrier options, client-side filtering, the empty-state split, cell text,
// the nav pill and the cache updates after a decision.

import { describe, expect, it } from 'vitest';

import {
  CARRIERS,
  companyDoc,
  driverDoc,
  trailerDoc,
  uuid,
  vehicleDoc,
} from './verificationFixtures';
import {
  carrierCell,
  carrierFilterOptions,
  composeDocumentLabel,
  decrementPending,
  documentTypeLabelKey,
  entityLine,
  filterVerificationQueue,
  hasVerificationFilters,
  itemDocumentType,
  parseVerificationFilters,
  pendingPillCount,
  uploaderName,
  verificationEmptyKind,
  verificationFiltersHref,
  verificationItemKey,
  withoutQueueItem,
} from './verificationQueue';

const PATH = '/employee/document-verification';

/** Oldest first, three carriers, every kind. */
const QUEUE = [
  vehicleDoc(1, 'gps', 'WX 11113', CARRIERS.transpol),
  companyDoc(2, 'insurance', CARRIERS.kowal),
  companyDoc(3, 'other', CARRIERS.transpol),
  trailerDoc(4, 'WGM 2001P', CARRIERS.kowal),
  driverDoc(5, 'Anna Nowak', CARRIERS.anon),
  vehicleDoc(6, 'gps', 'WX 22224', CARRIERS.kowal),
  companyDoc(7, 'insurance', CARRIERS.transpol),
];

describe('verificationItemKey', () => {
  it('includes the kind — attachment ids are unique per table only', () => {
    const a = companyDoc(1, 'insurance', CARRIERS.transpol, { attachmentId: uuid(42) });
    const b = vehicleDoc(1, 'gps', 'X', CARRIERS.transpol, { attachmentId: uuid(42) });
    expect(verificationItemKey(a)).toBe(`carrier:${uuid(42)}`);
    expect(verificationItemKey(b)).toBe(`vehicle:${uuid(42)}`);
  });

  it('is unique across the fixture queue', () => {
    const keys = QUEUE.map(verificationItemKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('URL filters (§15.2)', () => {
  const params = (qs: string) => new URLSearchParams(qs);

  it('no parameters → no filters', () => {
    const f = parseVerificationFilters(params(''));
    expect(f).toEqual({ carrier: null, type: null });
    expect(hasVerificationFilters(f)).toBe(false);
  });

  it('reads ?carrier= (login) and ?kind= (<kind>.<category>)', () => {
    const f = parseVerificationFilters(params('carrier=TRANSPOL01&kind=vehicle.gps'));
    expect(f).toEqual({ carrier: 'TRANSPOL01', type: { kind: 'vehicle', category: 'gps' } });
    expect(hasVerificationFilters(f)).toBe(true);
  });

  it('a blank carrier and an unknown kind are ignored, not an error', () => {
    expect(parseVerificationFilters(params('carrier=%20%20&kind=vehicle.adr'))).toEqual({
      carrier: null,
      type: null,
    });
    expect(hasVerificationFilters(parseVerificationFilters(params('kind=bogus')))).toBe(false);
  });

  it('setting one filter keeps the other and unrelated parameters', () => {
    const href = verificationFiltersHref(PATH, params('kind=vehicle.gps&x=1'), {
      carrier: 'KOWAL',
    });
    expect(href).toBe(`${PATH}?kind=vehicle.gps&x=1&carrier=KOWAL`);
  });

  it('clearing both is one URL — the bare path, no dangling ?', () => {
    expect(
      verificationFiltersHref(PATH, params('carrier=KOWAL&kind=driver.adr'), {
        carrier: null,
        type: null,
      }),
    ).toBe(PATH);
  });

  it('round-trips: what the select writes is what the page reads back', () => {
    const type = { kind: 'carrier', category: 'cabotage_de_insurance' } as const;
    const href = verificationFiltersHref(PATH, params(''), { carrier: 'TRANSPOL01', type });
    expect(href).toBe(`${PATH}?carrier=TRANSPOL01&kind=carrier.cabotage_de_insurance`);
    const qs = href.split('?')[1] ?? '';
    expect(parseVerificationFilters(params(qs))).toEqual({ carrier: 'TRANSPOL01', type });
  });

  it('a login that needs escaping survives the round trip', () => {
    const href = verificationFiltersHref(PATH, params(''), { carrier: 'A&B 1' });
    const qs = href.split('?')[1] ?? '';
    expect(parseVerificationFilters(params(qs)).carrier).toBe('A&B 1');
  });

  it('`undefined` in the patch keeps the current value', () => {
    expect(verificationFiltersHref(PATH, params('carrier=KOWAL'), { type: undefined })).toBe(
      `${PATH}?carrier=KOWAL`,
    );
  });
});

describe('carrierFilterOptions (C.4)', () => {
  it('carriers with pending files, with their counts, sorted by name', () => {
    expect(carrierFilterOptions(QUEUE, null)).toEqual([
      // `name ?? login` — the nameless carrier is labelled by its login.
      { login: 'ANON7', label: 'ANON7', count: 1 },
      { login: 'KOWAL', label: 'Kowalski Trans', count: 3 },
      { login: 'TRANSPOL01', label: 'Trans-Pol', count: 3 },
    ]);
  });

  it('an empty queue has no options', () => {
    expect(carrierFilterOptions([], null)).toEqual([]);
  });

  it('a URL carrier absent from the queue keeps an option (count 0) so the select shows it', () => {
    const options = carrierFilterOptions(QUEUE, 'GONE01');
    expect(options).toContainEqual({ login: 'GONE01', label: 'GONE01', count: 0 });
    expect(options).toHaveLength(4);
  });

  it('a URL carrier present in the queue is not duplicated', () => {
    expect(carrierFilterOptions(QUEUE, 'KOWAL').filter((o) => o.login === 'KOWAL')).toHaveLength(1);
  });

  it('sorts with Polish collation, case-insensitively', () => {
    const items = [
      companyDoc(1, 'other', { id: uuid(11), name: 'Żuraw', login: 'Z1' }),
      companyDoc(2, 'other', { id: uuid(12), name: 'zebra', login: 'Z2' }),
      companyDoc(3, 'other', { id: uuid(13), name: 'Łoś', login: 'L1' }),
      companyDoc(4, 'other', { id: uuid(14), name: 'Lis', login: 'L2' }),
    ];
    expect(carrierFilterOptions(items, null).map((o) => o.label)).toEqual([
      'Lis',
      'Łoś',
      'zebra',
      'Żuraw',
    ]);
  });
});

describe('filterVerificationQueue', () => {
  const keysOf = (items: typeof QUEUE) => items.map((i) => i.fileName);

  it('no filters → the whole queue, in its order', () => {
    expect(filterVerificationQueue(QUEUE, { carrier: null, type: null })).toEqual(QUEUE);
  });

  it('by carrier', () => {
    expect(keysOf(filterVerificationQueue(QUEUE, { carrier: 'KOWAL', type: null }))).toEqual([
      'plik-2.pdf',
      'plik-4.pdf',
      'plik-6.pdf',
    ]);
  });

  it('by type — kind AND category', () => {
    expect(
      keysOf(
        filterVerificationQueue(QUEUE, {
          carrier: null,
          type: { kind: 'carrier', category: 'insurance' },
        }),
      ),
    ).toEqual(['plik-2.pdf', 'plik-7.pdf']);
    expect(
      keysOf(
        filterVerificationQueue(QUEUE, {
          carrier: null,
          type: { kind: 'vehicle', category: 'agreement' },
        }),
      ),
    ).toEqual([]);
  });

  it('both filters at once, order kept (oldest first)', () => {
    expect(
      keysOf(
        filterVerificationQueue(QUEUE, {
          carrier: 'TRANSPOL01',
          type: { kind: 'vehicle', category: 'gps' },
        }),
      ),
    ).toEqual(['plik-1.pdf']);
  });

  it('an unknown carrier yields nothing (the filtered-empty state)', () => {
    expect(filterVerificationQueue(QUEUE, { carrier: 'GONE01', type: null })).toEqual([]);
  });
});

describe('verificationEmptyKind (C.8)', () => {
  it.each([
    [0, 0, false, 'queue'],
    // Nothing waits at all — the neutral «Brak dokumentów do weryfikacji», even with a filter set.
    [0, 0, true, 'queue'],
    [5, 0, true, 'filtered'],
    [5, 2, true, null],
    [5, 5, false, null],
  ] as const)('queue %i, visible %i, filters %s → %s', (queue, visible, filtersSet, kind) => {
    expect(verificationEmptyKind(queue, visible, filtersSet)).toBe(kind);
  });
});

describe('cell text (C.5)', () => {
  it('carrier: name + mono login; a nameless carrier shows the login once', () => {
    expect(carrierCell(CARRIERS.transpol)).toEqual({ primary: 'Trans-Pol', login: 'TRANSPOL01' });
    expect(carrierCell(CARRIERS.anon)).toEqual({ primary: 'ANON7', login: null });
  });

  it('uploader: name, else login; no uploader → no line', () => {
    expect(uploaderName({ id: uuid(1), login: 'jan', name: 'Jan Nowak' })).toBe('Jan Nowak');
    expect(uploaderName({ id: uuid(1), login: 'jan', name: null })).toBe('jan');
    expect(uploaderName(null)).toBeNull();
  });

  it('entity line per kind — a tractor as «plate · side», the rest by plate / name', () => {
    expect(entityLine(QUEUE[1]!)).toEqual({ key: 'documentVerification.entity.company', values: {} });
    // No side number → the plate alone, no placeholder.
    expect(entityLine(QUEUE[0]!)).toEqual({
      key: 'documentVerification.entity.vehicle',
      values: { vehicle: 'WX 11113' },
    });
    // With a side number → the plate first, the side number beside it.
    const withSide = vehicleDoc(8, 'gps', 'WX 11113');
    if (withSide.entity.kind !== 'vehicle') throw new Error('fixture');
    withSide.entity.sideNumber = '117';
    expect(entityLine(withSide)).toEqual({
      key: 'documentVerification.entity.vehicle',
      values: { vehicle: 'WX 11113 · 117' },
    });
    expect(entityLine(QUEUE[3]!)).toEqual({
      key: 'documentVerification.entity.trailer',
      values: { plate: 'WGM 2001P' },
    });
    expect(entityLine(QUEUE[4]!)).toEqual({
      key: 'documentVerification.entity.driver',
      values: { name: 'Anna Nowak' },
    });
  });

  it('type label keys come from the one dictionary', () => {
    expect(QUEUE.map(documentTypeLabelKey)).toEqual([
      'opieka.documents.type.gps',
      'opieka.documents.category.insurance',
      'opieka.documents.category.other',
      'opieka.documents.type.cert_xl',
      'opieka.documents.type.driverAdr',
      'opieka.documents.type.gps',
      'opieka.documents.category.insurance',
    ]);
    expect(itemDocumentType(QUEUE[4]!)).toEqual({ kind: 'driver', category: 'adr' });
  });

  it('{document}: fleet → «type (entity)», company → the bare type', () => {
    expect(composeDocumentLabel(QUEUE[0]!, 'Umowa GPS', 'Ciągnik WX 11113')).toBe(
      'Umowa GPS (Ciągnik WX 11113)',
    );
    expect(composeDocumentLabel(QUEUE[1]!, 'Ubezpieczenie/OCP', 'Dokument firmowy')).toBe(
      'Ubezpieczenie/OCP',
    );
  });
});

describe('pendingPillCount (C.2)', () => {
  it('hidden while loading / disabled (no data) and at 0', () => {
    expect(pendingPillCount(undefined)).toBeNull();
    expect(pendingPillCount({ pending: 0 })).toBeNull();
  });

  it('shows the number otherwise', () => {
    expect(pendingPillCount({ pending: 1 })).toBe(1);
    expect(pendingPillCount({ pending: 12 })).toBe(12);
  });
});

describe('cache updates after a decision', () => {
  const list = { items: QUEUE, total: QUEUE.length };

  it('the decided file leaves the queue, total drops by one', () => {
    const key = verificationItemKey(QUEUE[2]!);
    const { list: next, removed } = withoutQueueItem(list, key);
    expect(removed).toBe(true);
    expect(next?.total).toBe(QUEUE.length - 1);
    expect(next?.items.map(verificationItemKey)).not.toContain(key);
    // The order of the rest is untouched.
    expect(next?.items).toEqual(QUEUE.filter((_, i) => i !== 2));
  });

  it('a file no longer in the queue changes nothing (no double decrement)', () => {
    const { list: next, removed } = withoutQueueItem(list, 'carrier:missing');
    expect(removed).toBe(false);
    expect(next).toBe(list);
  });

  it('no cached queue → nothing to update', () => {
    expect(withoutQueueItem(undefined, 'x')).toEqual({ list: undefined, removed: false });
  });

  it('the pill count never goes below zero', () => {
    expect(decrementPending({ pending: 3 })).toEqual({ pending: 2 });
    expect(decrementPending({ pending: 0 })).toEqual({ pending: 0 });
    expect(decrementPending(undefined)).toBeUndefined();
  });
});
