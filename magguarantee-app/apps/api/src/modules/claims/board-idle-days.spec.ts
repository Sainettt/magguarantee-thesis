// Pure part of the `boardIdleDays` hint (docs/31 §5.6) — candidate filter,
// weeks to resolve live, wire summary. The service-level behaviour (limits
// source, gates, money untouched) is in `claims.service.board-idle-days.spec.ts`.

import type { BoardDay } from '@magguarantee/shared';

import {
  BOARD_IDLE_HOURS_PER_DAY,
  idleCandidateDates,
  summarizeBoardIdleDays,
  weeksMissingFromSnapshot,
} from './board-idle-days';

const idle = (date: string): BoardDay => ({ date, state: 'idle', km: null });
const drove = (date: string, km: number | null): BoardDay => ({ date, state: 'drove', km });

describe('idleCandidateDates', () => {
  it('keeps idle rows inside the inclusive period, ascending and de-duplicated', () => {
    const out = idleCandidateDates(
      [
        idle('2026-11-05'),
        idle('2026-11-02'),
        idle('2026-11-05'),
        idle('2026-10-30'), // before dateStart
        idle('2026-11-16'), // after dateEnd
      ],
      '2026-11-02',
      '2026-11-13',
    );

    expect(out).toEqual(['2026-11-02', '2026-11-05']);
  });

  it('drops drove rows (km 0 and km null included), Sundays and invalid dates', () => {
    const out = idleCandidateDates(
      [
        drove('2026-11-03', 0),
        drove('2026-11-04', null),
        idle('2026-11-08'), // Sunday
        idle('2026-11-31'), // no such day
        idle('2026-11-07'), // Saturday — still a candidate (limits decide)
      ],
      '2026-11-01',
      '2026-11-30',
    );

    expect(out).toEqual(['2026-11-07']);
  });
});

describe('weeksMissingFromSnapshot', () => {
  it('returns the distinct ISO weeks the snapshot lacks, ascending across a year boundary', () => {
    const out = weeksMissingFromSnapshot(
      ['2027-01-04', '2026-12-28', '2026-12-29', '2026-12-21'],
      { '2026-W52': { kmPerDay: 540, ratePerKm: 0.5 } },
    );

    // 21.12.2026 is W52 (frozen); 28–29.12.2026 are 2026-W53; 04.01.2027 is 2027-W01.
    expect(out).toEqual([
      { isoYear: 2026, isoWeek: 53 },
      { isoYear: 2027, isoWeek: 1 },
    ]);
  });

  it('is empty when the snapshot covers every week', () => {
    expect(
      weeksMissingFromSnapshot(['2026-11-02', '2026-11-07'], {
        '2026-W45': { kmPerDay: 540, ratePerKm: 0.5 },
      }),
    ).toEqual([]);
  });
});

describe('summarizeBoardIdleDays', () => {
  it('keeps only guarantee days; weekdays × 24 h, a Saturday listed but not suggested', () => {
    const out = summarizeBoardIdleDays(
      ['2026-11-02', '2026-11-06', '2026-11-07', '2026-11-11'],
      new Map([
        ['2026-11-02', true],
        ['2026-11-06', true],
        ['2026-11-07', true], // credited Saturday
        ['2026-11-11', false], // EU ban
      ]),
    );

    expect(out).toEqual({
      count: 3,
      dates: ['2026-11-02', '2026-11-06', '2026-11-07'],
      weekdayCount: 2,
      suggestedHours: 2 * BOARD_IDLE_HOURS_PER_DAY,
    });
  });

  it('a date missing from the guarantee map is not a guarantee day', () => {
    expect(summarizeBoardIdleDays(['2026-11-02'], new Map())).toEqual({
      count: 0,
      dates: [],
      weekdayCount: 0,
      suggestedHours: 0,
    });
  });

  it('only Saturdays ⇒ count > 0 but nothing to prefill', () => {
    expect(
      summarizeBoardIdleDays(['2026-11-07'], new Map([['2026-11-07', true]])),
    ).toEqual({ count: 1, dates: ['2026-11-07'], weekdayCount: 0, suggestedHours: 0 });
  });
});
