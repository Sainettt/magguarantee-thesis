// docs/34 stage 3 (docs/14 §23.3 / §23.4): the «nie jeździ (domyślnie)» look of
// a past Sunday without a row — and that it is counted NOWHERE on any surface —
// the km sums, and the record-source line per role, rendered through the REAL
// message bundles (proves the ICU strings parse and the parameters match).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type {
  VehicleDailyKmDto,
  VehicleKmBoardItemDto,
  VehicleKmCellDto,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format/numbers';

import { arrangeKmRows, isDrivingRow, isFilledRow, lowKmTotals } from './boardRows';
import {
  countMissingKmDays,
  historyRowToCell,
  isIdleDefaultCell,
  isKmOneDecimalError,
  joinTitle,
  kmCellTitle,
  kmSourceLine,
  sumDroveKm,
  sumKm,
} from './dailyKm';

// W45/2026 — Mon 02.11 … Sun 08.11; «today» (Warsaw) is Mon 09.11.
const WEEK = [
  '2026-11-02',
  '2026-11-03',
  '2026-11-04',
  '2026-11-05',
  '2026-11-06',
  '2026-11-07',
  '2026-11-08',
];
const SUNDAY = '2026-11-08';
const TODAY = '2026-11-09';

function load(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(
    new URL(`../../messages/${locale}.json`, import.meta.url),
  );
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

function translator(locale: 'pl' | 'en') {
  const t = createTranslator({
    locale,
    messages: load(locale),
    namespace: 'weryfikator.km',
    onError: (error) => {
      throw error;
    },
  });
  return (key: string, values?: Record<string, string>) =>
    t(key as Parameters<typeof t>[0], values);
}

const empty = (date: string): VehicleKmCellDto => ({
  date,
  state: null,
  km: null,
  notes: null,
});

/** Mon–Fri driven (`km` each), Saturday idle, Sunday WITHOUT a row. */
function weekRow(km: readonly number[], overrides: Partial<VehicleKmBoardItemDto> = {}): VehicleKmBoardItemDto {
  const cells: VehicleKmCellDto[] = WEEK.map((date, i) =>
    i < 5
      ? { date, state: 'drove', km: km[i] ?? 0, notes: null, guaranteeDay: true, lowKm: false }
      : i === 5
        ? { date, state: 'idle', km: null, notes: null }
        : empty(date),
  );
  return {
    id: 'v-1',
    plateNumber: 'WGM1234',
    sideNumber: '117',
    carrier: { id: 'c-1', name: 'Alfa' },
    opiekun: null,
    planner: null,
    plannerId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    cells,
    kmSum: sumDroveKm(cells),
    motionStatus: 'nie_jezdzi',
    hasActiveDelegation: false,
    canExplain: false,
    ...overrides,
  };
}

// ── The look ────────────────────────────────────────────────────────────────

describe('isIdleDefaultCell — a PAST Sunday without a row', () => {
  it('yes for last Sunday without a row', () => {
    expect(isIdleDefaultCell(empty(SUNDAY), TODAY)).toBe(true);
  });

  it('no once the Sunday has a row (drove, drove 0 or idle win)', () => {
    const drove: VehicleKmCellDto = { ...empty(SUNDAY), state: 'drove', km: 412.3 };
    const droveZero: VehicleKmCellDto = { ...empty(SUNDAY), state: 'drove', km: 0 };
    const idle: VehicleKmCellDto = { ...empty(SUNDAY), state: 'idle' };
    expect(isIdleDefaultCell(drove, TODAY)).toBe(false);
    expect(isIdleDefaultCell(droveZero, TODAY)).toBe(false);
    expect(isIdleDefaultCell(idle, TODAY)).toBe(false);
  });

  it('no for today\'s and future Sundays (locked as before)', () => {
    expect(isIdleDefaultCell(empty('2026-11-15'), '2026-11-15')).toBe(false);
    expect(isIdleDefaultCell(empty('2026-11-22'), TODAY)).toBe(false);
  });

  it('no for an empty Saturday or weekday', () => {
    expect(isIdleDefaultCell(empty('2026-11-07'), TODAY)).toBe(false);
    expect(isIdleDefaultCell(empty('2026-11-05'), TODAY)).toBe(false);
  });
});

// ── Counted nowhere (§23.3), surface by surface ─────────────────────────────

describe('a default Sunday is counted nowhere', () => {
  it('weekly board: not in Σ, not «uzupełniony», not «jeżdżący», not low', () => {
    const onlySunday: VehicleKmBoardItemDto = {
      ...weekRow([]),
      cells: WEEK.map(empty),
      kmSum: 0,
    };
    expect(isIdleDefaultCell(onlySunday.cells[6]!, TODAY)).toBe(true);
    expect(sumDroveKm(onlySunday.cells)).toBe(0);
    expect(isFilledRow(onlySunday)).toBe(false);
    expect(isDrivingRow(onlySunday)).toBe(false);
    expect(lowKmTotals([onlySunday])).toEqual({ low: 0, unexplained: 0 });
  });

  it('weekly board: a row\'s Σ is the same with or without the default Sunday', () => {
    const row = weekRow([632.7, 540, 0.1, 0.2, 410]);
    const withoutSunday = row.cells.slice(0, 6);
    expect(sumDroveKm(row.cells)).toBe(sumDroveKm(withoutSunday));
    expect(sumDroveKm(row.cells)).toBe(1583);
  });

  it('grouped board: the block Σ ignores it too', () => {
    const a = weekRow([100.1, 200.2], { id: 'a', carrier: { id: 'c-a', name: 'Alfa' } });
    const b = weekRow([0.1, 0.2], { id: 'b', carrier: { id: 'c-b', name: 'Beta' } });
    const layout = arrangeKmRows([a, b], 'carrier', 'default');
    expect(layout.grouped).toBe(true);
    if (!layout.grouped) return;
    expect(layout.groups.map((g) => g.kmSum)).toEqual([300.3, 0.3]);
  });

  it('month modal / wyjazd calendar: Σ over the real rows only', () => {
    const rows = [
      { state: 'drove' as const, km: 632.7 },
      { state: 'idle' as const, km: null },
      { state: 'drove' as const, km: 0 },
    ];
    // The Sunday has no row at all — nothing to add, nothing to filter.
    expect(sumDroveKm(rows)).toBe(632.7);
  });

  it('«zjechał» dialog: a past empty Sunday is not a day without km', () => {
    // Thu 05.11 … Mon 09.11 (today): Thu recorded; Fri, Sat empty; Sun default.
    const days = ['2026-11-05', '2026-11-06', '2026-11-07', SUNDAY, TODAY];
    expect(countMissingKmDays(days, new Set(['2026-11-05']), TODAY)).toBe(2);
    // …and every recorded day closes the gap; today never counts.
    expect(
      countMissingKmDays(days, new Set(['2026-11-05', '2026-11-06', '2026-11-07']), TODAY),
    ).toBe(0);
  });

  it('«zjechał» dialog: a recorded Sunday is simply recorded', () => {
    expect(countMissingKmDays([SUNDAY], new Set([SUNDAY]), TODAY)).toBe(0);
  });
});

// ── Sums ────────────────────────────────────────────────────────────────────

describe('sumDroveKm / sumKm — to 0,1', () => {
  it('strips float drift', () => {
    expect(sumDroveKm([
      { state: 'drove', km: 0.1 },
      { state: 'drove', km: 0.2 },
    ])).toBe(0.3);
    expect(sumKm([300.1, 200.2])).toBe(500.3);
  });

  it('is exact on whole numbers (the integer era is unchanged)', () => {
    expect(sumDroveKm([
      { state: 'drove', km: 640 },
      { state: 'drove', km: 120 },
      { state: 'idle', km: null },
      { state: null, km: null },
    ])).toBe(760);
    expect(sumKm([])).toBe(0);
  });

  it('`drove` with a null km adds 0', () => {
    expect(sumDroveKm([{ state: 'drove', km: null }])).toBe(0);
  });
});

// ── Record source (§23.4) ───────────────────────────────────────────────────

const UPDATED_AT = '2026-11-07T07:14:00.000Z';
const recorded = (over: Partial<VehicleKmCellDto>): VehicleKmCellDto => ({
  date: '2026-11-06',
  state: 'drove',
  km: 632.7,
  notes: null,
  source: 'manual',
  notedBy: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Anna Nowak' },
  updatedAt: UPDATED_AT,
  ...over,
});

describe('kmSourceLine — PL / EN through the real bundles', () => {
  const when = formatDateTime(UPDATED_AT);

  it('GPS (import) with who imported', () => {
    const cell = recorded({ source: 'gps_import' });
    expect(kmSourceLine(cell, translator('pl'), formatDateTime)).toBe(
      `Źródło: GPS (import) · Anna Nowak · ${when}`,
    );
    expect(kmSourceLine(cell, translator('en'), formatDateTime)).toBe(
      `Source: GPS (import) · Anna Nowak · ${when}`,
    );
  });

  it('manual entry with its author', () => {
    expect(kmSourceLine(recorded({}), translator('pl'), formatDateTime)).toBe(
      `Źródło: wpisane ręcznie · Anna Nowak · ${when}`,
    );
    expect(kmSourceLine(recorded({}), translator('en'), formatDateTime)).toBe(
      `Source: entered manually · Anna Nowak · ${when}`,
    );
  });

  it('GPS feed (no user) / deleted author / blank name → no «who»', () => {
    const t = translator('pl');
    expect(kmSourceLine(recorded({ source: 'gps', notedBy: null }), t, formatDateTime)).toBe(
      `Źródło: GPS · ${when}`,
    );
    expect(kmSourceLine(recorded({ notedBy: null }), t, formatDateTime)).toBe(
      `Źródło: wpisane ręcznie · ${when}`,
    );
    expect(
      kmSourceLine(recorded({ notedBy: { id: 'x', name: '  ' } }), t, formatDateTime),
    ).toBe(`Źródło: wpisane ręcznie · ${when}`);
  });

  it('an idle row has a source too', () => {
    expect(
      kmSourceLine(recorded({ state: 'idle', km: null }), translator('pl'), formatDateTime),
    ).toBe(`Źródło: wpisane ręcznie · Anna Nowak · ${when}`);
  });

  it('nothing for a cell without a row (empty, default Sunday) or without a source', () => {
    const t = translator('pl');
    expect(kmSourceLine(empty(SUNDAY), t, formatDateTime)).toBeNull();
    expect(kmSourceLine(recorded({ source: null }), t, formatDateTime)).toBeNull();
    expect(kmSourceLine(recorded({ source: undefined }), t, formatDateTime)).toBeNull();
  });
});

describe('kmCellTitle — per board / role', () => {
  const t = translator('pl');
  const internal = { idleDefault: false, editable: false, showSource: true };
  const carrier = { idleDefault: false, editable: false, showSource: false };

  it('internal boards (weryfikator, admin, opiekun, planista, dyspozytor, eksport): source line', () => {
    const title = kmCellTitle(recorded({ source: 'gps_import' }), internal, t, formatDateTime);
    expect(title).toContain('Źródło: GPS (import) · Anna Nowak');
  });

  it('carrier board / wyjazd calendar: no source, no staff name', () => {
    // The api already sends a carrier `notedBy: null`; the board does not even ask.
    const title = kmCellTitle(recorded({ source: 'gps_import' }), carrier, t, formatDateTime);
    expect(title).toBeUndefined();
  });

  it('default Sunday: «domyślnie» everywhere, the click hint only where editable', () => {
    const view = kmCellTitle(empty(SUNDAY), { ...carrier, idleDefault: true }, t, formatDateTime);
    expect(view).toBe('Niedziela bez wpisu — domyślnie „nie jeździ” (0 km).');
    const edit = kmCellTitle(
      empty(SUNDAY),
      { idleDefault: true, editable: true, showSource: true },
      t,
      formatDateTime,
    );
    expect(edit).toBe(
      'Niedziela bez wpisu — domyślnie „nie jeździ” (0 km).\nKliknij, aby wpisać przebieg, jeśli ciągnik jechał.',
    );
  });

  it('a plain empty weekday has no title', () => {
    expect(kmCellTitle(empty('2026-11-05'), internal, t, formatDateTime)).toBeUndefined();
  });
});

describe('cell labels through the bundles', () => {
  it('the default-Sunday state names and the editor texts parse in PL and EN', () => {
    for (const locale of ['pl', 'en'] as const) {
      const t = translator(locale);
      for (const key of [
        'cell.idleDefault',
        'cell.idleDefaultState',
        'cell.idleDefaultTitle',
        'cell.idleDefaultEditHint',
        'modal.kmPlaceholder',
        'modal.sundayDefaultNote',
        'modal.gpsImportEditNote',
        'input.format',
        'input.decimals',
      ]) {
        expect(t(key).length).toBeGreaterThan(0);
      }
    }
    expect(translator('pl')('aria.cell', {
      vehicle: 'WGM1234 · 117',
      weekday: 'Nd',
      date: '08.11',
      state: translator('pl')('cell.idleDefaultState'),
    })).toBe('WGM1234 · 117, Nd 08.11: nie jeździ (domyślnie)');
    expect(translator('pl')('input.max', { max: '999 999,9' })).toBe(
      'Maksymalnie 999 999,9 km',
    );
    expect(translator('en')('tiles.sumKmExact', { km: '412 345,6' })).toBe(
      'Σ km this week: 412 345,6 km',
    );
  });
});

// ── Small helpers ───────────────────────────────────────────────────────────

describe('joinTitle', () => {
  it('drops empty parts, undefined when nothing is left', () => {
    expect(joinTitle(['a', null, '', undefined, false, 'b'])).toBe('a\nb');
    expect(joinTitle([null, ''])).toBeUndefined();
  });
});

describe('historyRowToCell', () => {
  it('keeps the source, the author and the time (month modal titles)', () => {
    const row: VehicleDailyKmDto = {
      id: '00000000-0000-4000-8000-000000000001',
      vehicleId: '00000000-0000-4000-8000-000000000002',
      date: '2026-11-06',
      state: 'drove',
      km: 632.7,
      source: 'gps_import',
      notedBy: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Anna Nowak' },
      notes: null,
      updatedAt: UPDATED_AT,
      guaranteeDay: true,
      lowKm: false,
      explanation: null,
    };
    expect(historyRowToCell(row)).toEqual({
      date: '2026-11-06',
      state: 'drove',
      km: 632.7,
      notes: null,
      guaranteeDay: true,
      lowKm: false,
      explanation: null,
      source: 'gps_import',
      notedBy: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Anna Nowak' },
      updatedAt: UPDATED_AT,
    });
  });
});

describe('isKmOneDecimalError', () => {
  it('reads the 400 field error `errors.km = km_one_decimal`', () => {
    const err = new ApiResponseError(400, 'Validation failed', {
      errors: { km: 'km_one_decimal' },
    });
    expect(isKmOneDecimalError(err)).toBe(true);
  });

  it('anything else is not it', () => {
    expect(isKmOneDecimalError(new ApiResponseError(400, 'x', { errors: { km: 'too_big' } }))).toBe(false);
    expect(isKmOneDecimalError(new ApiResponseError(500, 'x'))).toBe(false);
    expect(isKmOneDecimalError(new Error('km_one_decimal'))).toBe(false);
  });
});
