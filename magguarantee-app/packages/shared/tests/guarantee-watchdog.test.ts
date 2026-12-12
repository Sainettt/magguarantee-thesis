// Fixture suite for the Guarantee Watchdog live-state function (plan §1/§4).
//
// Per the repo culture (see km-calc.test.ts / polish-calendar.test.ts) there is
// NO real production data — every expected date below was hand-derived against
// the Polish public-holiday calendar and cross-checked with an offline mirror
// of the same working-day engine (script preserved at /tmp/wdref.mjs during
// development). If a fixture diverges from the implementation, fix the
// implementation, not the test — the Polish holiday calendar is canonical.
//
// The deadline math REUSES `addPolishWorkingDays` (anchor day EXCLUDED) and
// `workingDaysBetween` (signed, exclusive-start / inclusive-end) from
// `polish-calendar.ts`; those helpers have their own ≥30-fixture suite, so here
// we focus on the watchdog's *classification* and anchor-selection contract.
//
// Reference calendar facts used below (all Warsaw / Polish holidays):
//   - Boże Ciało 2026-06-04 (Thu, Easter+60) — a MOVABLE Easter-based holiday
//   - Poniedziałek Wielkanocny 2026-04-06 (Mon, Easter+1)
//   - Nowy Rok 2026-01-01, Trzech Króli 2026-01-06
//   - Boże Narodzenie 2025-12-25 / 12-26
//
// Coverage (≥15 fixtures, per plan §4 required list):
//   anchor from zjechał; never departed → inactive (no porozumienie-date
//   anchor since 2026-11-12); active delegation silences counter;
//   daysLeft=3; daysLeft=1; deadline today (daysLeft=0, still counting);
//   daysLeft=-1 → violated; weekend inside window; public holiday inside window;
//   deadline computed across a holiday; retro-dated zjechał → daysLeft≤1;
//   retro-dated zjechał → already violated; month boundary; year boundary;
//   movable Easter-based holiday (Boże Ciało) inside window; + reminderThreshold.
//
// docs/33 §4.3 (2026-11-06) — «a declared wyjazd silences the counter only if
// it is w_trasie, or its PLANNED Warsaw day is not after the deadline by the
// working-day rule» (decisions 7, 28). Section 8 runs once per process zone
// (`TZ=UTC` — the containers; `Europe/Warsaw` — a dev machine; docs/33 §6),
// section 9 compares a snapshot across zones on both sides of UTC. Extra
// calendar facts: 2026-11-01 (Sun) Wszystkich Świętych, 2026-11-11 (Wed)
// Święto Niepodległości. Deadlines used: anchor Thu 05.11 → Fri 20.11; Mon
// 02.11 → Tue 17.11; Tue 27.10 → Tue 10.11; Tue 02.06 → Wed 17.06 (CEST).
// Departures are INSTANTS with an explicit offset (true UTC, docs/19 #16).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GuaranteeComplianceItemSchema } from '../src/schemas/guarantee-watchdog';
import type { ActiveDelegationStatus } from '../src/domain/delegation-time-rules';
import {
  computeGuaranteeWatchdog,
  reminderThreshold,
  type GuaranteeWatchdogConfig,
  type GuaranteeWatchdogInput,
} from '../src/domain/guarantee-watchdog';

/** `YYYY-MM-DD` → local-midnight Date (test-local helper, matches engine). */
function D(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y as number, (m as number) - 1, d as number);
}

/** local-midnight Date → `YYYY-MM-DD` (test-local helper). */
function key(d: Date): string {
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${y}-${m < 10 ? '0' : ''}${m}-${day < 10 ? '0' : ''}${day}`;
}

/** Production defaults: 10 working days, reminders at D-3 / D-1 (plan §1). */
const CONFIG: GuaranteeWatchdogConfig = {
  deadlineWorkingDays: 10,
  reminderOffsets: [3, 1],
};

// ─── 1. Anchor selection & the two "off" states ──────────

describe('computeGuaranteeWatchdog — anchor selection', () => {
  it('01. anchor from zjechał (lastReturnAt), fresh day → counting, 10 left', () => {
    // anchor 2026-06-01, +10 wd crosses Boże Ciało (06-04) so deadline is
    // pushed one day: plain +10wd from 06-01 = 06-15, +1 for the holiday = 06-16.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: null,
      lastReturnAt: D('2026-06-01'),
      config: CONFIG,
    });
    expect(r.status).toBe('counting');
    expect(r.anchorSource).toBe('zjechal');
    expect(key(r.anchorAt!)).toBe('2026-06-01');
    expect(key(r.deadlineAt!)).toBe('2026-06-16');
    expect(r.daysLeft).toBe(10);
  });

  it('02. never departed → inactive however long ago it went «na porozumieniu» (2026-11-12)', () => {
    // The counter starts at the FIRST zjechał; the porozumienie date is no
    // anchor any more, so a truck that never drove is never reminded/violated.
    const r = computeGuaranteeWatchdog({
      today: D('2026-12-01'),
      activeDelegation: null,
      lastReturnAt: null,
      config: CONFIG,
    });
    expect(r.status).toBe('inactive');
    expect(r.anchorSource).toBeNull();
    expect(r.deadlineAt).toBeNull();
  });

  it('03. the anchor is the last zjechał; today 06-11 → daysLeft 3 off the 06-16 deadline', () => {
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-11'),
      activeDelegation: null,
      lastReturnAt: D('2026-06-01'),
      config: CONFIG,
    });
    expect(r.anchorSource).toBe('zjechal');
    expect(key(r.anchorAt!)).toBe('2026-06-01');
    expect(r.daysLeft).toBe(3);
  });

  it('04. no zjechał → inactive, all fields null (no counter)', () => {
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: null,
      lastReturnAt: null,
      config: CONFIG,
    });
    expect(r.status).toBe('inactive');
    expect(r.anchorAt).toBeNull();
    expect(r.anchorSource).toBeNull();
    expect(r.deadlineAt).toBeNull();
    expect(r.daysLeft).toBeNull();
  });
});

// ─── 2. Active delegation silences the counter ───────────

describe('computeGuaranteeWatchdog — ok_active', () => {
  it('05. w_trasie → ok_active regardless of an old stale anchor', () => {
    // Even with a year-old return, a wyjazd on the road silences the counter;
    // per the contract we null every field.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: {
        status: 'w_trasie',
        departureAt: new Date('2026-05-30T08:00:00+02:00'),
      },
      lastReturnAt: D('2025-01-01'),
      config: CONFIG,
    });
    expect(r.status).toBe('ok_active');
    expect(r.anchorAt).toBeNull();
    expect(r.anchorSource).toBeNull();
    expect(r.deadlineAt).toBeNull();
    expect(r.daysLeft).toBeNull();
  });

  it('06. an active delegation wins even with no anchor at all (no deadline to be late for)', () => {
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: {
        status: 'zgloszony',
        departureAt: new Date('2026-07-30T08:00:00+02:00'),
      },
      lastReturnAt: null,
      config: CONFIG,
    });
    expect(r.status).toBe('ok_active');
    expect(r.daysLeft).toBeNull();
  });

  it('06b. a zgloszony wyjazd after a year-old anchor does NOT silence — violated as if idle', () => {
    // docs/33 §2 «why a hanging zgloszony hurts»: before the rule any active
    // wyjazd silenced the counter; now only one planned within the deadline.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: {
        status: 'zgloszony',
        departureAt: new Date('2026-06-02T08:00:00+02:00'),
      },
      lastReturnAt: D('2025-01-02'),
      config: CONFIG,
    });
    expect(r.status).toBe('violated');
    expect(r.anchorSource).toBe('zjechal');
    expect(r.daysLeft).toBeLessThan(0);
  });
});

// ─── 3. Deadline-boundary classification ─────────────────

describe('computeGuaranteeWatchdog — counting / violated boundaries', () => {
  // All anchored at 2026-06-01 → deadline 2026-06-16 (crosses Boże Ciało 06-04).
  const base = {
    activeDelegation: null,
    lastReturnAt: D('2026-06-01'),
    config: CONFIG,
  };

  it('07. exactly daysLeft=3 (today 06-11) → counting', () => {
    const r = computeGuaranteeWatchdog({ ...base, today: D('2026-06-11') });
    expect(r.daysLeft).toBe(3);
    expect(r.status).toBe('counting');
  });

  it('08. exactly daysLeft=1 (today 06-15) → counting', () => {
    const r = computeGuaranteeWatchdog({ ...base, today: D('2026-06-15') });
    expect(r.daysLeft).toBe(1);
    expect(r.status).toBe('counting');
  });

  it('09. deadline today (today 06-16) → daysLeft=0, still counting NOT violated', () => {
    const r = computeGuaranteeWatchdog({ ...base, today: D('2026-06-16') });
    expect(r.daysLeft).toBe(0);
    expect(r.status).toBe('counting');
  });

  it('10. one working day past deadline (today 06-17) → daysLeft=-1, violated', () => {
    const r = computeGuaranteeWatchdog({ ...base, today: D('2026-06-17') });
    expect(r.daysLeft).toBe(-1);
    expect(r.status).toBe('violated');
  });
});

// ─── 4. Holidays / weekends inside the window ────────────

describe('computeGuaranteeWatchdog — holidays & weekends in window', () => {
  it('11. movable Easter-based holiday (Boże Ciało 06-04) inside window pushes deadline', () => {
    // anchor (zjechał) 2026-05-27 (Wed); +10 wd crossing Boże Ciało (Thu
    // 06-04) lands on 2026-06-11. today 06-01 → 7 working days left.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: null,
      lastReturnAt: D('2026-05-27'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-06-11');
    expect(r.daysLeft).toBe(7);
    expect(r.status).toBe('counting');
  });

  it('12. deadline computed across a movable holiday (Poniedziałek Wielkanocny 04-06)', () => {
    // anchor 2026-03-30 (Mon); the +10-wd window contains Easter Monday
    // (Poniedziałek Wielkanocny 2026-04-06, Easter+1), so a plain +10 wd
    // (exactly 2 calendar weeks = 2026-04-13) is pushed one day to 2026-04-14.
    const r = computeGuaranteeWatchdog({
      today: D('2026-03-30'),
      activeDelegation: null,
      lastReturnAt: D('2026-03-30'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-04-14');
    expect(r.daysLeft).toBe(10);
  });

  it('13. weekend inside window still counts by working days (Fri anchor)', () => {
    // anchor 2026-06-05 (Fri); +10 wd (two weekends skipped, Boże Ciało already
    // before the anchor) → 2026-06-19 (Fri). today == anchor → 10 left.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-05'),
      activeDelegation: null,
      lastReturnAt: D('2026-06-05'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-06-19');
    expect(r.daysLeft).toBe(10);
  });
});

// ─── 5. Retro-dated zjechał (weryfikator backfill) ───────

describe('computeGuaranteeWatchdog — retro-dated zjechał', () => {
  it('14. retro zjechał landing at daysLeft=1 (anchor 05-18, today 05-29)', () => {
    // anchor 2026-05-18 (Mon); +10 wd crossing Boże Ciało? No — 06-04 is beyond
    // the window; deadline = 2026-06-01 (Mon). today 05-29 (Fri) → 1 left.
    const r = computeGuaranteeWatchdog({
      today: D('2026-05-29'),
      activeDelegation: null,
      lastReturnAt: D('2026-05-18'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-06-01');
    expect(r.daysLeft).toBe(1);
    expect(r.status).toBe('counting');
  });

  it('15. retro zjechał landing already violated (anchor 05-01, today 06-01)', () => {
    // anchor 2026-05-01 (Fri, Święto Pracy — a holiday, but it is only the
    // anchor day which is excluded from counting anyway); +10 wd = 2026-05-15.
    // today 06-01 is well past → deeply negative, violated.
    const r = computeGuaranteeWatchdog({
      today: D('2026-06-01'),
      activeDelegation: null,
      lastReturnAt: D('2026-05-01'),
      config: CONFIG,
    });
    expect(r.anchorSource).toBe('zjechal');
    expect(key(r.deadlineAt!)).toBe('2026-05-15');
    expect(r.daysLeft).toBe(-11);
    expect(r.status).toBe('violated');
  });
});

// ─── 6. Month / year boundaries ──────────────────────────

describe('computeGuaranteeWatchdog — month & year boundaries', () => {
  it('16. month boundary: anchor 2026-01-20, deadline rolls into February', () => {
    const r = computeGuaranteeWatchdog({
      today: D('2026-01-20'),
      activeDelegation: null,
      lastReturnAt: D('2026-01-20'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-02-03');
    expect(r.daysLeft).toBe(10);
  });

  it('17. year boundary: anchor 2025-12-22, deadline crosses Nowy Rok + Trzech Króli', () => {
    // +10 wd from 2025-12-22 skips Boże Narodzenie (12-25/26), the weekends,
    // Nowy Rok (01-01) and Trzech Króli (01-06) → 2026-01-09.
    const r = computeGuaranteeWatchdog({
      today: D('2025-12-22'),
      activeDelegation: null,
      lastReturnAt: D('2025-12-22'),
      config: CONFIG,
    });
    expect(key(r.deadlineAt!)).toBe('2026-01-09');
    expect(r.daysLeft).toBe(10);
  });
});

// ─── 7. reminderThreshold (pure offset→threshold mapping) ─

describe('reminderThreshold — most-urgent due offset', () => {
  const O = [3, 1] as const;

  it('18. comfortably ahead (daysLeft=5) → nothing due (null)', () => {
    expect(reminderThreshold(5, O)).toBeNull();
  });
  it('19. exactly at D-3 (daysLeft=3) → 3', () => {
    expect(reminderThreshold(3, O)).toBe(3);
  });
  it('20. between D-3 and D-1 (daysLeft=2) → 3 (only D-3 reached)', () => {
    expect(reminderThreshold(2, O)).toBe(3);
  });
  it('21. at D-1 (daysLeft=1) → 1 (most urgent reached)', () => {
    expect(reminderThreshold(1, O)).toBe(1);
  });
  it('22. deadline today (daysLeft=0) → 1', () => {
    expect(reminderThreshold(0, O)).toBe(1);
  });
  it('23. past deadline (daysLeft<0) → still the most-urgent offset (1)', () => {
    expect(reminderThreshold(-5, O)).toBe(1);
  });
});

// ─── 8. Declared wyjazd vs the deadline (docs/33 §4.3) ───

/**
 * Registers hooks that switch `process.env.TZ` to `tz` for the enclosing
 * `describe` and restore the previous zone after it. Every Date of the block
 * is built INSIDE a test (after the switch) — `D()` is zone-dependent.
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

/** Engine input: last zjechał `anchor` (`null` = never returned), `today`, optional active wyjazd. */
function withTrip(
  anchor: string | null,
  today: string,
  trip: { status: ActiveDelegationStatus; departureAt: string } | null,
): GuaranteeWatchdogInput {
  return {
    today: D(today),
    activeDelegation:
      trip === null
        ? null
        : { status: trip.status, departureAt: new Date(trip.departureAt) },
    lastReturnAt: anchor === null ? null : D(anchor),
    config: CONFIG,
  };
}

describe.each(['UTC', 'Europe/Warsaw'] as const)(
  'computeGuaranteeWatchdog — declared wyjazd vs the deadline, process TZ=%s',
  (tz) => {
    inZone(tz);

    it('24. the process zone is really switched (local getters follow it)', () => {
      expect(new Date('2026-01-15T12:00:00Z').getTimezoneOffset()).toBe(
        tz === 'UTC' ? 0 : -60,
      );
    });

    // Anchor Thu 05.11 → deadline Fri 20.11 (11.11 is a holiday). Today Tue
    // 17.11 → 3 working days left; Mon 23.11 → one working day past.
    it.each<[string, ActiveDelegationStatus, string]>([
      ['zgloszony planned on the Fri deadline day', 'zgloszony', '2026-11-20T08:00:00+01:00'],
      ['zgloszony planned weeks before the deadline', 'zgloszony', '2026-11-09T08:00:00+01:00'],
      ['zgloszony planned Sat after the Fri deadline', 'zgloszony', '2026-11-21T08:00:00+01:00'],
      ['zgloszony planned Sun 23:30 CET after the Fri deadline', 'zgloszony', '2026-11-22T23:30:00+01:00'],
      ['zgloszony planned Sat 00:30 CET (= Fri 23:30Z)', 'zgloszony', '2026-11-21T00:30:00+01:00'],
      ['gotowy planned Sat after the Fri deadline', 'gotowy', '2026-11-21T06:00:00+01:00'],
      ['gotowy planned on the deadline day', 'gotowy', '2026-11-20T06:00:00+01:00'],
      ['w_trasie planned Mon after the deadline', 'w_trasie', '2026-11-23T08:00:00+01:00'],
      ['w_trasie planned three weeks later', 'w_trasie', '2026-12-08T08:00:00+01:00'],
    ])('25. %s → ok_active (counter silenced, fields null)', (_label, status, departureAt) => {
      for (const today of ['2026-11-17', '2026-11-23']) {
        const r = computeGuaranteeWatchdog(
          withTrip('2026-11-05', today, { status, departureAt }),
        );
        expect({ today, r }).toEqual({
          today,
          r: {
            status: 'ok_active',
            anchorAt: null,
            anchorSource: null,
            deadlineAt: null,
            daysLeft: null,
          },
        });
      }
    });

    it.each<[string, ActiveDelegationStatus, string]>([
      ['zgloszony planned Mon after the Fri deadline', 'zgloszony', '2026-11-23T08:00:00+01:00'],
      ['zgloszony planned Mon 00:30 CET (= Sun 23:30Z)', 'zgloszony', '2026-11-23T00:30:00+01:00'],
      ['zgloszony planned three weeks later (docs/33 §2)', 'zgloszony', '2026-12-08T10:00:00+01:00'],
      ['gotowy planned Mon after the Fri deadline', 'gotowy', '2026-11-23T06:00:00+01:00'],
      ['gotowy planned Mon 00:30 CET (= Sun 23:30Z)', 'gotowy', '2026-11-23T00:30:00+01:00'],
    ])('26. %s → counts, then violated — exactly as without the wyjazd', (_label, status, departureAt) => {
      const trip = { status, departureAt };

      const before = computeGuaranteeWatchdog(withTrip('2026-11-05', '2026-11-17', trip));
      expect(before.status).toBe('counting');
      expect(before.anchorSource).toBe('zjechal');
      expect(key(before.anchorAt as Date)).toBe('2026-11-05');
      expect(key(before.deadlineAt as Date)).toBe('2026-11-20');
      expect(before.daysLeft).toBe(3);
      expect(before).toEqual(computeGuaranteeWatchdog(withTrip('2026-11-05', '2026-11-17', null)));

      const after = computeGuaranteeWatchdog(withTrip('2026-11-05', '2026-11-23', trip));
      expect(after.status).toBe('violated');
      expect(after.daysLeft).toBe(-1);
      expect(after).toEqual(computeGuaranteeWatchdog(withTrip('2026-11-05', '2026-11-23', null)));
    });

    it('27. Sat after the Fri deadline without a wyjazd: daysLeft 0, still counting', () => {
      const r = computeGuaranteeWatchdog(withTrip('2026-11-05', '2026-11-21', null));
      expect(r.status).toBe('counting');
      // `workingDaysBetween` walking backwards over a weekend yields -0 (JSON 0).
      expect(Object.is(Math.abs(r.daysLeft ?? Number.NaN), 0)).toBe(true);
    });

    it('28. Tue deadline: 23:30 CET on it silences; Wed 00:30 CET (= Tue 23:30Z) counts', () => {
      // Anchor Mon 02.11 → deadline Tue 17.11; today Mon 16.11 → 1 left.
      const onDay = computeGuaranteeWatchdog(
        withTrip('2026-11-02', '2026-11-16', {
          status: 'zgloszony',
          departureAt: '2026-11-17T23:30:00+01:00',
        }),
      );
      expect(onDay.status).toBe('ok_active');

      const night = computeGuaranteeWatchdog(
        withTrip('2026-11-02', '2026-11-16', {
          status: 'zgloszony',
          departureAt: '2026-11-18T00:30:00+01:00',
        }),
      );
      expect(night.status).toBe('counting');
      expect(key(night.deadlineAt as Date)).toBe('2026-11-17');
      expect(night.daysLeft).toBe(1);
    });

    it('29. a holiday right after the deadline is still in time (Tue 10.11 → Wed 11.11), Thu 12.11 is not', () => {
      // Anchor Tue 27.10 → deadline Tue 10.11; Wed 11.11 Święto Niepodległości.
      const holiday = computeGuaranteeWatchdog(
        withTrip('2026-10-27', '2026-11-12', {
          status: 'zgloszony',
          departureAt: '2026-11-11T08:00:00+01:00',
        }),
      );
      expect(holiday.status).toBe('ok_active');

      const thursday = computeGuaranteeWatchdog(
        withTrip('2026-10-27', '2026-11-12', {
          status: 'gotowy',
          departureAt: '2026-11-12T08:00:00+01:00',
        }),
      );
      expect(thursday.status).toBe('violated');
      expect(key(thursday.deadlineAt as Date)).toBe('2026-11-10');
      expect(thursday.daysLeft).toBe(-1);
    });

    it('30. CEST: Wed 17.06 deadline — 23:30 CEST on it silences, Thu 01:30 CEST (= Wed 23:30Z) counts', () => {
      // Anchor Tue 02.06 → deadline Wed 17.06 (Boże Ciało 04.06); today Mon 15.06.
      const onDay = computeGuaranteeWatchdog(
        withTrip('2026-06-02', '2026-06-15', {
          status: 'zgloszony',
          departureAt: '2026-06-17T23:30:00+02:00',
        }),
      );
      expect(onDay.status).toBe('ok_active');

      const night = computeGuaranteeWatchdog(
        withTrip('2026-06-02', '2026-06-15', {
          status: 'zgloszony',
          departureAt: '2026-06-18T01:30:00+02:00',
        }),
      );
      expect(night.status).toBe('counting');
      expect(key(night.deadlineAt as Date)).toBe('2026-06-17');
      expect(night.daysLeft).toBe(2);
    });

    it('31. a first wyjazd (no zjechał yet) is never late — no anchor, no deadline', () => {
      const first = computeGuaranteeWatchdog(
        withTrip(
          null,
          '2026-11-17',
          { status: 'zgloszony', departureAt: '2026-12-23T08:00:00+01:00' },
        ),
      );
      expect(first.status).toBe('ok_active');
      expect(first.deadlineAt).toBeNull();
    });
  },
);

// ─── 9. Zone independence beyond the two production zones ─

describe('computeGuaranteeWatchdog — identical results under every process TZ', () => {
  const CASES = [
    ['2026-11-05', '2026-11-17', 'zgloszony', '2026-11-21T00:30:00+01:00'],
    ['2026-11-05', '2026-11-17', 'zgloszony', '2026-11-23T00:30:00+01:00'],
    ['2026-11-05', '2026-11-23', 'gotowy', '2026-11-22T23:30:00+01:00'],
    ['2026-11-05', '2026-11-23', 'gotowy', '2026-11-23T06:00:00+01:00'],
    ['2026-11-02', '2026-11-16', 'zgloszony', '2026-11-18T00:30:00+01:00'],
    ['2026-10-27', '2026-11-12', 'zgloszony', '2026-11-11T08:00:00+01:00'],
    ['2026-06-02', '2026-06-15', 'zgloszony', '2026-06-18T01:30:00+02:00'],
    ['2026-06-02', '2026-06-15', 'w_trasie', '2026-07-01T01:30:00+02:00'],
  ] as const;

  const snapshot = (): unknown =>
    CASES.map(([anchor, today, status, departureAt]) => {
      const r = computeGuaranteeWatchdog(withTrip(anchor, today, { status, departureAt }));
      return {
        status: r.status,
        deadlineAt: r.deadlineAt === null ? null : key(r.deadlineAt),
        daysLeft: r.daysLeft,
      };
    });

  it('32. UTC baseline = Warsaw = zones west and east of UTC', () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      const baseline = snapshot();
      expect(baseline).toEqual([
        { status: 'ok_active', deadlineAt: null, daysLeft: null },
        { status: 'counting', deadlineAt: '2026-11-20', daysLeft: 3 },
        { status: 'ok_active', deadlineAt: null, daysLeft: null },
        { status: 'violated', deadlineAt: '2026-11-20', daysLeft: -1 },
        { status: 'counting', deadlineAt: '2026-11-17', daysLeft: 1 },
        { status: 'ok_active', deadlineAt: null, daysLeft: null },
        { status: 'counting', deadlineAt: '2026-06-17', daysLeft: 2 },
        { status: 'ok_active', deadlineAt: null, daysLeft: null },
      ]);
      for (const tz of [
        'Europe/Warsaw',
        'America/New_York',
        'America/Sao_Paulo',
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

// ─── 10. Board row `lateDelegation` (docs/33 §4.3, docs/14 §22.11) ─

describe('GuaranteeComplianceItemSchema.lateDelegation', () => {
  const item = {
    vehicleId: '0b1f6a8e-3c2d-4e5f-8a9b-0c1d2e3f4a5b',
    plateNumber: 'WGM1234',
    sideNumber: '117',
    anchorAt: '2026-11-05',
    anchorSource: 'zjechal',
    deadlineAt: '2026-11-20',
    daysLeft: 3,
    state: 'counting',
    openEpisode: null,
  };
  const late = {
    id: '1c2e7b9f-4d3e-4f60-9bac-1d2e3f4a5b6c',
    status: 'zgloszony',
    departureDate: '2026-11-23',
  };

  it('33. accepts null and a zgloszony / gotowy wyjazd with a calendar date', () => {
    expect(GuaranteeComplianceItemSchema.safeParse({ ...item, lateDelegation: null }).success).toBe(true);
    expect(GuaranteeComplianceItemSchema.safeParse({ ...item, lateDelegation: late }).success).toBe(true);
    expect(
      GuaranteeComplianceItemSchema.safeParse({ ...item, lateDelegation: { ...late, status: 'gotowy' } }).success,
    ).toBe(true);
  });

  it('34. rejects w_trasie (always silences), an instant instead of a date, and a missing field', () => {
    for (const lateDelegation of [
      { ...late, status: 'w_trasie' },
      { ...late, departureDate: '2026-11-22T23:30:00.000Z' },
    ]) {
      expect(GuaranteeComplianceItemSchema.safeParse({ ...item, lateDelegation }).success).toBe(false);
    }
    expect(GuaranteeComplianceItemSchema.safeParse(item).success).toBe(false);
  });
});
