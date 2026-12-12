// docs/33 stage 5a / docs/14 §22.1–§22.3 — the wyjazd label rules per
// audience: which chips and card rows each reader gets, the «Przywróć»
// visibility, the history steps. The carrier must never see «Po terminie
// przerwy» or a GPS device number (decision 17, U6) — checked both on the
// scrubbed carrier payload AND on a full payload rendered in carrier mode
// (the second layer, in case the api ever sent more).

import { describe, expect, it } from 'vitest';

import {
  makeDelegation,
  makeDepartedInternal,
  scrubForCarrier,
} from './delegationDto.fixture';
import {
  autoCancelHint,
  delegationFlagKinds,
  delegationHistorySteps,
  gpsStripNumber,
  guaranteeNoticeKinds,
  isAutoCancelled,
  isRestorableAutoCancel,
  noticeHoursOf,
  pastBreakNoticeVariant,
  showRestoreAction,
} from './delegationFlags';

const ADMIN = { id: '88888888-8888-4888-8888-888888888888', login: 'admin', name: 'Anna Admin' };

const autoCancelled = makeDelegation({
  status: 'anulowany',
  cancelReason: 'auto_stale',
  cancelledAt: '2026-11-07T05:55:00.000Z',
});

describe('delegationFlagKinds — chips per audience (§22.1)', () => {
  it('a plain zgloszony wyjazd has no chips', () => {
    expect(delegationFlagKinds(makeDelegation(), 'internal')).toEqual([]);
    expect(delegationFlagKinds(makeDelegation())).toEqual([]);
  });

  it('keeps the documented order «< 48 h» → «Bez GPS» → «Po terminie przerwy»', () => {
    const d = makeDepartedInternal({
      lateNotice: true,
      hasGpsAtDeparture: false,
      gpsDeviceNumberAtDeparture: null,
    });
    expect(delegationFlagKinds(d, 'internal')).toEqual([
      'lateNotice',
      'noGps',
      'pastBreak',
    ]);
  });

  it('«Po terminie przerwy» is internal only — never in carrier mode', () => {
    const full = makeDepartedInternal();
    expect(delegationFlagKinds(full, 'internal')).toContain('pastBreak');
    // carrier mode on a FULL payload (second layer) …
    expect(delegationFlagKinds(full, 'carrier')).not.toContain('pastBreak');
    // … the default audience is the carrier one …
    expect(delegationFlagKinds(full)).not.toContain('pastBreak');
    // … and the carrier payload has no flag to begin with.
    expect(delegationFlagKinds(scrubForCarrier(full), 'internal')).not.toContain(
      'pastBreak',
    );
  });

  it('«Po terminie przerwy» needs the ready-made flag and a departed status', () => {
    expect(
      delegationFlagKinds(makeDepartedInternal({ pastBreakDeadline: false }), 'internal'),
    ).not.toContain('pastBreak');
    expect(
      delegationFlagKinds(makeDepartedInternal({ pastBreakDeadline: null }), 'internal'),
    ).not.toContain('pastBreak');
    expect(
      delegationFlagKinds(
        makeDepartedInternal({ status: 'gotowy', pastBreakDeadline: true }),
        'internal',
      ),
    ).not.toContain('pastBreak');
  });

  it('«< 48 h» shows to the carrier too, on every status but anulowany', () => {
    for (const status of ['zgloszony', 'gotowy', 'w_trasie', 'zjechal'] as const) {
      const d = makeDelegation({ status, lateNotice: true, hasGpsAtDeparture: true });
      expect(delegationFlagKinds(d, 'carrier')).toEqual(['lateNotice']);
    }
  });

  it('«Bez GPS» only from w_trasie on — hasGpsAtDeparture is false before', () => {
    for (const status of ['zgloszony', 'gotowy'] as const) {
      expect(
        delegationFlagKinds(makeDelegation({ status, hasGpsAtDeparture: false }), 'carrier'),
      ).toEqual([]);
    }
    for (const status of ['w_trasie', 'zjechal'] as const) {
      expect(
        delegationFlagKinds(makeDelegation({ status, hasGpsAtDeparture: false }), 'carrier'),
      ).toEqual(['noGps']);
      expect(
        delegationFlagKinds(makeDelegation({ status, hasGpsAtDeparture: true }), 'carrier'),
      ).toEqual([]);
    }
  });

  it('«Przywrócony» only while zgloszony', () => {
    const restoredAt = '2026-11-07T09:00:00.000Z';
    expect(
      delegationFlagKinds(makeDelegation({ restoredAt, restoredBy: ADMIN }), 'carrier'),
    ).toEqual(['restored']);
    expect(
      delegationFlagKinds(
        makeDelegation({ status: 'gotowy', restoredAt, restoredBy: ADMIN }),
        'internal',
      ),
    ).toEqual([]);
  });

  it('«Powrót opóźniony» (docs/42 §27.6) — first in the carrier order', () => {
    const d = makeDelegation({
      status: 'w_trasie',
      returnOverdue: true,
      lateNotice: true,
      hasGpsAtDeparture: false,
    });
    expect(delegationFlagKinds(d, 'carrier')).toEqual(['returnOverdue', 'lateNotice', 'noGps']);
  });

  it('«Powrót opóźniony» never for an internal reader, nor for an omitted audience', () => {
    // The api sends the flag to every role; internal panels stay as they were.
    const d = makeDepartedInternal({
      status: 'w_trasie',
      returnOverdue: true,
      lateNotice: true,
      hasGpsAtDeparture: false,
    });
    expect(delegationFlagKinds(d, 'internal')).toEqual(['lateNotice', 'noGps', 'pastBreak']);
    // The shared tables / card pass an omitted audience through as `undefined`:
    // the carrier rules (no «Po terminie przerwy»), but not the carrier-only chip.
    expect(delegationFlagKinds(d)).toEqual(['lateNotice', 'noGps']);
    expect(delegationFlagKinds(d, undefined)).not.toContain('returnOverdue');
  });

  it('«Powrót opóźniony» only on w_trasie with the api flag — the web compares no dates', () => {
    for (const status of ['zgloszony', 'gotowy', 'zjechal', 'anulowany'] as const) {
      expect(
        delegationFlagKinds(
          makeDelegation({ status, returnOverdue: true, hasGpsAtDeparture: true }),
          'carrier',
        ),
      ).not.toContain('returnOverdue');
    }
    for (const returnOverdue of [false, undefined]) {
      expect(
        delegationFlagKinds(
          makeDelegation({
            status: 'w_trasie',
            returnOverdue,
            hasGpsAtDeparture: true,
            // A planned return long past: still no chip without the api flag.
            plannedReturnAt: '2020-01-01',
          }),
          'carrier',
        ),
      ).toEqual([]);
    }
  });

  it('the card block keeps its rows — no «Powrót opóźniony» row (§22.2 unchanged)', () => {
    const d = makeDelegation({ status: 'w_trasie', returnOverdue: true, hasGpsAtDeparture: true });
    expect(guaranteeNoticeKinds(d, 'carrier')).toEqual([]);
    expect(guaranteeNoticeKinds(d, 'internal')).toEqual([]);
  });

  it('no chips at all on a cancelled wyjazd (U5)', () => {
    const d = makeDepartedInternal({
      status: 'anulowany',
      lateNotice: true,
      hasGpsAtDeparture: false,
      restoredAt: '2026-11-07T09:00:00.000Z',
    });
    expect(delegationFlagKinds(d, 'internal')).toEqual([]);
    expect(delegationFlagKinds(autoCancelled, 'internal')).toEqual([]);
  });
});

describe('isAutoCancelled — the U1 badge variant', () => {
  it('only anulowany + auto_stale', () => {
    expect(isAutoCancelled(autoCancelled)).toBe(true);
    expect(isAutoCancelled({ status: 'anulowany', cancelReason: 'manual' })).toBe(false);
    // restored rows keep cancelReason = auto_stale (decision 18) — not a badge.
    expect(isAutoCancelled({ status: 'zgloszony', cancelReason: 'auto_stale' })).toBe(false);
  });
});

describe('guaranteeNoticeKinds — the «Gwarancja i terminy» rows (§22.2)', () => {
  it('no rows → no block', () => {
    expect(guaranteeNoticeKinds(makeDelegation(), 'internal')).toEqual([]);
  });

  it('auto-cancel row for everyone', () => {
    expect(guaranteeNoticeKinds(autoCancelled, 'carrier')).toEqual(['autoCancelled']);
    expect(guaranteeNoticeKinds(autoCancelled, 'internal')).toEqual(['autoCancelled']);
  });

  it('the restored row stays on any status (history)', () => {
    const d = makeDelegation({
      status: 'zjechal',
      restoredAt: '2026-11-07T09:00:00.000Z',
      restoredBy: ADMIN,
      hasGpsAtDeparture: true,
    });
    expect(guaranteeNoticeKinds(d, 'carrier')).toEqual(['restored']);
  });

  it('the break row is internal only', () => {
    const full = makeDepartedInternal({ lateNotice: true });
    expect(guaranteeNoticeKinds(full, 'internal')).toEqual(['lateNotice', 'pastBreak']);
    expect(guaranteeNoticeKinds(full, 'carrier')).toEqual(['lateNotice']);
    expect(guaranteeNoticeKinds(scrubForCarrier(full), 'carrier')).toEqual(['lateNotice']);
  });

  it('picks the planned-late or the actual-late sentence', () => {
    expect(pastBreakNoticeVariant({ plannedPastBreakDeadline: true })).toBe('planLate');
    expect(pastBreakNoticeVariant({ plannedPastBreakDeadline: false })).toBe('planOk');
    expect(pastBreakNoticeVariant({ plannedPastBreakDeadline: null })).toBe('planOk');
  });
});

describe('gpsStripNumber — «GPS {number}» in the card', () => {
  it('internal readers see the departure snapshot', () => {
    expect(gpsStripNumber(makeDepartedInternal(), 'internal')).toBe('GPS-0042');
  });

  it('the carrier never sees a device number', () => {
    expect(gpsStripNumber(makeDepartedInternal(), 'carrier')).toBeNull();
    expect(gpsStripNumber(scrubForCarrier(makeDepartedInternal()), 'internal')).toBeNull();
  });

  it('no snapshot → nothing (the chip already says it)', () => {
    expect(
      gpsStripNumber(makeDepartedInternal({ gpsDeviceNumberAtDeparture: null }), 'internal'),
    ).toBeNull();
    expect(
      gpsStripNumber(makeDepartedInternal({ gpsDeviceNumberAtDeparture: '  ' }), 'internal'),
    ).toBeNull();
  });
});

describe('«Przywróć» visibility (§22.3, U8)', () => {
  it('admin with delegations.restore on an auto-cancelled, never-restored wyjazd', () => {
    expect(isRestorableAutoCancel(autoCancelled)).toBe(true);
    expect(showRestoreAction(autoCancelled, true)).toBe(true);
  });

  it('never without the permission', () => {
    expect(showRestoreAction(autoCancelled, false)).toBe(false);
  });

  it('never on a manual cancel, an active wyjazd or an already restored one', () => {
    const manual = makeDelegation({
      status: 'anulowany',
      cancelReason: 'manual',
      cancelledAt: '2026-11-07T05:55:00.000Z',
    });
    expect(showRestoreAction(manual, true)).toBe(false);
    expect(showRestoreAction(makeDelegation(), true)).toBe(false);
    const restored = makeDelegation({
      cancelReason: 'auto_stale',
      cancelledAt: '2026-11-07T05:55:00.000Z',
      restoredAt: '2026-11-07T09:00:00.000Z',
      restoredBy: ADMIN,
    });
    expect(showRestoreAction(restored, true)).toBe(false);
    expect(
      showRestoreAction({ ...autoCancelled, restoredAt: '2026-11-07T09:00:00.000Z' }, true),
    ).toBe(false);
  });

  it('the auto-cancel follow-up line: carrier → opiekun, admin → restore hint, others none', () => {
    expect(autoCancelHint(autoCancelled, 'carrier', false)).toBe('carrier');
    expect(autoCancelHint(autoCancelled, 'internal', true)).toBe('admin');
    expect(autoCancelHint(autoCancelled, 'internal', false)).toBeNull();
    expect(autoCancelHint(makeDelegation(), 'carrier', false)).toBeNull();
  });
});

describe('noticeHoursOf — {notice}', () => {
  it('floors whole hours between report and departure', () => {
    expect(
      noticeHoursOf({
        reportedAt: '2026-11-05T07:00:00.000Z',
        departureAt: '2026-11-06T06:59:00.000Z',
      }),
    ).toBe(23);
  });

  it('is never negative', () => {
    expect(
      noticeHoursOf({
        reportedAt: '2026-11-05T07:00:00.000Z',
        departureAt: '2026-11-05T06:00:00.000Z',
      }),
    ).toBe(0);
  });
});

describe('delegationHistorySteps — «Historia statusu» (§22.2, U13)', () => {
  it('an active wyjazd: done steps then the pending lifecycle', () => {
    const steps = delegationHistorySteps(makeDelegation());
    expect(steps.map((s) => [s.kind, s.tone])).toEqual([
      ['registered', 'success'],
      ['readied', 'pending'],
      ['confirmedInTransit', 'pending'],
    ]);
  });

  it('an auto-cancelled wyjazd: the System cancel step, no pending steps', () => {
    const steps = delegationHistorySteps(autoCancelled);
    expect(steps.map((s) => s.kind)).toEqual(['registered', 'cancelledAuto']);
    expect(steps[1]).toMatchObject({ actor: 'system', tone: 'danger' });
  });

  it('a manual cancel names the person, or nobody for old rows', () => {
    const who = { id: ADMIN.id, login: 'trans', name: 'Trans' };
    const manual = makeDelegation({
      status: 'anulowany',
      cancelReason: 'manual',
      cancelledAt: '2026-11-03T10:00:00.000Z',
      cancelledBy: who,
    });
    const steps = delegationHistorySteps(manual);
    expect(steps.map((s) => s.kind)).toEqual(['registered', 'cancelledManual']);
    expect(steps[1]?.actor).toEqual(who);
    expect(
      delegationHistorySteps({ ...manual, cancelledBy: null })[1]?.actor,
    ).toBeNull();
  });

  it('a restored wyjazd keeps the cancel as history, then the pending steps', () => {
    const restored = makeDelegation({
      cancelReason: 'auto_stale',
      cancelledAt: '2026-11-07T05:55:00.000Z',
      restoredAt: '2026-11-07T09:00:00.000Z',
      restoredBy: ADMIN,
    });
    const steps = delegationHistorySteps(restored);
    expect(steps.map((s) => [s.kind, s.tone])).toEqual([
      ['registered', 'success'],
      ['cancelledAuto', 'danger'],
      ['restored', 'info'],
      ['readied', 'pending'],
      ['confirmedInTransit', 'pending'],
    ]);
    expect(steps[2]?.actor).toEqual(ADMIN);
  });

  it('orders the events by time', () => {
    const d = makeDelegation({
      status: 'anulowany',
      readyAt: '2026-11-04T10:00:00.000Z',
      readyBy: ADMIN,
      cancelReason: 'manual',
      cancelledAt: '2026-11-03T10:00:00.000Z',
    });
    expect(delegationHistorySteps(d).map((s) => s.kind)).toEqual([
      'registered',
      'cancelledManual',
      'readied',
    ]);
  });
});
