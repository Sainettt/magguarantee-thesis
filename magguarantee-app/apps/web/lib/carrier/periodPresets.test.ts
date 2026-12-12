import { describe, expect, it } from 'vitest';

import {
  PERIOD_PRESETS,
  parseIsoDay,
  periodPresetRange,
  periodSelectionOf,
  warsawDayEndIso,
  warsawDayStartIso,
} from './periodPresets';

describe('periodPresetRange — the «Okres» presets (§27.15.2)', () => {
  const today = '2026-12-10';

  it('«Ten miesiąc» — the whole current month', () => {
    expect(periodPresetRange('thisMonth', today)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('«Poprzedni miesiąc» — the whole previous month', () => {
    expect(periodPresetRange('lastMonth', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('«Ostatnie 3 miesiące» — this month and the two before, whole', () => {
    expect(periodPresetRange('last3', today)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  });

  it('«Ten rok» — 1 January to 31 December', () => {
    expect(periodPresetRange('thisYear', today)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });

  it('crosses the year boundary in January, February has its own length', () => {
    expect(periodPresetRange('lastMonth', '2027-01-15')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(periodPresetRange('last3', '2027-01-15')).toEqual({ from: '2026-11-01', to: '2027-01-31' });
    expect(periodPresetRange('thisMonth', '2028-02-03')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodPresetRange('lastMonth', '2027-03-31')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });
});

describe('periodSelectionOf — the label read back from from / to', () => {
  const today = '2026-12-10';

  it('nothing set → «Cały okres»', () => {
    expect(periodSelectionOf({ from: '', to: '' }, today)).toBe('');
  });

  it('a preset’s exact days → that preset', () => {
    for (const preset of PERIOD_PRESETS) {
      expect(periodSelectionOf(periodPresetRange(preset, today), today)).toBe(preset);
    }
  });

  it('other days or one side only → «Własny zakres»', () => {
    expect(periodSelectionOf({ from: '2026-12-01', to: '2026-12-15' }, today)).toBe('custom');
    expect(periodSelectionOf({ from: '2026-12-01', to: '' }, today)).toBe('custom');
    expect(periodSelectionOf({ from: '', to: '2026-12-31' }, today)).toBe('custom');
  });

  it('a link kept from last month reads as a custom range today', () => {
    expect(periodSelectionOf({ from: '2026-11-01', to: '2026-11-30' }, '2027-01-05')).toBe('custom');
  });
});

describe('parseIsoDay — `?from=` / `?to=`', () => {
  it('keeps a real calendar day, drops anything else', () => {
    expect(parseIsoDay('2026-12-01')).toBe('2026-12-01');
    expect(parseIsoDay('2028-02-29')).toBe('2028-02-29');
    expect(parseIsoDay('2027-02-29')).toBe('');
    expect(parseIsoDay('2026-13-01')).toBe('');
    expect(parseIsoDay('01.12.2026')).toBe('');
    expect(parseIsoDay('2026-12-01T00:00:00Z')).toBe('');
    expect(parseIsoDay('')).toBe('');
    expect(parseIsoDay(null)).toBe('');
  });
});

describe('Warsaw day bounds of the trip list (IsoDateTime from / to)', () => {
  it('winter (CET, +01:00)', () => {
    expect(warsawDayStartIso('2026-12-01')).toBe('2026-11-30T23:00:00.000Z');
    expect(warsawDayEndIso('2026-12-31')).toBe('2026-12-31T22:59:59.999Z');
  });

  it('summer (CEST, +02:00)', () => {
    expect(warsawDayStartIso('2026-07-01')).toBe('2026-06-30T22:00:00.000Z');
    expect(warsawDayEndIso('2026-07-31')).toBe('2026-07-31T21:59:59.999Z');
  });

  it('the DST switch days keep their own midnights', () => {
    // 29.03.2026 — clocks go forward at 02:00; the day starts in CET, ends in CEST.
    expect(warsawDayStartIso('2026-03-29')).toBe('2026-03-28T23:00:00.000Z');
    expect(warsawDayEndIso('2026-03-29')).toBe('2026-03-29T21:59:59.999Z');
    // 25.10.2026 — clocks go back at 03:00; the day starts in CEST, ends in CET.
    expect(warsawDayStartIso('2026-10-25')).toBe('2026-10-24T22:00:00.000Z');
    expect(warsawDayEndIso('2026-10-25')).toBe('2026-10-25T22:59:59.999Z');
  });

  it('the year end rolls into the next day correctly', () => {
    expect(warsawDayEndIso('2026-12-31')).toBe('2026-12-31T22:59:59.999Z');
    expect(warsawDayStartIso('2027-01-01')).toBe('2026-12-31T23:00:00.000Z');
  });

  it('an empty or invalid day sends nothing', () => {
    expect(warsawDayStartIso('')).toBeUndefined();
    expect(warsawDayEndIso('')).toBeUndefined();
    expect(warsawDayStartIso('2026-02-30')).toBeUndefined();
  });
});
