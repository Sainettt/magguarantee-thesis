// «Powiadomienia w przeglądarce» — which of the states S0…S16 of docs/14 §24.3
// the header bell is in, and the status its pill reads out. Pure: the inputs
// are the permission, the push config query and the controller snapshot
// (`pushController.ts`); unit-tested on the §24.3 table (`state.test.ts`).

/** `Notification.permission`. */
export type PushPermission = 'default' | 'granted' | 'denied';

/** `GET /push/config`: in flight, failed, `enabled:false`, `enabled:true`. */
export type PushConfigState = 'pending' | 'error' | 'disabled' | 'enabled';

/** Feature detection runs on the client only: `pending` during SSR / before the first effect. */
export type PushSupport = 'pending' | 'unsupported' | 'supported';

/** Why «Włącz» did not end in «Włączone» (S9 a / b / c). */
export type EnableFailure = 'browser' | 'save' | 'serviceNotSupported';

/** The last «Włącz» / «Wyłącz» and its result, until the next click or the panel closes. */
export type PushAction =
  | { kind: 'idle' }
  | { kind: 'enabling' } // S8
  | { kind: 'dismissed' } // S6 — the browser recorded no answer
  | { kind: 'enableFailed'; reason: EnableFailure } // S9
  | { kind: 'disabling' } // S11
  | { kind: 'disableFailed' }; // S10 + `errors.disable`

/** «Wyślij test» / «Połącz ponownie» and their result (§24.5). */
export type PushTest =
  | { kind: 'idle' }
  | { kind: 'sending' } // `POST /push/test` in flight (S10, button busy)
  | { kind: 'waiting' } // S12 — queued, waiting for the worker's signal
  | { kind: 'received' } // S13a
  | { kind: 'timeout' } // S13b
  | { kind: 'relinkFailed' } // S14 — `queued: 0` and the silent relink did not help
  | { kind: 'rateLimited'; until: number } // S15 — the button is off until `until` (ms)
  | { kind: 'failed' } // S10 + `test.failed`
  | { kind: 'reconnecting' } // «Połącz ponownie» in flight
  | { kind: 'reconnected' }; // S10 + `test.reconnected`

/** What the browser side knows — the controller's snapshot. */
export interface PushSnapshot {
  support: PushSupport;
  /** The worker is registered and the subscription + permission were read. */
  probed: boolean;
  permission: PushPermission;
  /** This browser holds a push subscription. */
  subscribed: boolean;
  action: PushAction;
  test: PushTest;
  /** S16 — a click hit `404 PUSH_NOT_CONFIGURED`; latched until the panel closes. */
  unavailable: boolean;
}

export interface PushStateInput extends PushSnapshot {
  /** `/auth/me` resolved and the user holds `push.subscribe`. */
  canSubscribe: boolean;
  config: PushConfigState;
}

export type PushStateId =
  | 'S0'
  | 'S1'
  | 'S2'
  | 'S3'
  | 'S4'
  | 'S5'
  | 'S6'
  | 'S7'
  | 'S8'
  | 'S9'
  | 'S10'
  | 'S11'
  | 'S12'
  | 'S13a'
  | 'S13b'
  | 'S14'
  | 'S15'
  | 'S16';

/** The pill's `{status}` (§24.6 `trigger.label`, §24.3 last paragraph). */
export type PushStatus = 'on' | 'off' | 'blocked' | 'unsupported';

export const INITIAL_PUSH_SNAPSHOT: PushSnapshot = Object.freeze({
  support: 'pending',
  probed: false,
  permission: 'default',
  subscribed: false,
  action: Object.freeze({ kind: 'idle' }),
  test: Object.freeze({ kind: 'idle' }),
  unavailable: false,
}) as PushSnapshot;

function onState(test: PushTest): PushStateId {
  switch (test.kind) {
    case 'waiting':
      return 'S12';
    case 'received':
      return 'S13a';
    case 'timeout':
      return 'S13b';
    case 'relinkFailed':
      return 'S14';
    case 'rateLimited':
      return 'S15';
    default:
      // idle, sending, failed, reconnecting, reconnected — «Włączone» with a
      // busy button or a result line under it.
      return 'S10';
  }
}

/**
 * The §24.3 state. Order: the right (S0, no requests at all) → a click that
 * hit «not configured» (S16, until the panel closes) → config (S2 / S1) →
 * support (S3) → the probe (S2) → an action in flight (S8 / S11) → blocked
 * (S7) → subscribed with permission (S10…S15) → off (S6 / S9 / S5 / S4).
 */
export function pushStateOf(input: PushStateInput): PushStateId {
  if (!input.canSubscribe) return 'S0';
  if (input.unavailable) return 'S16';
  if (input.config === 'pending') return 'S2';
  if (input.config !== 'enabled') return 'S1';
  if (input.support === 'pending') return 'S2';
  if (input.support === 'unsupported') return 'S3';
  if (!input.probed) return 'S2';
  if (input.action.kind === 'enabling') return 'S8';
  if (input.action.kind === 'disabling') return 'S11';
  if (input.permission === 'denied') return 'S7';
  if (input.subscribed && input.permission === 'granted') return onState(input.test);
  if (input.action.kind === 'dismissed') return 'S6';
  if (input.action.kind === 'enableFailed') return 'S9';
  return input.permission === 'granted' ? 'S5' : 'S4';
}

/** The pill's status; `null` — nothing renders (S0, S1, S2). */
export function pushStatusOf(state: PushStateId): PushStatus | null {
  switch (state) {
    case 'S0':
    case 'S1':
    case 'S2':
      return null;
    case 'S3':
    case 'S16':
      return 'unsupported';
    case 'S7':
      return 'blocked';
    case 'S4':
    case 'S5':
    case 'S6':
    case 'S8':
    case 'S9':
      return 'off';
    default:
      return 'on';
  }
}

/** S10…S15: the badge reads «Włączone». */
export function isOnState(state: PushStateId): boolean {
  return pushStatusOf(state) === 'on';
}
