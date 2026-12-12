// docs/14 §19.17 (docs/39 stage 3) — the decisions behind <CarrierArchiveDialogs>,
// the «Robocze / Archiwum» switch and the archived carrier card.

import { describe, expect, it } from 'vitest';
import type { CarrierDto, CarrierHistory, CarrierOpenWork } from '@magguarantee/shared';

import {
  CARRIERS_ARCHIVE_HREF,
  CARRIER_ARCHIVE_FLOW_CLOSED,
  archivedCardTabFromParam,
  archivedCardTabs,
  carrierArchiveFlowReducer,
  carrierArchiveFlowStart,
  carrierArchiveLabel,
  carrierArchiveTarget,
  carrierCardHref,
  carrierCardMode,
  carrierHistoryView,
  carrierOpenWorkView,
  carriersViewFromParam,
  carriersViewHref,
  loginArchivedMessageKey,
  restoreFleetLine,
  type CarrierArchiveFlow,
  type CarrierArchiveTarget,
} from './carrierArchiveModel';

const LIVE: CarrierArchiveTarget = { id: 'c-1', login: 'kolak', name: 'Kołak', archived: false };
const ARCHIVED: CarrierArchiveTarget = { ...LIVE, id: 'c-2', archived: true };

const OPEN_WORK: CarrierOpenWork = {
  code: 'CARRIER_HAS_OPEN_WORK',
  delegations: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      status: 'gotowy',
      plateNumber: 'WGM1234',
      sideNumber: '117',
      departureAt: '2026-11-26T06:00:00.000Z',
    },
  ],
  claims: [{ id: '22222222-2222-4222-8222-222222222222', nrZgl: 'ZGL/2026/0042', status: 'NA_WERYFIKACJI' }],
};

describe('the flow — one dialog at a time', () => {
  it('a request opens its first step; none — closed', () => {
    expect(carrierArchiveFlowStart(null)).toEqual(CARRIER_ARCHIVE_FLOW_CLOSED);
    expect(carrierArchiveFlowStart({ action: 'archive', carrier: LIVE })).toEqual({
      step: 'archive',
      carrier: LIVE,
      reason: '',
    });
    expect(carrierArchiveFlowStart({ action: 'restore', carrier: ARCHIVED })).toEqual({
      step: 'restore',
      carrier: ARCHIVED,
    });
    expect(carrierArchiveFlowStart({ action: 'hardDelete', carrier: LIVE })).toEqual({
      step: 'hardDelete',
      carrier: LIVE,
    });
  });

  it('archive → 409 CARRIER_HAS_OPEN_WORK → the same dialog shows the lists', () => {
    const archive = carrierArchiveFlowStart({ action: 'archive', carrier: LIVE });
    const view = carrierOpenWorkView(OPEN_WORK, 'fallback');
    const next = carrierArchiveFlowReducer(archive, { type: 'openWork', openWork: view });
    expect(next).toEqual({ step: 'openWork', carrier: LIVE, openWork: view });
  });

  it('«Usuń trwale» → 409 history; a WORKING carrier → «Archiwizuj» with the reason carried over (D8)', () => {
    const del = carrierArchiveFlowStart({ action: 'hardDelete', carrier: LIVE });
    const history = carrierHistoryView(
      { code: 'CARRIER_HAS_REFERENCES', delegations: 3, claims: 1, episodes: 0 },
      'm',
    );
    const withHistory = carrierArchiveFlowReducer(del, {
      type: 'history',
      history,
      reason: 'Koniec współpracy',
    });
    expect(withHistory).toEqual({
      step: 'history',
      carrier: LIVE,
      history,
      reason: 'Koniec współpracy',
    });
    expect(carrierArchiveFlowReducer(withHistory, { type: 'archiveFromHistory' })).toEqual({
      step: 'archive',
      carrier: LIVE,
      reason: 'Koniec współpracy',
    });
  });

  it('an ARCHIVED carrier with history cannot be archived again — the step stays', () => {
    const del = carrierArchiveFlowStart({ action: 'hardDelete', carrier: ARCHIVED });
    const withHistory = carrierArchiveFlowReducer(del, {
      type: 'history',
      history: { kind: 'message', message: 'm' },
      reason: 'x',
    });
    expect(carrierArchiveFlowReducer(withHistory, { type: 'archiveFromHistory' })).toBe(withHistory);
  });

  it('events that do not fit the step change nothing; close / a null start close', () => {
    const restore: CarrierArchiveFlow = { step: 'restore', carrier: ARCHIVED };
    expect(
      carrierArchiveFlowReducer(restore, { type: 'openWork', openWork: { kind: 'message', message: '' } }),
    ).toBe(restore);
    expect(
      carrierArchiveFlowReducer(restore, {
        type: 'history',
        history: { kind: 'message', message: '' },
        reason: '',
      }),
    ).toBe(restore);
    expect(carrierArchiveFlowReducer(restore, { type: 'close' })).toEqual(CARRIER_ARCHIVE_FLOW_CLOSED);
    expect(carrierArchiveFlowReducer(restore, { type: 'start', request: null })).toEqual(
      CARRIER_ARCHIVE_FLOW_CLOSED,
    );
  });
});

describe('the 409 bodies', () => {
  it('open work: the lists from `extensions`, else the api message', () => {
    expect(carrierOpenWorkView(OPEN_WORK, 'fallback')).toEqual({
      kind: 'lists',
      delegations: OPEN_WORK.delegations,
      claims: OPEN_WORK.claims,
    });
    expect(carrierOpenWorkView(null, 'Nie można zarchiwizować…')).toEqual({
      kind: 'message',
      message: 'Nie można zarchiwizować…',
    });
    // Nothing to list — the message says why.
    expect(carrierOpenWorkView({ ...OPEN_WORK, delegations: [], claims: [] }, 'm')).toEqual({
      kind: 'message',
      message: 'm',
    });
  });

  it('history: only the non-zero counts, wyjazdy → wnioski → epizody', () => {
    const counts = (h: Omit<CarrierHistory, 'code'>) =>
      carrierHistoryView({ code: 'CARRIER_HAS_REFERENCES', ...h }, 'm');
    expect(counts({ delegations: 2, claims: 0, episodes: 5 })).toEqual({
      kind: 'counts',
      lines: [
        { key: 'delegations', count: 2 },
        { key: 'episodes', count: 5 },
      ],
    });
    expect(counts({ delegations: 0, claims: 1, episodes: 0 })).toEqual({
      kind: 'counts',
      lines: [{ key: 'claims', count: 1 }],
    });
    expect(counts({ delegations: 0, claims: 0, episodes: 0 })).toEqual({ kind: 'message', message: 'm' });
    expect(carrierHistoryView(null, 'Nie można trwale usunąć…')).toEqual({
      kind: 'message',
      message: 'Nie można trwale usunąć…',
    });
  });
});

describe('«Przywróć» — the fleet line', () => {
  const fleet = (v: number, t: number, d: number): Pick<CarrierDto, 'archivedFleet'> => ({
    archivedFleet: {
      vehicles: Array.from({ length: v }, (_, i) => ({
        id: `v${i}`,
        plateNumber: `P${i}`,
        sideNumber: null,
        type: 'STD',
        active: true,
      })),
      trailers: Array.from({ length: t }, (_, i) => ({
        id: `t${i}`,
        plateNumber: `T${i}`,
        trailerType: 'Standard',
        active: false,
      })),
      drivers: Array.from({ length: d }, (_, i) => ({
        id: `d${i}`,
        firstName: 'Jan',
        lastName: `K${i}`,
        active: true,
      })),
    },
  });

  it('counts from `archivedFleet`; a skeleton while the card loads', () => {
    expect(restoreFleetLine({ isLoading: true, carrier: undefined })).toEqual({ kind: 'loading' });
    expect(restoreFleetLine({ isLoading: false, carrier: fleet(2, 1, 3) })).toEqual({
      kind: 'count',
      vehicles: 2,
      trailers: 1,
      drivers: 3,
    });
  });

  it('no data (an error), no fleet (`null`) or 0/0/0 → the generic line', () => {
    expect(restoreFleetLine({ isLoading: false, carrier: undefined })).toEqual({ kind: 'generic' });
    expect(restoreFleetLine({ isLoading: false, carrier: { archivedFleet: null } })).toEqual({
      kind: 'generic',
    });
    expect(restoreFleetLine({ isLoading: false, carrier: fleet(0, 0, 0) })).toEqual({ kind: 'generic' });
  });
});

describe('«Robocze / Archiwum» (D1)', () => {
  it('`?view=archive` is the archive; anything else is «Robocze»', () => {
    expect(carriersViewFromParam('archive')).toBe('archive');
    expect(carriersViewFromParam(null)).toBe('working');
    expect(carriersViewFromParam('')).toBe('working');
    expect(carriersViewFromParam('ARCHIVE')).toBe('working');
    expect(carriersViewFromParam('working')).toBe('working');
  });

  it('switching keeps the other params and sets / drops `view`', () => {
    expect(carriersViewHref('/employee/carriers', '', 'archive')).toBe('/employee/carriers?view=archive');
    expect(carriersViewHref('/employee/carriers', 'view=archive', 'working')).toBe('/employee/carriers');
    expect(carriersViewHref('/employee/carriers', 'x=1&view=archive', 'working')).toBe(
      '/employee/carriers?x=1',
    );
    expect(carriersViewHref('/employee/carriers', 'x=1', 'archive')).toBe(
      '/employee/carriers?x=1&view=archive',
    );
  });

  it('«Wróć do archiwum» lands on the archive view', () => {
    expect(CARRIERS_ARCHIVE_HREF).toBe('/employee/carriers?view=archive');
    expect(carriersViewFromParam(new URL(CARRIERS_ARCHIVE_HREF, 'http://x').searchParams.get('view'))).toBe(
      'archive',
    );
  });

  it('an archived row opens the card page BY ID (D2); the working card has none', () => {
    expect(carrierCardHref('kolak', 'c-2')).toBe('/employee/opieka/carriers/kolak?id=c-2');
    expect(carrierCardHref('trans pol')).toBe('/employee/opieka/carriers/trans%20pol');
  });
});

describe('the card page', () => {
  it('without `?id=` — the working card, as before', () => {
    expect(carrierCardMode({ idParam: null, carrier: undefined, failed: false })).toBe('working');
  });

  it('with `?id=` — loading, then archived / working by `archivedAt`; a refused read — not found', () => {
    expect(carrierCardMode({ idParam: 'c-2', carrier: undefined, failed: false })).toBe('loading');
    expect(
      carrierCardMode({ idParam: 'c-2', carrier: { archivedAt: '2026-11-24T12:45:00.000Z' }, failed: false }),
    ).toBe('archived');
    expect(carrierCardMode({ idParam: 'c-1', carrier: { archivedAt: null }, failed: false })).toBe('working');
    expect(carrierCardMode({ idParam: 'c-1', carrier: { archivedAt: undefined }, failed: false })).toBe(
      'working',
    );
    expect(carrierCardMode({ idParam: 'c-9', carrier: undefined, failed: true })).toBe('notFound');
    // A cached copy does not hide a 404 («back» to a carrier deleted since).
    expect(
      carrierCardMode({ idParam: 'c-2', carrier: { archivedAt: '2026-11-24T12:45:00.000Z' }, failed: true }),
    ).toBe('notFound');
  });

  it('tabs: «Dane firmy» first, «Wnioski» only with `claims.read` (D10), no «Dokumenty» / «Porozumienia»', () => {
    expect(archivedCardTabs(true)).toEqual(['company', 'vehicles', 'drivers', 'trailers', 'delegations', 'claims']);
    expect(archivedCardTabs(false)).toEqual(['company', 'vehicles', 'drivers', 'trailers', 'delegations']);
  });

  it('`?tab=` takes only those tabs, anything else → «Dane firmy»', () => {
    expect(archivedCardTabFromParam('trailers', false)).toBe('trailers');
    expect(archivedCardTabFromParam('claims', true)).toBe('claims');
    expect(archivedCardTabFromParam('claims', false)).toBe('company');
    expect(archivedCardTabFromParam('documents', true)).toBe('company');
    expect(archivedCardTabFromParam('porozumienia', true)).toBe('company');
    expect(archivedCardTabFromParam(null, true)).toBe('company');
  });
});

describe('targets and texts', () => {
  it('a row becomes a target; `archived` follows `archivedAt`', () => {
    expect(carrierArchiveTarget({ id: 'c-1', login: 'kolak', name: 'Kołak', archivedAt: null })).toEqual(LIVE);
    expect(
      carrierArchiveTarget({ id: 'c-2', login: 'kolak', name: 'Kołak', archivedAt: '2026-11-24T12:45:00.000Z' })
        .archived,
    ).toBe(true);
    expect(carrierArchiveTarget({ id: 'c-3', login: 'x', name: null }).archived).toBe(false);
  });

  it('the carrier text is «login — name» (the login alone without a name)', () => {
    expect(carrierArchiveLabel(LIVE)).toBe('kolak — Kołak');
    expect(carrierArchiveLabel({ login: 'kolak', name: null })).toBe('kolak');
  });

  it('the archived-login hint follows the right to delete (§19.17.7)', () => {
    expect(loginArchivedMessageKey(true)).toBe('form.loginArchivedAdmin');
    expect(loginArchivedMessageKey(false)).toBe('form.loginArchivedOpiekun');
  });
});
