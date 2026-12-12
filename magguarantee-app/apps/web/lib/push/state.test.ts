// docs/14 §24.3 — the state table S0…S16 and the pill status (§24.8 R12).

import { describe, expect, it } from 'vitest';

import {
  INITIAL_PUSH_SNAPSHOT,
  isOnState,
  pushStateOf,
  pushStatusOf,
  type PushStateId,
  type PushStateInput,
} from './state';

/** Ready, supported, probed, permission `default`, no subscription, nothing pending → S4. */
const BASE: PushStateInput = {
  ...INITIAL_PUSH_SNAPSHOT,
  canSubscribe: true,
  config: 'enabled',
  support: 'supported',
  probed: true,
};

const ON: PushStateInput = { ...BASE, permission: 'granted', subscribed: true };

function state(patch: Partial<PushStateInput>): PushStateId {
  return pushStateOf({ ...BASE, ...patch });
}

describe('pushStateOf — §24.3', () => {
  const rows: Array<[string, Partial<PushStateInput>, PushStateId]> = [
    // Hidden / determining
    ['S0: no push.subscribe (admin, other roles, revoked) — before anything else', { canSubscribe: false, config: 'pending', support: 'pending' }, 'S0'],
    ['S0 beats a subscription in this browser', { ...ON, canSubscribe: false }, 'S0'],
    ['S2: config in flight', { config: 'pending' }, 'S2'],
    ['S1: config enabled:false (no VAPID)', { config: 'disabled' }, 'S1'],
    ['S1: config failed', { config: 'error' }, 'S1'],
    ['S2: support not detected yet (server render)', { support: 'pending', probed: false }, 'S2'],
    ['S3: unsupported', { support: 'unsupported', probed: false }, 'S3'],
    ['S3 does not wait for a probe', { support: 'unsupported', probed: false, permission: 'denied' }, 'S3'],
    ['S2: worker registration / getSubscription pending', { probed: false }, 'S2'],
    // Off
    ['S4: permission default, no subscription', {}, 'S4'],
    ['S5: permission granted, no subscription', { permission: 'granted' }, 'S5'],
    ['S6: the browser recorded no answer', { action: { kind: 'dismissed' } }, 'S6'],
    ['S7: blocked', { permission: 'denied' }, 'S7'],
    ['S7: blocked even with a leftover subscription', { permission: 'denied', subscribed: true }, 'S7'],
    ['S7 beats a stale «dismissed» note', { permission: 'denied', action: { kind: 'dismissed' } }, 'S7'],
    ['S7 beats a failure (blocked in the browser dialog)', { permission: 'denied', action: { kind: 'enableFailed', reason: 'browser' } }, 'S7'],
    ['S8: enabling', { action: { kind: 'enabling' } }, 'S8'],
    ['S8 while the dialog is up, whatever the permission reads', { action: { kind: 'enabling' }, permission: 'denied' }, 'S8'],
    ['S9a: subscribe() threw', { permission: 'granted', action: { kind: 'enableFailed', reason: 'browser' } }, 'S9'],
    ['S9b: POST failed', { permission: 'granted', action: { kind: 'enableFailed', reason: 'save' } }, 'S9'],
    ['S9c: host not on the list', { permission: 'granted', action: { kind: 'enableFailed', reason: 'serviceNotSupported' } }, 'S9'],
    ['a subscription without permission is not «on»', { subscribed: true, permission: 'default' }, 'S4'],
    // On
    ['S10: subscribed + granted', ON, 'S10'],
    ['S10: a stale enable failure does not hide «on» (another tab enabled)', { ...ON, action: { kind: 'enableFailed', reason: 'save' } }, 'S10'],
    ['S10 + errors.disable: «Wyłącz» failed', { ...ON, action: { kind: 'disableFailed' } }, 'S10'],
    ['S11: disabling', { ...ON, action: { kind: 'disabling' } }, 'S11'],
    ['S10: test request in flight', { ...ON, test: { kind: 'sending' } }, 'S10'],
    ['S12: test queued, waiting', { ...ON, test: { kind: 'waiting' } }, 'S12'],
    ['S13a: test arrived', { ...ON, test: { kind: 'received' } }, 'S13a'],
    ['S13b: no signal in 30 s', { ...ON, test: { kind: 'timeout' } }, 'S13b'],
    ['S14: queued 0, relink did not help', { ...ON, test: { kind: 'relinkFailed' } }, 'S14'],
    ['S15: 429', { ...ON, test: { kind: 'rateLimited', until: 60_000 } }, 'S15'],
    ['S10 + test.failed', { ...ON, test: { kind: 'failed' } }, 'S10'],
    ['S10: reconnecting', { ...ON, test: { kind: 'reconnecting' } }, 'S10'],
    ['S10 + test.reconnected', { ...ON, test: { kind: 'reconnected' } }, 'S10'],
    // Not configured after «enabled»
    ['S16: a click hit 404 PUSH_NOT_CONFIGURED', { unavailable: true }, 'S16'],
    ['S16 stays while the refetched config says disabled (until the panel closes)', { unavailable: true, config: 'disabled' }, 'S16'],
    ['S16 beats «on»', { ...ON, unavailable: true }, 'S16'],
  ];

  it.each(rows)('%s', (_label, patch, expected) => {
    expect(state(patch)).toBe(expected);
  });
});

describe('pushStatusOf — the pill (§24.3 last paragraph)', () => {
  it.each([
    ['S0', null],
    ['S1', null],
    ['S2', null],
    ['S3', 'unsupported'],
    ['S4', 'off'],
    ['S5', 'off'],
    ['S6', 'off'],
    ['S7', 'blocked'],
    ['S8', 'off'],
    ['S9', 'off'],
    ['S10', 'on'],
    ['S11', 'on'],
    ['S12', 'on'],
    ['S13a', 'on'],
    ['S13b', 'on'],
    ['S14', 'on'],
    ['S15', 'on'],
    ['S16', 'unsupported'],
  ] as const)('%s → %s', (id, status) => {
    expect(pushStatusOf(id)).toBe(status);
    expect(isOnState(id)).toBe(status === 'on');
  });
});

describe('INITIAL_PUSH_SNAPSHOT', () => {
  it('renders nothing for a user with the right (S2 until detection ran)', () => {
    expect(pushStateOf({ ...INITIAL_PUSH_SNAPSHOT, canSubscribe: true, config: 'enabled' })).toBe('S2');
  });

  it('is frozen (shared across renders)', () => {
    expect(Object.isFrozen(INITIAL_PUSH_SNAPSHOT)).toBe(true);
  });
});
