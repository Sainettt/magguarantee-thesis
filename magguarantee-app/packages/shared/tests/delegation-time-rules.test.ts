// Fixture suite for the porozumienie time rules of a wyjazd (docs/33 §4.1,
// §4.3–4.5, §6).
//
// Every expected day was hand-derived from the Polish public-holiday statute
// (the set `polish-calendar.ts` implements) and cross-checked against
// `addPolishWorkingDays` / `workingDaysBetween`. Calendar used below:
//   2026-11: Sun 01 (Wszystkich Świętych), Mon 02, Fri 06, Wed 11 (Święto
//            Niepodległości), Tue 17, Fri 20, Sat 21, Mon 23;
//   2026-12-25/26 Boże Narodzenie (Fri/Sat); 2027-01-01 Nowy Rok (Fri);
//   2027-01-06 Trzech Króli (Wed); 2027-03-29 Poniedziałek Wielkanocny;
//   2026-04-03 Wielki Piątek — a WORKING day in Poland; 2026-06-04 Boże Ciało.
//   DST: 2026-03-29 02:00 CET → 03:00 CEST; 2026-10-25 03:00 CEST → 02:00 CET.
//
// Fixtures are zone-independent by construction: DAYs are `YYYY-MM-DDT00:00Z`,
// INSTANTs are ISO strings with an explicit offset. The whole suite runs once
// per process zone (`TZ=UTC` — the containers; `Europe/Warsaw` — a dev
// machine; docs/33 §6, UWAGI #31), and a last block compares a snapshot across
// zones on both sides of UTC.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DELEGATION_TIME_RULES_CONFIG_KEYS,
  DELEGATION_TIME_RULES_DEFAULTS,
} from '../src/constants';
import { startOfBusinessDayUtc } from '../src/domain/business-date';
import {
  activeDelegationSilencesWatchdog,
  breakAnchorDay,
  breakDeadlineDay,
  breakWorkingDays,
  isLateNotice,
  isPastBreakDeadline,
  isStaleZgloszony,
  staleZgloszonyLastDay,
  type ActiveDelegationStatus,
} from '../src/domain/delegation-time-rules';
import {
  computeGuaranteeWatchdog,
  GUARANTEE_DEADLINE_WORKING_DAYS,
  GUARANTEE_REMINDER_OFFSETS,
} from '../src/domain/guarantee-watchdog';
import {
  CARRIER_NOT_READY_CODE,
  CLAIM_DATE_BEFORE_DEPARTURE,
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  DEPARTURE_IN_PAST_CODE,
  DelegationCancelReasonSchema,
  DelegationClaimIneligibleReasonSchema,
  DelegationEligibilityResponseSchema,
  VEHICLE_NOT_GUARANTEED,
} from '../src/schemas/delegations';
import { ClaimDelegationBreakSchema } from '../src/schemas/claims';

// ─── helpers ─────────────────────────────────────────────

/** DAY fixture: `YYYY-MM-DD` → UTC midnight (the `@db.Date` shape). */
function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

/** DAY → `YYYY-MM-DD`. */
function isoOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** INSTANT fixture — always an ISO string with an explicit offset. */
function at(isoWithOffset: string): Date {
  return new Date(isoWithOffset);
}

/** `YYYY-MM-DD` + `n` calendar days. */
function plusDays(iso: string, n: number): string {
  return isoOf(new Date(day(iso).getTime() + n * 86_400_000));
}

/** The api's re-encoding of the engine's local-midnight output (UWAGI #31). */
function utcMidnightOfLocalDay(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

const WATCHDOG_CONFIG = {
  deadlineWorkingDays: GUARANTEE_DEADLINE_WORKING_DAYS,
  reminderOffsets: GUARANTEE_REMINDER_OFFSETS,
} as const;

/**
 * Registers hooks that switch `process.env.TZ` to `tz` for the enclosing
 * `describe` and restore the previous zone after it.
 */
function inZone(tz: string): void {
  let original: string | undefined;
  beforeAll(() => {
    original = process.env.TZ;
    process.env.TZ = tz;
  });
  afterAll(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
}

// ─── the suite, once per process zone ────────────────────

describe.each(['UTC', 'Europe/Warsaw'] as const)('process TZ=%s', (tz) => {
  inZone(tz);

  it('the process zone is really switched (local getters follow it)', () => {
    // 2026-01-15 12:00Z: UTC → offset 0; Warsaw (CET) → −60.
    expect(new Date('2026-01-15T12:00:00Z').getTimezoneOffset()).toBe(
      tz === 'UTC' ? 0 : -60,
    );
  });

  // ── stale zgloszony (§4.1) ──

  describe('staleZgloszonyLastDay — Warsaw departure day + grace working days', () => {
    it.each<[string, string, number, string]>([
      // [label, departureAt, grace, last legitimate day]
      ['Friday → Monday (decision 1: cancelled Tuesday)', '2026-11-06T10:00:00+01:00', 1, '2026-11-09'],
      ['Saturday → Monday', '2026-11-07T08:00:00+01:00', 1, '2026-11-09'],
      ['Sunday → Monday', '2026-11-08T18:00:00+01:00', 1, '2026-11-09'],
      ['Monday → Tuesday', '2026-11-09T10:00:00+01:00', 1, '2026-11-10'],
      ['Tuesday before 11.11 → Thursday', '2026-11-10T09:00:00+01:00', 1, '2026-11-12'],
      ['on the holiday 11.11 → Thursday', '2026-11-11T09:00:00+01:00', 1, '2026-11-12'],
      ['Wigilia (Thu) → Monday after Christmas + weekend', '2026-12-24T07:00:00+01:00', 1, '2026-12-28'],
      ['Sylwester (Thu) → Monday, year roll over Nowy Rok', '2026-12-31T07:00:00+01:00', 1, '2027-01-04'],
      ['grace 2 over Trzech Króli', '2027-01-04T07:00:00+01:00', 2, '2027-01-07'],
      ['Friday before Easter Monday → Tuesday', '2027-03-26T07:00:00+01:00', 1, '2027-03-30'],
      ['Wielki Piątek is a Polish working day', '2026-04-02T07:00:00+02:00', 1, '2026-04-03'],
      ['Wednesday before Boże Ciało → Friday', '2026-06-03T10:00:00+02:00', 1, '2026-06-05'],
      ['grace 0 → the departure day itself', '2026-11-06T10:00:00+01:00', 0, '2026-11-06'],
      ['grace 3 from Friday, over 11.11', '2026-11-06T10:00:00+01:00', 3, '2026-11-12'],
      // Night departures — the Warsaw day, not the UTC day.
      ['00:30 CET Tuesday (= Mon 23:30Z) → Thursday', '2026-11-10T00:30:00+01:00', 1, '2026-11-12'],
      ['00:00 CET Tuesday (= Mon 23:00Z) → Thursday', '2026-11-10T00:00:00+01:00', 1, '2026-11-12'],
      ['01:30 CEST Wednesday (= Tue 23:30Z) → Friday', '2026-06-03T01:30:00+02:00', 1, '2026-06-05'],
      ['23:30 CET Monday stays Monday → Tuesday', '2026-11-09T23:30:00+01:00', 1, '2026-11-10'],
      ['23:59:59 CET Monday stays Monday', '2026-11-09T23:59:59+01:00', 1, '2026-11-10'],
      ['23:30 CEST Tuesday stays Tuesday → Wednesday', '2026-06-02T23:30:00+02:00', 1, '2026-06-03'],
    ])('%s', (_label, departureAt, grace, expected) => {
      const last = staleZgloszonyLastDay(at(departureAt), grace);
      expect(last.toISOString()).toBe(`${expected}T00:00:00.000Z`);
    });

    it('the default grace (AppConfig fallback) is one working day', () => {
      const last = staleZgloszonyLastDay(
        at('2026-11-06T10:00:00+01:00'),
        DELEGATION_TIME_RULES_DEFAULTS.staleGraceWorkingDays,
      );
      expect(isoOf(last)).toBe('2026-11-09');
    });
  });

  describe('isStaleZgloszony — today strictly after the last day', () => {
    const fridayDeparture = at('2026-11-06T10:00:00+01:00');

    it.each<[string, boolean]>([
      ['2026-11-05', false], // day before the departure (future departure)
      ['2026-11-06', false], // departure day
      ['2026-11-07', false], // Saturday
      ['2026-11-08', false], // Sunday
      ['2026-11-09', false], // Monday — the full working day of grace
      ['2026-11-10', true], // Tuesday — cancelled (decision 1)
      ['2026-11-11', true],
      ['2026-12-01', true],
    ])('Friday departure, grace 1, today %s → %s', (today, expected) => {
      expect(isStaleZgloszony(fridayDeparture, day(today), 1)).toBe(expected);
    });

    it.each<[string, string, boolean]>([
      ['cron run 06:55 CET Tuesday', '2026-11-10T06:55:00+01:00', true],
      ['00:30 CET Tuesday (= Mon 23:30Z) is already Tuesday', '2026-11-10T00:30:00+01:00', true],
      ['23:59 CET Monday is still Monday', '2026-11-09T23:59:00+01:00', false],
    ])('today as an INSTANT: %s', (_label, now, expected) => {
      expect(isStaleZgloszony(fridayDeparture, at(now), 1)).toBe(expected);
    });

    it('CEST: 01:30 departure Wednesday before Boże Ciało — stale from Saturday', () => {
      const departure = at('2026-06-03T01:30:00+02:00');
      expect(isStaleZgloszony(departure, at('2026-06-05T23:30:00+02:00'), 1)).toBe(false);
      expect(isStaleZgloszony(departure, at('2026-06-06T00:30:00+02:00'), 1)).toBe(true);
      expect(isStaleZgloszony(departure, day('2026-06-04'), 1)).toBe(false);
    });

    it('00:30 CET Tuesday departure — Wednesday 11.11 is not stale, Friday is', () => {
      const departure = at('2026-11-10T00:30:00+01:00');
      expect(isStaleZgloszony(departure, day('2026-11-11'), 1)).toBe(false);
      expect(isStaleZgloszony(departure, day('2026-11-12'), 1)).toBe(false);
      expect(isStaleZgloszony(departure, day('2026-11-13'), 1)).toBe(true);
    });

    it('today as a DAY and as any instant of the same Warsaw day agree', () => {
      for (const departure of ['2026-11-06T10:00:00+01:00', '2026-11-10T00:30:00+01:00']) {
        for (const iso of ['2026-11-09', '2026-11-10', '2026-11-12', '2026-11-13']) {
          const asDay = isStaleZgloszony(at(departure), day(iso), 1);
          for (const time of ['00:00:01', '06:55:00', '12:00:00', '23:59:59']) {
            const asInstant = isStaleZgloszony(at(departure), at(`${iso}T${time}+01:00`), 1);
            expect({ departure, iso, time, stale: asInstant }).toEqual({
              departure,
              iso,
              time,
              stale: asDay,
            });
          }
        }
      }
    });

    it('stale exactly from the calendar day after staleZgloszonyLastDay', () => {
      for (const departure of [
        '2026-11-06T10:00:00+01:00',
        '2026-12-24T07:00:00+01:00',
        '2026-12-31T07:00:00+01:00',
        '2027-03-26T07:00:00+01:00',
      ]) {
        const last = isoOf(staleZgloszonyLastDay(at(departure), 1));
        expect(isStaleZgloszony(at(departure), day(last), 1)).toBe(false);
        expect(isStaleZgloszony(at(departure), day(plusDays(last, 1)), 1)).toBe(true);
      }
    });
  });

  // ── 48 hours (§4.5) ──

  describe('isLateNotice — departureAt − reportedAt < minNoticeHours, exact', () => {
    it.each<[string, string, string, number, boolean]>([
      // [label, reportedAt, departureAt, minNoticeHours, late]
      ['exactly 48 h is NOT late', '2026-11-06T08:00:00Z', '2026-11-08T08:00:00Z', 48, false],
      ['47 h 59 min is late', '2026-11-06T08:00:00Z', '2026-11-08T07:59:00Z', 48, true],
      ['48 h minus 1 ms is late', '2026-11-06T08:00:00.001Z', '2026-11-08T08:00:00.000Z', 48, true],
      ['48 h 1 min is not late', '2026-11-06T08:00:00Z', '2026-11-08T08:01:00Z', 48, false],
      ['a week ahead is not late', '2026-11-06T08:00:00Z', '2026-11-13T08:00:00Z', 48, false],
      ['same instant is late', '2026-11-06T08:00:00Z', '2026-11-06T08:00:00Z', 48, true],
      ['reported after the departure is late', '2026-11-06T09:00:00Z', '2026-11-06T08:00:00Z', 48, true],
      // Offsets in the input do not matter — both are instants.
      ['exactly 48 h written in two offsets', '2026-11-06T09:00:00+01:00', '2026-11-08T08:00:00Z', 48, false],
      // DST: real hours, not wall-clock hours.
      [
        'fall-back: 47 h 30 on the clock = 48 h 30 real → not late',
        '2026-10-23T10:30:00+02:00',
        '2026-10-25T10:00:00+01:00',
        48,
        false,
      ],
      [
        'fall-back: 48 h on the clock = 49 h real → not late',
        '2026-10-23T10:00:00+02:00',
        '2026-10-25T10:00:00+01:00',
        48,
        false,
      ],
      [
        'spring-forward: 48 h on the clock = 47 h real → late',
        '2026-03-27T10:00:00+01:00',
        '2026-03-29T10:00:00+02:00',
        48,
        true,
      ],
      [
        'spring-forward: 49 h on the clock = exactly 48 h real → not late',
        '2026-03-27T10:00:00+01:00',
        '2026-03-29T11:00:00+02:00',
        48,
        false,
      ],
      // Another threshold (AppConfig is editable by SQL).
      ['threshold 24: 30 h is not late', '2026-11-06T08:00:00Z', '2026-11-07T14:00:00Z', 24, false],
      ['threshold 24: 23 h is late', '2026-11-06T08:00:00Z', '2026-11-07T07:00:00Z', 24, true],
      ['threshold 72: 48 h is late', '2026-11-06T08:00:00Z', '2026-11-08T08:00:00Z', 72, true],
      ['threshold 0: same instant is not late', '2026-11-06T08:00:00Z', '2026-11-06T08:00:00Z', 0, false],
      ['threshold 0: reported after the departure is late', '2026-11-06T08:01:00Z', '2026-11-06T08:00:00Z', 0, true],
    ])('%s', (_label, reportedAt, departureAt, hours, expected) => {
      expect(isLateNotice(at(reportedAt), at(departureAt), hours)).toBe(expected);
    });

    it('a night departure 00:30 CET reported 00:30 CET two days earlier is exactly 48 h', () => {
      const reported = at('2026-11-08T00:30:00+01:00');
      expect(isLateNotice(reported, at('2026-11-10T00:30:00+01:00'), 48)).toBe(false);
      expect(isLateNotice(reported, at('2026-11-10T00:29:00+01:00'), 48)).toBe(true);
    });

    it('the default threshold (AppConfig fallback) is 48 h', () => {
      expect(DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours).toBe(48);
      expect(
        isLateNotice(
          at('2026-11-06T08:00:00Z'),
          at('2026-11-08T08:00:00Z'),
          DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours,
        ),
      ).toBe(false);
    });
  });

  // ── break (§4.4) ──

  describe('breakAnchorDay — the watchdog anchor as a DAY (docs/33 §4.4)', () => {
    it('the last zjechał is the anchor', () => {
      expect(
        isoOf(breakAnchorDay({ lastReturnAt: at('2026-11-02T16:00:00Z') })!),
      ).toBe('2026-11-02');
    });

    it('a wall-clock return typed 23:30 stays on its own day (UWAGI #31)', () => {
      expect(
        isoOf(breakAnchorDay({ lastReturnAt: at('2026-11-02T23:30:00Z') })!),
      ).toBe('2026-11-02');
    });

    it('no return (a first wyjazd) → null: no break, never «po terminie przerwy» (2026-11-12)', () => {
      expect(breakAnchorDay({ lastReturnAt: null })).toBeNull();
    });

    it.each([
      ['zjechał in daytime', at('2026-11-02T16:00:00Z')],
      ['zjechał at 23:30 wall-clock', at('2026-11-05T23:30:00Z')],
    ])('equals the watchdog engine anchor — %s', (_label, lastReturnAt) => {
      const anchor = breakAnchorDay({ lastReturnAt });
      // The api feeds the engine `startOfWallClockDayUtc(lastReturnAt)`, then
      // re-encodes its local-midnight output (guarantee-watchdog.service.ts
      // `_runEngine`).
      const engine = computeGuaranteeWatchdog({
        today: day('2026-11-06'),
        activeDelegation: null,
        lastReturnAt: new Date(Date.UTC(
          lastReturnAt.getUTCFullYear(),
          lastReturnAt.getUTCMonth(),
          lastReturnAt.getUTCDate(),
        )),
        config: WATCHDOG_CONFIG,
      });
      expect(isoOf(anchor!)).toBe(isoOf(utcMidnightOfLocalDay(engine.anchorAt!)));
      expect(isoOf(breakDeadlineDay(anchor!, GUARANTEE_DEADLINE_WORKING_DAYS))).toBe(
        isoOf(utcMidnightOfLocalDay(engine.deadlineAt!)),
      );
    });

    it('no return: the engine has no counter either (both say «no break»)', () => {
      const engine = computeGuaranteeWatchdog({
        today: day('2026-11-06'),
        activeDelegation: null,
        lastReturnAt: null,
        config: WATCHDOG_CONFIG,
      });
      expect(breakAnchorDay({ lastReturnAt: null })).toBeNull();
      expect(engine.anchorAt).toBeNull();
    });
  });

  describe('breakDeadlineDay — anchor + N working days, anchor excluded', () => {
    it.each<[string, Date, number, string]>([
      ['Mon 02.11 + 10, over 11.11 → Tue 17.11', day('2026-11-02'), 10, '2026-11-17'],
      ['Thu 05.11 + 10 → Fri 20.11', day('2026-11-05'), 10, '2026-11-20'],
      ['Fri 06.11 + 10 → Mon 23.11', day('2026-11-06'), 10, '2026-11-23'],
      ['Mon 21.12 + 10, Christmas + Nowy Rok + Trzech Króli → Thu 07.01', day('2026-12-21'), 10, '2027-01-07'],
      ['Sat 31.10 + 10 (anchor on a weekend), over 01.11 and 11.11', day('2026-10-31'), 10, '2026-11-16'],
      ['+ 1 from Friday → Monday', day('2026-11-06'), 1, '2026-11-09'],
      ['+ 0 → the anchor itself', day('2026-11-02'), 0, '2026-11-02'],
      ['+ 0 keeps a Saturday anchor', day('2026-11-07'), 0, '2026-11-07'],
      // Wall-clock `actualReturnAt` passed raw: its UTC date part is the day.
      ['raw wall-clock return 23:30 on 05.11', at('2026-11-05T23:30:00Z'), 10, '2026-11-20'],
      ['raw wall-clock return 00:30 on 05.11', at('2026-11-05T00:30:00Z'), 10, '2026-11-20'],
      ['raw wall-clock return 23:30 on 01.11 (holiday Sunday)', at('2026-11-01T23:30:00Z'), 10, '2026-11-16'],
    ])('%s', (_label, anchor, n, expected) => {
      const deadline = breakDeadlineDay(anchor, n);
      expect(deadline.toISOString()).toBe(`${expected}T00:00:00.000Z`);
    });

    it('matches the watchdog engine deadline for the same anchor (decision 22)', () => {
      for (const anchor of [
        '2026-10-30',
        '2026-11-02',
        '2026-11-05',
        '2026-11-06',
        '2026-12-21',
        '2026-12-23',
        '2027-03-24',
        '2026-05-29',
      ]) {
        const engine = computeGuaranteeWatchdog({
          today: day(anchor),
          activeDelegation: null,
          lastReturnAt: day(anchor),
          config: WATCHDOG_CONFIG,
        });
        expect(engine.deadlineAt).not.toBeNull();
        expect({
          anchor,
          deadline: isoOf(breakDeadlineDay(day(anchor), GUARANTEE_DEADLINE_WORKING_DAYS)),
        }).toEqual({ anchor, deadline: isoOf(utcMidnightOfLocalDay(engine.deadlineAt!)) });
      }
    });
  });

  describe('breakWorkingDays — working days in (anchor, departure]', () => {
    it.each<[string, Date, Date, number]>([
      ['departure on the deadline day = 10', day('2026-11-02'), day('2026-11-17'), 10],
      ['one working day later = 11', day('2026-11-02'), day('2026-11-18'), 11],
      ['Saturday 14.11 counts the working days up to Friday', day('2026-11-02'), day('2026-11-14'), 8],
      ['Saturday after a Friday deadline is still 10', day('2026-11-05'), day('2026-11-21'), 10],
      ['Monday after a Friday deadline is 11', day('2026-11-05'), day('2026-11-23'), 11],
      ['same day = 0', day('2026-11-05'), day('2026-11-05'), 0],
      ['next working day = 1', day('2026-11-05'), day('2026-11-06'), 1],
      ['departure before the anchor is negative', day('2026-11-05'), day('2026-11-03'), -2],
      ['over Christmas and Nowy Rok', day('2026-12-21'), day('2027-01-07'), 10],
      // Actual departure: wall-clock, raw.
      ['raw wall-clock departure 23:30 on the deadline day', day('2026-11-02'), at('2026-11-17T23:30:00Z'), 10],
      ['raw wall-clock departure 00:30 the day after', day('2026-11-02'), at('2026-11-18T00:30:00Z'), 11],
      // Planned departure: the Warsaw day of the instant.
      [
        'planned 00:30 CET on 18.11 (= 17.11 23:30Z) is the 18th',
        day('2026-11-02'),
        startOfBusinessDayUtc(at('2026-11-18T00:30:00+01:00')),
        11,
      ],
      [
        'planned 23:30 CET on 17.11 is the 17th',
        day('2026-11-02'),
        startOfBusinessDayUtc(at('2026-11-17T23:30:00+01:00')),
        10,
      ],
    ])('%s', (_label, anchor, departure, expected) => {
      expect(breakWorkingDays(anchor, departure)).toBe(expected);
    });

    it('breakWorkingDays(anchor, breakDeadlineDay(anchor, n)) === n', () => {
      for (const anchor of ['2026-10-31', '2026-11-02', '2026-11-06', '2026-12-21', '2027-03-24']) {
        for (const n of [1, 3, 10, 15]) {
          expect({ anchor, n, days: breakWorkingDays(day(anchor), breakDeadlineDay(day(anchor), n)) }).toEqual({
            anchor,
            n,
            days: n,
          });
        }
      }
    });
  });

  describe('isPastBreakDeadline — past only once a WORKING day follows the deadline', () => {
    it.each<[string, Date, Date, boolean]>([
      // [label, departureDay, deadlineDay, past]
      // Deadline Tuesday 17.11 — the next day is a working day.
      ['Tue deadline: on the deadline day — in time', day('2026-11-17'), day('2026-11-17'), false],
      ['Tue deadline: Wednesday after — past', day('2026-11-18'), day('2026-11-17'), true],
      ['Tue deadline: the day before — in time', day('2026-11-16'), day('2026-11-17'), false],
      ['Tue deadline: weeks before — in time', day('2026-11-03'), day('2026-11-17'), false],
      // Deadline Friday 20.11 — the weekend after it is still in time.
      ['Fri deadline: Friday itself — in time', day('2026-11-20'), day('2026-11-20'), false],
      ['Fri deadline: Saturday — in time', day('2026-11-21'), day('2026-11-20'), false],
      ['Fri deadline: Sunday — in time', day('2026-11-22'), day('2026-11-20'), false],
      ['Fri deadline: Monday — past', day('2026-11-23'), day('2026-11-20'), true],
      ['Fri deadline: Tuesday — past', day('2026-11-24'), day('2026-11-20'), true],
      // Holidays right after the deadline are still in time.
      ['Tue 10.11 deadline: holiday 11.11 — in time', day('2026-11-11'), day('2026-11-10'), false],
      ['Tue 10.11 deadline: Thursday 12.11 — past', day('2026-11-12'), day('2026-11-10'), true],
      ['Wigilia deadline: Christmas Fri — in time', day('2026-12-25'), day('2026-12-24'), false],
      ['Wigilia deadline: 2. dzień Świąt Sat — in time', day('2026-12-26'), day('2026-12-24'), false],
      ['Wigilia deadline: Sunday 27.12 — in time', day('2026-12-27'), day('2026-12-24'), false],
      ['Wigilia deadline: Monday 28.12 — past', day('2026-12-28'), day('2026-12-24'), true],
      ['Sylwester deadline: Nowy Rok + weekend — in time', day('2027-01-03'), day('2026-12-31'), false],
      ['Sylwester deadline: Monday 04.01 — past', day('2027-01-04'), day('2026-12-31'), true],
      ['Fri before Easter deadline: Easter Monday — in time', day('2027-03-29'), day('2027-03-26'), false],
      ['Fri before Easter deadline: Tuesday 30.03 — past', day('2027-03-30'), day('2027-03-26'), true],
      ['Wed 03.06 deadline: Boże Ciało — in time', day('2026-06-04'), day('2026-06-03'), false],
      ['Wed 03.06 deadline: Friday 05.06 — past', day('2026-06-05'), day('2026-06-03'), true],
      ['Thu 02.04 deadline: Wielki Piątek is a working day — past', day('2026-04-03'), day('2026-04-02'), true],
      // Actual departure: raw wall-clock.
      ['raw wall-clock 23:30 on the Tue deadline day — in time', at('2026-11-17T23:30:00Z'), day('2026-11-17'), false],
      ['raw wall-clock 00:30 Wednesday after — past', at('2026-11-18T00:30:00Z'), day('2026-11-17'), true],
      ['raw wall-clock 23:30 Sunday after a Fri deadline — in time', at('2026-11-22T23:30:00Z'), day('2026-11-20'), false],
      ['raw wall-clock 00:30 Monday after a Fri deadline — past', at('2026-11-23T00:30:00Z'), day('2026-11-20'), true],
      // Planned departure: the Warsaw day of the instant.
      [
        'planned 23:30 CET on the Tue deadline day — in time',
        startOfBusinessDayUtc(at('2026-11-17T23:30:00+01:00')),
        day('2026-11-17'),
        false,
      ],
      [
        'planned 00:30 CET Wednesday (= deadline day 23:30Z) — past',
        startOfBusinessDayUtc(at('2026-11-18T00:30:00+01:00')),
        day('2026-11-17'),
        true,
      ],
      [
        'planned 00:30 CET Monday after a Fri deadline (= Sunday 23:30Z) — past',
        startOfBusinessDayUtc(at('2026-11-23T00:30:00+01:00')),
        day('2026-11-20'),
        true,
      ],
      [
        'planned 01:30 CEST Friday after Boże Ciało (= holiday 23:30Z) — past',
        startOfBusinessDayUtc(at('2026-06-05T01:30:00+02:00')),
        day('2026-06-03'),
        true,
      ],
    ])('%s', (_label, departureDay, deadlineDay, expected) => {
      expect(isPastBreakDeadline(departureDay, deadlineDay)).toBe(expected);
    });

    it('the decision-14 example: plan on the 10th day 23:00, actual on the 11th', () => {
      const anchor = day('2026-11-02');
      const deadlineDay = breakDeadlineDay(anchor, 10); // Tue 17.11
      const planned = startOfBusinessDayUtc(at('2026-11-17T23:00:00+01:00'));
      const actual = at('2026-11-18T00:15:00Z'); // wall-clock 00:15 on the 18th
      expect(isPastBreakDeadline(planned, deadlineDay)).toBe(false);
      expect(isPastBreakDeadline(actual, deadlineDay)).toBe(true); // «Po terminie przerwy»
      expect(breakWorkingDays(anchor, actual)).toBe(11);
    });

    it('Saturday after a Friday deadline: in time, 10 working days, the engine still counting (all agree)', () => {
      const anchor = day('2026-11-05');
      const deadlineDay = breakDeadlineDay(anchor, 10);
      expect(isoOf(deadlineDay)).toBe('2026-11-20'); // Friday
      expect(isPastBreakDeadline(day('2026-11-21'), deadlineDay)).toBe(false);
      expect(breakWorkingDays(anchor, day('2026-11-21'))).toBe(10);
      const engineSaturday = computeGuaranteeWatchdog({
        today: day('2026-11-21'),
        activeDelegation: null,
        lastReturnAt: anchor,
        config: WATCHDOG_CONFIG,
      });
      expect(engineSaturday.status).toBe('counting');
      expect(engineSaturday.daysLeft).toBeCloseTo(0);
    });

    it('≡ breakWorkingDays(anchor, departure) > N, for every departure day of a 60-day sweep', () => {
      for (const anchor of ['2026-11-02', '2026-11-05', '2026-12-14', '2026-12-17', '2027-03-12', '2026-05-20']) {
        for (const n of [1, 5, 10]) {
          const deadlineDay = breakDeadlineDay(day(anchor), n);
          for (let i = 0; i < 60; i += 1) {
            const departure = plusDays(anchor, i);
            expect({ anchor, n, departure, past: isPastBreakDeadline(day(departure), deadlineDay) }).toEqual({
              anchor,
              n,
              departure,
              past: breakWorkingDays(day(anchor), day(departure)) > n,
            });
          }
        }
      }
    });

    it('≡ the watchdog engine turning `violated` on that day (same anchor, N = 10)', () => {
      for (const anchor of ['2026-11-05', '2026-12-14', '2026-12-17', '2027-03-12', '2026-05-20']) {
        const deadlineDay = breakDeadlineDay(day(anchor), GUARANTEE_DEADLINE_WORKING_DAYS);
        for (let i = 0; i < 30; i += 1) {
          const today = plusDays(anchor, i);
          const engine = computeGuaranteeWatchdog({
            today: day(today),
            activeDelegation: null,
            lastReturnAt: day(anchor),
            config: WATCHDOG_CONFIG,
          });
          expect({ anchor, today, violated: engine.status === 'violated' }).toEqual({
            anchor,
            today,
            violated: isPastBreakDeadline(day(today), deadlineDay),
          });
        }
      }
    });
  });

  // ── watchdog silence (§4.3) ──

  describe('activeDelegationSilencesWatchdog', () => {
    it.each<[string, ActiveDelegationStatus, string, string, boolean]>([
      // [label, status, departureAt, deadlineDay, silences]
      ['w_trasie, planned long after the deadline', 'w_trasie', '2026-12-01T08:00:00+01:00', '2026-11-17', true],
      ['w_trasie, planned before the deadline', 'w_trasie', '2026-11-10T08:00:00+01:00', '2026-11-17', true],
      ['zgloszony planned on the Tue deadline day', 'zgloszony', '2026-11-17T10:00:00+01:00', '2026-11-17', true],
      ['zgloszony planned Wednesday after', 'zgloszony', '2026-11-18T10:00:00+01:00', '2026-11-17', false],
      ['zgloszony planned weeks before', 'zgloszony', '2026-11-03T10:00:00+01:00', '2026-11-17', true],
      ['zgloszony planned three weeks later (§2 example)', 'zgloszony', '2026-12-08T10:00:00+01:00', '2026-11-17', false],
      ['gotowy planned on the deadline day', 'gotowy', '2026-11-17T06:00:00+01:00', '2026-11-17', true],
      ['gotowy planned Wednesday after', 'gotowy', '2026-11-18T06:00:00+01:00', '2026-11-17', false],
      ['zgloszony 23:30 CET on the deadline day', 'zgloszony', '2026-11-17T23:30:00+01:00', '2026-11-17', true],
      ['zgloszony 00:00 CET Wednesday (= 23:00Z deadline day)', 'zgloszony', '2026-11-18T00:00:00+01:00', '2026-11-17', false],
      ['zgloszony 00:30 CET Wednesday (= 23:30Z deadline day)', 'zgloszony', '2026-11-18T00:30:00+01:00', '2026-11-17', false],
      ['gotowy 00:30 CET Wednesday', 'gotowy', '2026-11-18T00:30:00+01:00', '2026-11-17', false],
      // Friday deadline — the weekend after it silences, Monday does not.
      ['zgloszony planned Saturday after a Fri deadline', 'zgloszony', '2026-11-21T08:00:00+01:00', '2026-11-20', true],
      ['zgloszony planned Sunday after a Fri deadline', 'zgloszony', '2026-11-22T18:00:00+01:00', '2026-11-20', true],
      ['gotowy planned Saturday after a Fri deadline', 'gotowy', '2026-11-21T06:00:00+01:00', '2026-11-20', true],
      ['zgloszony planned Monday after a Fri deadline', 'zgloszony', '2026-11-23T08:00:00+01:00', '2026-11-20', false],
      ['zgloszony 23:30 CET Sunday after a Fri deadline', 'zgloszony', '2026-11-22T23:30:00+01:00', '2026-11-20', true],
      ['zgloszony 00:30 CET Monday (= Sun 23:30Z) after a Fri deadline', 'zgloszony', '2026-11-23T00:30:00+01:00', '2026-11-20', false],
      // Holiday right after the deadline.
      ['zgloszony planned on 11.11 after a Tue 10.11 deadline', 'zgloszony', '2026-11-11T08:00:00+01:00', '2026-11-10', true],
      ['zgloszony planned Thu 12.11 after a Tue 10.11 deadline', 'zgloszony', '2026-11-12T08:00:00+01:00', '2026-11-10', false],
      ['zgloszony planned Mon 28.12 after a Wigilia deadline', 'zgloszony', '2026-12-28T08:00:00+01:00', '2026-12-24', false],
      ['zgloszony planned Sun 27.12 after a Wigilia deadline', 'zgloszony', '2026-12-27T08:00:00+01:00', '2026-12-24', true],
    ])('%s → %s', (_label, status, departureAt, deadlineDay, expected) => {
      expect(activeDelegationSilencesWatchdog({ status, departureAt: at(departureAt) }, day(deadlineDay))).toBe(
        expected,
      );
    });

    it('CEST: 01:30 Wednesday after a Tue summer deadline does not silence; 23:30 on it does', () => {
      const summer = day('2026-06-02');
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-06-03T01:30:00+02:00') },
          summer,
        ),
      ).toBe(false);
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-06-02T23:30:00+02:00') },
          summer,
        ),
      ).toBe(true);
    });

    it('CEST: 01:30 on Boże Ciało after a Wed deadline silences; 01:30 Friday (= holiday 23:30Z) does not', () => {
      const deadlineDay = day('2026-06-03');
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-06-04T01:30:00+02:00') },
          deadlineDay,
        ),
      ).toBe(true);
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-06-05T01:30:00+02:00') },
          deadlineDay,
        ),
      ).toBe(false);
    });

    it('works against a deadline from breakDeadlineDay (the episode @db.Date shape)', () => {
      const deadlineDay = breakDeadlineDay(day('2026-11-02'), GUARANTEE_DEADLINE_WORKING_DAYS);
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-11-17T08:00:00+01:00') },
          deadlineDay,
        ),
      ).toBe(true);
      expect(
        activeDelegationSilencesWatchdog(
          { status: 'zgloszony', departureAt: at('2026-11-18T08:00:00+01:00') },
          deadlineDay,
        ),
      ).toBe(false);
    });
  });
});

// ─── zone independence beyond the two production zones ──

describe('identical results under every process TZ', () => {
  const snapshot = (): unknown => ({
    lastDays: [
      '2026-11-06T10:00:00+01:00',
      '2026-11-10T00:30:00+01:00',
      '2026-06-03T01:30:00+02:00',
      '2026-12-31T07:00:00+01:00',
      '2026-11-09T23:30:00+01:00',
    ].map((d) => isoOf(staleZgloszonyLastDay(at(d), 1))),
    stale: [
      isStaleZgloszony(at('2026-11-06T10:00:00+01:00'), at('2026-11-10T00:30:00+01:00'), 1),
      isStaleZgloszony(at('2026-11-06T10:00:00+01:00'), day('2026-11-09'), 1),
    ],
    late: [
      isLateNotice(at('2026-03-27T10:00:00+01:00'), at('2026-03-29T10:00:00+02:00'), 48),
      isLateNotice(at('2026-10-23T10:30:00+02:00'), at('2026-10-25T10:00:00+01:00'), 48),
    ],
    deadlines: ['2026-10-31', '2026-11-02', '2026-12-21', '2027-03-24'].map((a) =>
      isoOf(breakDeadlineDay(day(a), 10)),
    ),
    rawWallClockDeadline: isoOf(breakDeadlineDay(at('2026-11-05T23:30:00Z'), 10)),
    breakDays: [
      breakWorkingDays(day('2026-11-02'), day('2026-11-17')),
      breakWorkingDays(day('2026-11-05'), day('2026-11-21')),
      breakWorkingDays(day('2026-11-02'), at('2026-11-18T00:30:00Z')),
    ],
    past: [
      isPastBreakDeadline(at('2026-11-17T23:30:00Z'), day('2026-11-17')),
      isPastBreakDeadline(startOfBusinessDayUtc(at('2026-11-18T00:30:00+01:00')), day('2026-11-17')),
      isPastBreakDeadline(day('2026-11-22'), day('2026-11-20')),
      isPastBreakDeadline(startOfBusinessDayUtc(at('2026-11-23T00:30:00+01:00')), day('2026-11-20')),
      isPastBreakDeadline(day('2026-12-27'), day('2026-12-24')),
    ],
    silences: (['zgloszony', 'gotowy', 'w_trasie'] as const).map((status) =>
      activeDelegationSilencesWatchdog({ status, departureAt: at('2026-11-18T00:30:00+01:00') }, day('2026-11-17')),
    ),
    weekendSilences: [
      activeDelegationSilencesWatchdog(
        { status: 'zgloszony', departureAt: at('2026-11-22T23:30:00+01:00') },
        day('2026-11-20'),
      ),
      activeDelegationSilencesWatchdog(
        { status: 'zgloszony', departureAt: at('2026-11-23T00:30:00+01:00') },
        day('2026-11-20'),
      ),
    ],
  });

  it('UTC baseline = Warsaw = zones west and east of UTC', () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      const baseline = snapshot();
      for (const tz of [
        'Europe/Warsaw',
        'America/New_York',
        'America/Sao_Paulo',
        'America/Santiago',
        'Asia/Kolkata',
        'Pacific/Kiritimati',
        'Pacific/Pago_Pago',
      ]) {
        process.env.TZ = tz;
        expect({ tz, result: snapshot() }).toEqual({ tz, result: baseline });
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

// ─── constants and schema additions ──────────────────────

describe('AppConfig keys and defaults (docs/33 §4.9)', () => {
  it('the keys are the migration / seed rows', () => {
    expect(DELEGATION_TIME_RULES_CONFIG_KEYS).toEqual({
      minNoticeHours: 'delegation_min_notice_hours',
      staleGraceWorkingDays: 'delegation_stale_grace_working_days',
    });
  });

  it('the defaults are 48 h and 1 working day, frozen', () => {
    expect(DELEGATION_TIME_RULES_DEFAULTS).toEqual({ minNoticeHours: 48, staleGraceWorkingDays: 1 });
    expect(Object.isFrozen(DELEGATION_TIME_RULES_DEFAULTS)).toBe(true);
  });
});

describe('DelegationCancelReasonSchema (Prisma DelegationCancelReason mirror)', () => {
  it('has exactly manual and auto_stale', () => {
    expect(DelegationCancelReasonSchema.options).toEqual(['manual', 'auto_stale']);
  });

  it('parses the two values and rejects anything else', () => {
    expect(DelegationCancelReasonSchema.parse('manual')).toBe('manual');
    expect(DelegationCancelReasonSchema.parse('auto_stale')).toBe('auto_stale');
    expect(DelegationCancelReasonSchema.safeParse('auto').success).toBe(false);
    expect(DelegationCancelReasonSchema.safeParse(null).success).toBe(false);
  });
});

describe('docs/33 error codes', () => {
  const NEW_CODES = [
    DELEGATION_NO_GPS_AT_DEPARTURE,
    DELEGATION_LATE_NOTICE,
    DELEGATION_NOT_RESTORABLE_CODE,
    DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  ];

  it('stable wire strings', () => {
    expect(NEW_CODES).toEqual([
      'DELEGATION_NO_GPS_AT_DEPARTURE',
      'DELEGATION_LATE_NOTICE',
      'DELEGATION_NOT_RESTORABLE',
      'DELEGATION_RESTORE_VEHICLE_INACTIVE',
    ]);
  });

  it('distinct from each other and from the existing delegation / wniosek codes', () => {
    const all = [
      ...NEW_CODES,
      VEHICLE_NOT_GUARANTEED,
      CLAIM_DATE_BEFORE_DEPARTURE,
      CARRIER_NOT_READY_CODE,
      DEPARTURE_IN_PAST_CODE,
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('docs/33 stage 3b wire schemas', () => {
  it('claim-ineligible reasons are the three 422 codes, in gate order (§4.8)', () => {
    expect(DelegationClaimIneligibleReasonSchema.options).toEqual([
      VEHICLE_NOT_GUARANTEED,
      DELEGATION_NO_GPS_AT_DEPARTURE,
      DELEGATION_LATE_NOTICE,
    ]);
    expect(DelegationClaimIneligibleReasonSchema.safeParse('CARRIER_NOT_READY').success).toBe(false);
  });

  it('eligibility carries minNoticeHours (non-negative integer, strict)', () => {
    expect(
      DelegationEligibilityResponseSchema.parse({ canCreate: true, minNoticeHours: 48 }),
    ).toEqual({ canCreate: true, minNoticeHours: 48 });
    expect(DelegationEligibilityResponseSchema.safeParse({ canCreate: true }).success).toBe(false);
    expect(
      DelegationEligibilityResponseSchema.safeParse({ canCreate: true, minNoticeHours: -1 }).success,
    ).toBe(false);
    expect(
      DelegationEligibilityResponseSchema.safeParse({ canCreate: true, minNoticeHours: 1.5 }).success,
    ).toBe(false);
  });

  it('ClaimDelegationBreakSchema accepts the full block and rejects a missing flag', () => {
    const block = {
      anchorDate: '2026-11-02',
      deadlineDate: '2026-11-17',
      plannedDepartureDate: '2026-11-17',
      actualDepartureDate: '2026-11-18',
      plannedWorkingDays: 10,
      actualWorkingDays: 11,
      limitWorkingDays: 10,
      plannedPastDeadline: false,
      actualPastDeadline: true,
    };
    expect(ClaimDelegationBreakSchema.parse(block)).toEqual(block);
    const { actualPastDeadline: _drop, ...partial } = block;
    expect(ClaimDelegationBreakSchema.safeParse(partial).success).toBe(false);
  });
});
