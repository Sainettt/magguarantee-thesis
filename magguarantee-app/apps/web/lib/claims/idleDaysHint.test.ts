// «Przewoźnik nie jeździł N dni» hint (ClaimModal, docs/14 §20.8, docs/31 §5.6).

import { describe, expect, it } from 'vitest';
import type { ClaimBoardIdleDays, ClaimStatus } from '@magguarantee/shared';

import {
  IDLE_HINT_MAX_DATES,
  idleApplyState,
  idleDateList,
  idleSaturdays,
  isClaimDecided,
  selectIdleDays,
} from './idleDaysHint';

// 2026-11-02 Mon … 2026-11-07 Sat, 2026-11-08 Sun.
const PREVIEW_IDLE: ClaimBoardIdleDays = {
  count: 3,
  dates: ['2026-11-02', '2026-11-03', '2026-11-07'],
  weekdayCount: 2,
  suggestedHours: 48,
};
const CLAIM_IDLE: ClaimBoardIdleDays = {
  count: 1,
  dates: ['2026-11-04'],
  weekdayCount: 1,
  suggestedHours: 24,
};

describe('selectIdleDays — source per mode', () => {
  it('editable fact block reads the live preview, not the claim', () => {
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: true,
        preview: { boardIdleDays: PREVIEW_IDLE },
        claim: { boardIdleDays: CLAIM_IDLE },
      }),
    ).toBe(PREVIEW_IDLE);
  });

  it('static fact block (view) reads the claim detail, not the preview', () => {
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: false,
        preview: { boardIdleDays: PREVIEW_IDLE },
        claim: { boardIdleDays: CLAIM_IDLE },
      }),
    ).toBe(CLAIM_IDLE);
  });

  it('editable without a preview yet hides — no fallback to the saved period', () => {
    for (const preview of [undefined, null, {}]) {
      expect(
        selectIdleDays({
          status: 'NA_WERYFIKACJI',
          factsEditable: true,
          preview,
          claim: { boardIdleDays: CLAIM_IDLE },
        }),
      ).toBeUndefined();
    }
  });

  it('awaiting authorization is not a decision — still shown', () => {
    expect(
      selectIdleDays({
        status: 'OCZEKUJE_NA_AUTORYZACJE',
        factsEditable: false,
        preview: null,
        claim: { boardIdleDays: CLAIM_IDLE },
      }),
    ).toBe(CLAIM_IDLE);
  });
});

describe('selectIdleDays — hidden', () => {
  it.each<ClaimStatus>(['ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA'])(
    'a decided wniosek (%s) is history, not a hint',
    (status) => {
      expect(isClaimDecided(status)).toBe(true);
      for (const factsEditable of [false, true]) {
        expect(
          selectIdleDays({
            status,
            factsEditable,
            preview: { boardIdleDays: PREVIEW_IDLE },
            claim: { boardIdleDays: CLAIM_IDLE },
          }),
        ).toBeUndefined();
      }
    },
  );

  it.each<ClaimStatus>(['NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE'])(
    '%s is not decided',
    (status) => {
      expect(isClaimDecided(status)).toBe(false);
    },
  );

  it('count 0 (an empty board included) hides', () => {
    const empty = { count: 0, dates: [], weekdayCount: 0, suggestedHours: 0 };
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: false,
        preview: null,
        claim: { boardIdleDays: empty },
      }),
    ).toBeUndefined();
  });

  it('null (cannot compute) and an absent key (carrier / non-staff) hide', () => {
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: false,
        preview: null,
        claim: { boardIdleDays: null },
      }),
    ).toBeUndefined();
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: false,
        preview: null,
        claim: {},
      }),
    ).toBeUndefined();
    expect(
      selectIdleDays({
        status: 'NA_WERYFIKACJI',
        factsEditable: true,
        preview: { boardIdleDays: null },
        claim: { boardIdleDays: CLAIM_IDLE },
      }),
    ).toBeUndefined();
  });
});

describe('idleDateList', () => {
  it('lists every day up to the cap, with weekday keys and «DD.MM»', () => {
    const { shown, more } = idleDateList(PREVIEW_IDLE.dates);
    expect(more).toBe(0);
    expect(shown).toEqual([
      { iso: '2026-11-02', weekday: 'mon', dayMonth: '02.11' },
      { iso: '2026-11-03', weekday: 'tue', dayMonth: '03.11' },
      { iso: '2026-11-07', weekday: 'sat', dayMonth: '07.11' },
    ]);
  });

  it('caps at 5 and counts the rest for «+n»', () => {
    const dates = [
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
      '2026-11-09',
    ];
    expect(IDLE_HINT_MAX_DATES).toBe(5);
    const { shown, more } = idleDateList(dates);
    expect(shown.map((d) => d.iso)).toEqual(dates.slice(0, 5));
    expect(more).toBe(2);
  });

  it('exactly 5 days — no «+n»', () => {
    const dates = [
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
    ];
    expect(idleDateList(dates).more).toBe(0);
    expect(idleDateList(dates).shown).toHaveLength(5);
  });

  it('sorts ascending (defensive — the api already does)', () => {
    const { shown } = idleDateList(['2026-11-07', '2026-10-31', '2026-11-02']);
    expect(shown.map((d) => d.iso)).toEqual([
      '2026-10-31',
      '2026-11-02',
      '2026-11-07',
    ]);
    expect(shown[0]?.weekday).toBe('sat');
  });

  it('does not mutate its input', () => {
    const dates = ['2026-11-07', '2026-11-02'];
    idleDateList(dates);
    expect(dates).toEqual(['2026-11-07', '2026-11-02']);
  });
});

describe('idleSaturdays', () => {
  it('picks only the Saturdays («DD.MM», ascending)', () => {
    expect(idleSaturdays(PREVIEW_IDLE.dates)).toEqual(['07.11']);
    expect(
      idleSaturdays(['2026-11-07', '2026-11-02', '2026-10-31']),
    ).toEqual(['31.10', '07.11']);
  });

  it('no Saturday → empty (line 3 not rendered)', () => {
    expect(idleSaturdays(['2026-11-02', '2026-11-03'])).toEqual([]);
  });

  it('a Sunday is never a Saturday', () => {
    expect(idleSaturdays(['2026-11-08'])).toEqual([]);
  });
});

describe('idleApplyState', () => {
  const editable = { editable: true, current: 0, dirty: false };

  it('offers the api suggestion — weekdayCount × 24 h from the api, not recounted', () => {
    // The api's numbers win even if `dates` would say otherwise.
    expect(
      idleApplyState({ weekdayCount: 2, suggestedHours: 48 }, editable),
    ).toEqual({ kind: 'apply', weekdays: 2, hours: 48, replaces: null });
  });

  it('no button outside edit (view / static fact block)', () => {
    expect(
      idleApplyState(
        { weekdayCount: 2, suggestedHours: 48 },
        { ...editable, editable: false },
      ),
    ).toEqual({ kind: 'none' });
  });

  it('Saturdays only (weekdayCount 0) → no button', () => {
    expect(
      idleApplyState({ weekdayCount: 0, suggestedHours: 0 }, editable),
    ).toEqual({ kind: 'none' });
  });

  it('an empty / 0 / non-finite field replaces nothing', () => {
    for (const current of [undefined, 0, Number.NaN]) {
      expect(
        idleApplyState(
          { weekdayCount: 1, suggestedHours: 24 },
          { ...editable, current },
        ),
      ).toEqual({ kind: 'apply', weekdays: 1, hours: 24, replaces: null });
    }
  });

  it('a different non-empty value is announced as replaced', () => {
    expect(
      idleApplyState(
        { weekdayCount: 2, suggestedHours: 48 },
        { ...editable, current: 12.5, dirty: true },
      ),
    ).toEqual({ kind: 'apply', weekdays: 2, hours: 48, replaces: 12.5 });
  });

  it('field equal to the suggestion → applied; unsaved while dirty', () => {
    expect(
      idleApplyState(
        { weekdayCount: 2, suggestedHours: 48 },
        { editable: true, current: 48, dirty: true },
      ),
    ).toEqual({ kind: 'applied', unsaved: true });
  });

  it('already saved with the suggested value → applied, no save note', () => {
    expect(
      idleApplyState(
        { weekdayCount: 2, suggestedHours: 48 },
        { editable: true, current: 48, dirty: false },
      ),
    ).toEqual({ kind: 'applied', unsaved: false });
  });

  it('a manual edit away from the suggestion restores the button', () => {
    expect(
      idleApplyState(
        { weekdayCount: 2, suggestedHours: 48 },
        { editable: true, current: 47, dirty: true },
      ),
    ).toEqual({ kind: 'apply', weekdays: 2, hours: 48, replaces: 47 });
  });
});
