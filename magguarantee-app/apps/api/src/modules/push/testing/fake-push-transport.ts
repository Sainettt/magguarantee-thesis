// Test double of the `PUSH_TRANSPORT` (docs/16 «Web Push»: no spec may reach a
// real push service). Records every call; the outcome of each call is scripted.
// Not a spec file and imports nothing from Jest: usable from any test helper.

import {
  PushDeliveryError,
  type PushSendOptions,
  type PushTarget,
  type PushTransport,
} from '../web-push.transport';

export interface RecordedPush {
  target: PushTarget;
  /** The payload as sent — parse it to assert on the texts. */
  payload: string;
  options: PushSendOptions;
}

/** `'ok'` — 2xx; a number — that HTTP status; `'network'` — no response. */
export type FakePushOutcome = 'ok' | number | 'network';

export class FakePushTransport implements PushTransport {
  readonly sent: RecordedPush[] = [];
  private readonly script: FakePushOutcome[] = [];

  /** Outcomes of the next calls, in order; afterwards every call succeeds. */
  willRespond(...outcomes: FakePushOutcome[]): this {
    this.script.push(...outcomes);
    return this;
  }

  async send(target: PushTarget, payload: string, options: PushSendOptions): Promise<void> {
    this.sent.push({ target, payload, options });
    const outcome = this.script.shift() ?? 'ok';
    if (outcome === 'ok') return;
    if (outcome === 'network') {
      throw new PushDeliveryError('Push service unreachable (ECONNRESET)', null);
    }
    throw new PushDeliveryError(`Push service returned HTTP ${outcome}`, outcome);
  }
}
