// Pure rules of the planner request surface (docs/29 §3.1, §13). The decision
// matrix of a TRANSFER is exercised end-to-end in
// `planner-transfers.service.spec.ts`; this file pins the 2026-11-17 additions
// (a `resignation` has no target, only its current planista files it) without
// any fake world.

import { PLANNER_TRANSFER_REASON_MAX } from '@magguarantee/shared';

import { makeAuthUser } from '../../common/testing/make-auth-user';
import {
  decisionRefusal,
  isCurrentPlanner,
  resignBlocker,
  resignationEndReason,
} from './planner-transfer.rules';

const admin = makeAuthUser('admin', { sub: 'admin' });
const lider = makeAuthUser('planista', { sub: 'lider-a', lider: true });
const otherLider = makeAuthUser('planista', { sub: 'lider-b', lider: true });
const planista = makeAuthUser('planista', { sub: 'p-old' });
const opiekun = makeAuthUser('opiekun', { sub: 'op-1' });

/** A resignation of p-old (led by lider-a): no target, he is the author. */
const resignation = {
  requestedById: 'p-old',
  toPlannerId: null,
  fromPlanner: { liderId: 'lider-a' },
};

describe('decisionRefusal — a resignation (no target)', () => {
  it('his lider and an admin decide it', () => {
    expect(decisionRefusal(lider, resignation)).toBeNull();
    expect(decisionRefusal(admin, resignation)).toBeNull();
  });

  it('the author (the planista himself) is not a decider — with or without the lider flag', () => {
    expect(decisionRefusal(planista, resignation)).toBe('not_decider');
    expect(decisionRefusal({ ...planista, lider: true }, resignation)).toBe('not_decider');
  });

  it('the lider of somebody else is not a decider; without a leader only an admin', () => {
    expect(decisionRefusal(otherLider, resignation)).toBe('not_decider');
    const leaderless = { ...resignation, fromPlanner: { liderId: null } };
    expect(decisionRefusal(lider, leaderless)).toBe('not_decider');
    expect(decisionRefusal(admin, leaderless)).toBeNull();
  });

  it('a lider whose flag was removed is not a decider (U10)', () => {
    expect(decisionRefusal({ ...lider, lider: false }, resignation)).toBe('not_decider');
  });

  it('never `target` — a null target matches nobody', () => {
    for (const viewer of [admin, lider, otherLider, planista, opiekun]) {
      expect(decisionRefusal(viewer, resignation)).not.toBe('target');
    }
  });

  it('a transfer keeps its rules: the lider who would receive it is `target`', () => {
    expect(
      decisionRefusal(lider, { requestedById: 'op-1', toPlannerId: 'lider-a', fromPlanner: { liderId: 'lider-a' } }),
    ).toBe('target');
  });
});

describe('isCurrentPlanner — who may ask to be taken off (user decision 1)', () => {
  it('only a planista who IS the vehicle planista', () => {
    expect(isCurrentPlanner(planista, { plannerId: 'p-old' })).toBe(true);
    const planistaLider = makeAuthUser('planista', { sub: 'p-old', lider: true });
    expect(isCurrentPlanner(planistaLider, { plannerId: 'p-old' })).toBe(true);
  });

  it.each([
    ['another planista', planista, { plannerId: 'p-new' }],
    ['his lider', lider, { plannerId: 'p-old' }],
    ['an admin', admin, { plannerId: 'p-old' }],
    ['an opiekun', opiekun, { plannerId: 'p-old' }],
    ['anyone on a vehicle without a planista', planista, { plannerId: null }],
  ])('not %s', (_l, viewer, vehicle) => {
    expect(isCurrentPlanner(viewer, vehicle)).toBe(false);
  });

  it('keys on the role too: a non-planista with a matching id is refused', () => {
    expect(isCurrentPlanner(makeAuthUser('opiekun', { sub: 'p-old' }), { plannerId: 'p-old' })).toBe(false);
  });
});

describe('resignBlocker — the server order: vehicle off (422) before pending (409)', () => {
  it.each([
    [true, false, null],
    [true, true, 'pending_request'],
    [false, false, 'vehicle_inactive'],
    [false, true, 'vehicle_inactive'],
  ] as const)('active=%s pending=%s → %s', (active, pending, expected) => {
    expect(resignBlocker({ active }, pending)).toBe(expected);
  });
});

describe('resignationEndReason — the planista words as the journal endReason', () => {
  it('trims', () => {
    expect(resignationEndReason('  Zmieniam zespół \n')).toBe('Zmieniam zespół');
  });

  it('keeps a reason of exactly the limit', () => {
    const r = 'x'.repeat(PLANNER_TRANSFER_REASON_MAX);
    expect(resignationEndReason(r)).toBe(r);
  });

  it('caps a longer one at the limit in CODE POINTS (char_length of the CHECK), never splitting a pair', () => {
    const emoji = '😀'; // 1 code point, 2 UTF-16 units
    const r = emoji.repeat(PLANNER_TRANSFER_REASON_MAX + 3);
    const out = resignationEndReason(r);
    expect(Array.from(out)).toHaveLength(PLANNER_TRANSFER_REASON_MAX);
    expect(out).toBe(emoji.repeat(PLANNER_TRANSFER_REASON_MAX));
  });

  it('does not leave trailing whitespace after the cut', () => {
    const r = `${'x'.repeat(PLANNER_TRANSFER_REASON_MAX - 1)} yyy`;
    expect(resignationEndReason(r)).toBe('x'.repeat(PLANNER_TRANSFER_REASON_MAX - 1));
  });
});
