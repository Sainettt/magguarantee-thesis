// Dzień gwarancyjny / dzień poniżej progu (docs/31 §2, §5.2, 2026-11-04).
//
// Calendar facts (2026: 1 January is a Thursday ⇒ 53 ISO weeks; same facts as
// tests/km-calc.test.ts):
//   2026-W45 = 02.11 (Mon) – 08.11 (Sun)     2026-W46 = 09.11 – 15.11
//   2026-W15 = 06.04 – 12.04 (06.04 = Easter Monday, a ban)
//   2026-W33 = 10.08 – 16.08 (Sat 15.08 = Wniebowziecie, a ban)
//   2026-W53 = 28.12.2026 – 03.01.2027 (Fri 01.01.2027 = Nowy Rok, a ban)
//   11.11.2026 = Wednesday, EU ban (Dzien Niepodleglosci FR/BE)

import { describe, expect, it } from 'vitest';

import {
  FALLBACK_WEEK_LIMIT,
  calcKmGwarant,
  guaranteeDaysOf,
  isGuaranteeDay,
  isLowKmDay,
  isoWeekKeyOfDate,
  type WeekLimit,
} from '../src/domain';

const STD: WeekLimit = { kmPerDay: 540, ratePerKm: 0.5 };
const WITH_SATURDAY: WeekLimit = { kmPerDay: 540, ratePerKm: 0.5, kmPerSaturday: 300 };
const WEEKDAYS_OFF: WeekLimit = { kmPerDay: 0, ratePerKm: 0.5 };
const SATURDAY_ONLY: WeekLimit = { kmPerDay: 0, ratePerKm: 0.5, kmPerSaturday: 300 };

describe('isGuaranteeDay', () => {
  it('an ordinary weekday of a configured week is a guarantee day', () => {
    expect(isGuaranteeDay('2026-11-02', STD)).toBe(true); // Mon
    expect(isGuaranteeDay('2026-11-06', STD)).toBe(true); // Fri
  });

  it('a weekday on an EU-ban day is not (11.11, Easter Monday)', () => {
    expect(isGuaranteeDay('2026-11-11', STD)).toBe(false);
    expect(isGuaranteeDay('2026-04-06', STD)).toBe(false);
    // …and the neighbours of those bans are.
    expect(isGuaranteeDay('2026-11-10', STD)).toBe(true);
    expect(isGuaranteeDay('2026-04-07', STD)).toBe(true);
  });

  it('Saturday only when the week credits it (kmPerSaturday > 0)', () => {
    expect(isGuaranteeDay('2026-11-07', WITH_SATURDAY)).toBe(true);
    expect(isGuaranteeDay('2026-11-07', STD)).toBe(false); // omitted ⇒ 0
    expect(isGuaranteeDay('2026-11-07', { ...STD, kmPerSaturday: 0 })).toBe(false);
    expect(isGuaranteeDay('2026-11-07', { ...STD, kmPerSaturday: -5 })).toBe(false);
  });

  it('a credited Saturday on an EU-ban day is not (15.08.2026)', () => {
    expect(isGuaranteeDay('2026-08-15', WITH_SATURDAY)).toBe(false);
  });

  it('Sunday never — not even in a week with a Saturday guarantee', () => {
    expect(isGuaranteeDay('2026-11-08', STD)).toBe(false);
    expect(isGuaranteeDay('2026-11-08', WITH_SATURDAY)).toBe(false);
  });

  it('a week with kmPerDay = 0: its weekdays are not guarantee days', () => {
    for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']) {
      expect(isGuaranteeDay(d, WEEKDAYS_OFF)).toBe(false);
    }
  });

  it('a Saturday-only week (kmPerDay = 0, kmPerSaturday > 0): only the Saturday', () => {
    expect(isGuaranteeDay('2026-11-04', SATURDAY_ONLY)).toBe(false);
    expect(isGuaranteeDay('2026-11-07', SATURDAY_ONLY)).toBe(true);
  });

  it('an unconfigured week (fallback 540 / Saturday 0): weekdays yes, Saturday no', () => {
    expect(isGuaranteeDay('2026-11-02', undefined)).toBe(true);
    expect(isGuaranteeDay('2026-11-02', null)).toBe(true);
    expect(isGuaranteeDay('2026-11-07', undefined)).toBe(false);
    expect(isGuaranteeDay('2026-11-11', undefined)).toBe(false); // ban still applies
    expect(isGuaranteeDay('2026-11-02', FALLBACK_WEEK_LIMIT)).toBe(true);
  });

  it('a non-finite kmPerDay falls back to 540 like the engine; 0 stays off', () => {
    expect(isGuaranteeDay('2026-11-02', { kmPerDay: Number.NaN, ratePerKm: 0.5 })).toBe(true);
    expect(isGuaranteeDay('2026-11-02', { kmPerDay: 0, ratePerKm: Number.NaN })).toBe(false);
  });

  it('an invalid date is never a guarantee day', () => {
    expect(isGuaranteeDay('2026-02-30', STD)).toBe(false);
    expect(isGuaranteeDay('not-a-date', STD)).toBe(false);
  });
});

describe('guaranteeDaysOf (dates against a YYYY-Www limits map)', () => {
  it('reads each date against ITS week; missing weeks use the fallback', () => {
    const map = guaranteeDaysOf(
      ['2026-11-04', '2026-11-07', '2026-11-12', '2026-11-14', '2026-11-11'],
      { '2026-W45': WEEKDAYS_OFF, '2026-W46': WITH_SATURDAY },
    );
    expect(Object.fromEntries(map)).toEqual({
      '2026-11-04': false, // W45 weekdays off
      '2026-11-07': false, // W45 no Saturday
      '2026-11-12': true, // W46 Thu
      '2026-11-14': true, // W46 credited Saturday
      '2026-11-11': false, // W46 Wed — EU ban
    });
  });

  it('a date in W53 of 2026 that falls in 2027 uses the 2026-W53 limits and the 2027 bans', () => {
    const map = guaranteeDaysOf(['2026-12-31', '2027-01-01', '2027-01-02'], {
      '2026-W53': WITH_SATURDAY,
    });
    expect(map.get('2026-12-31')).toBe(true); // Thu
    expect(map.get('2027-01-01')).toBe(false); // Fri — Nowy Rok 2027
    expect(map.get('2027-01-02')).toBe(true); // Sat of 2026-W53, credited
  });

  it('the fallback argument is used for weeks without an entry', () => {
    const map = guaranteeDaysOf(['2026-11-02', '2026-11-07'], {}, WITH_SATURDAY);
    expect(map.get('2026-11-02')).toBe(true);
    expect(map.get('2026-11-07')).toBe(true);
  });

  it('every input date is in the result (invalid ⇒ false), duplicates collapse', () => {
    const map = guaranteeDaysOf(['2026-11-02', '2026-11-02', 'bad'], {});
    expect(map.size).toBe(2);
    expect(map.get('bad')).toBe(false);
  });

  it.each([
    ['2026-W45 standard', '2026-11-02', '2026-11-08', STD],
    ['2026-W46 with a ban and a credited Saturday', '2026-11-09', '2026-11-15', WITH_SATURDAY],
    ['2026-W15 Easter week', '2026-04-06', '2026-04-12', WITH_SATURDAY],
    ['2026-W33 Saturday ban', '2026-08-10', '2026-08-16', WITH_SATURDAY],
  ])(
    'agrees with calcKmGwarant on %s: #guarantee days = workingDays + saturdaysCounted',
    (_name, from, to, limit) => {
      const days: string[] = [];
      for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        days.push(d.toISOString().slice(0, 10));
      }
      const key = isoWeekKeyOfDate(from)!;
      const engine = calcKmGwarant({ dateStart: from, dateEnd: to, limits: { [key]: limit }, fallback: FALLBACK_WEEK_LIMIT });
      const row = engine.breakdown[0]!;
      const counted = [...guaranteeDaysOf(days, { [key]: limit }).values()].filter(Boolean).length;
      expect(counted).toBe(row.workingDays + row.saturdaysCounted);
    },
  );
});

describe('isLowKmDay', () => {
  const T = 500;

  it.each([
    // [state, km, guaranteeDay, expected]
    ['drove', 312, true, true],
    ['drove', 0, true, true], // `drove 0` on a guarantee day — always low
    ['drove', 499, true, true],
    ['drove', 500, true, false], // km = threshold is NOT low
    ['drove', 820, true, false],
    ['drove', 312, false, false], // Sunday / Saturday without guarantee / ban
    ['drove', 0, false, false],
    ['idle', null, true, false], // «nie jeździ» — the carrier's fault, never low
    [null, null, true, false], // no row — «nie sprawdzono»
    [undefined, undefined, true, false],
    ['drove', null, true, false], // drove without km (future GPS row) — no data
  ] as const)('state=%s km=%s guaranteeDay=%s → %s', (state, km, guaranteeDay, expected) => {
    expect(isLowKmDay({ state, km, guaranteeDay, threshold: T })).toBe(expected);
  });

  it('follows the configured threshold', () => {
    expect(isLowKmDay({ state: 'drove', km: 450, guaranteeDay: true, threshold: 400 })).toBe(false);
    expect(isLowKmDay({ state: 'drove', km: 450, guaranteeDay: true, threshold: 600 })).toBe(true);
  });
});
