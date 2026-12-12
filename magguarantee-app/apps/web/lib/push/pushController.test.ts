// docs/35 stage 6, docs/14 §24.8 — the push controller through fake I/O: the
// session rule and the shared-PC guard (decision 38, §6), «Włącz» with its
// rollback (R4, S9), S16, «Wyłącz» (R8), the test with its 30 s wait, S14
// relink and the 429 window (R7), «Połącz ponownie», the live permission (R6).

import { PUSH_NOT_CONFIGURED, type SupportedLocale } from '@magguarantee/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { ApiResponseError } from '@/lib/api/client';
import { PushRateLimitedError } from '@/lib/api/push';

import {
  PUSH_TEST_RATE_LIMIT_FALLBACK_MS,
  PUSH_TEST_RECEIVED_MESSAGE,
  PUSH_TEST_TIMEOUT_MS,
  createPushController,
  pushApiErrorKind,
  subscribeBodyOf,
  type PushBrowser,
  type PushBrowserRegistration,
  type PushBrowserSubscription,
  type PushContext,
  type PushController,
  type PushServer,
  type PushTimers,
} from './pushController';
import { pushStateOf, type PushPermission, type PushStateId } from './state';

const KEY = 'BPublicVapidKeyBase64Url';
const P256DH = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const AUTH = 'tBHItJI5svbpez7KI4CCXg';

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await new Promise<void>((r) => setImmediate(r));
}

class FakeClock {
  now = 0;
  private seq = 0;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();
  readonly timers: PushTimers = {
    setTimeout: (fn, ms) => {
      this.seq += 1;
      this.tasks.set(this.seq, { at: this.now + ms, fn });
      return this.seq;
    },
    clearTimeout: (handle) => {
      this.tasks.delete(handle as number);
    },
  };

  get pending(): number {
    return this.tasks.size;
  }

  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await settle();
      let nextId: number | null = null;
      let next: { at: number; fn: () => void } | null = null;
      for (const [id, task] of this.tasks) {
        if (task.at <= end && (next === null || task.at < next.at)) {
          nextId = id;
          next = task;
        }
      }
      if (next === null || nextId === null) break;
      this.tasks.delete(nextId);
      this.now = next.at;
      next.fn();
    }
    this.now = end;
    await settle();
  }
}

let endpointSeq = 0;

class FakeSubscription implements PushBrowserSubscription {
  readonly endpoint: string;
  unsubscribeResult: boolean | 'throw' = true;
  constructor(private readonly browser: FakeBrowser) {
    endpointSeq += 1;
    this.endpoint = `https://fcm.googleapis.com/fcm/send/sub-${endpointSeq}`;
  }
  toJSON() {
    return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } };
  }
  unsubscribe(): Promise<boolean> {
    this.browser.calls.push(`unsubscribe:${this.endpoint}`);
    if (this.unsubscribeResult === 'throw') return Promise.reject(new Error('boom'));
    if (this.unsubscribeResult && this.browser.current === this) this.browser.current = null;
    return Promise.resolve(this.unsubscribeResult);
  }
}

class FakeBrowser implements PushBrowser {
  perm: PushPermission = 'default';
  /** What the permission dialog answers. */
  answer: PushPermission = 'granted';
  calls: string[] = [];
  registered = false;
  current: FakeSubscription | null = null;
  registerFails = false;
  subscribeFails = false;
  readonly watchers = new Set<() => void>();
  readonly messageListeners = new Set<(data: unknown) => void>();

  private readonly registration: PushBrowserRegistration = {
    getSubscription: () => Promise.resolve(this.current),
    subscribe: (key) => {
      this.calls.push(`subscribe:${key}`);
      if (this.subscribeFails) return Promise.reject(new DOMException('push service error', 'AbortError'));
      this.current = new FakeSubscription(this);
      return Promise.resolve(this.current);
    },
  };

  /** A subscription that already exists in this browser (e.g. from yesterday). */
  withSubscription(): FakeSubscription {
    this.registered = true;
    this.current = new FakeSubscription(this);
    return this.current;
  }

  permission(): PushPermission {
    return this.perm;
  }
  requestPermission(): Promise<PushPermission> {
    this.calls.push('requestPermission');
    return Promise.resolve().then(() => {
      this.perm = this.answer;
      return this.answer;
    });
  }
  register(): Promise<PushBrowserRegistration> {
    this.calls.push('register');
    if (this.registerFails) return Promise.reject(new TypeError('script blocked'));
    this.registered = true;
    return Promise.resolve(this.registration);
  }
  getRegistration(): Promise<PushBrowserRegistration | null> {
    this.calls.push('getRegistration');
    return Promise.resolve(this.registered ? this.registration : null);
  }
  watch(listener: () => void): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }
  onMessage(listener: (data: unknown) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }
  firePermissionChange(): void {
    for (const w of [...this.watchers]) w();
  }
  postFromWorker(data: unknown): void {
    for (const l of [...this.messageListeners]) l(data);
  }
}

type ServerCall = ['POST', unknown] | ['DELETE', string] | ['TEST'];

class FakeServer implements PushServer {
  calls: ServerCall[] = [];
  onSubscribe: () => Promise<unknown> = () => Promise.resolve({});
  onUnsubscribe: () => Promise<unknown> = () => Promise.resolve(undefined);
  /** Answers of `POST /push/test`, in order; the last one repeats. */
  testAnswers: Array<() => Promise<{ queued: number }>> = [() => Promise.resolve({ queued: 1 })];
  private testIndex = 0;

  subscribe(body: unknown): Promise<unknown> {
    this.calls.push(['POST', body]);
    return this.onSubscribe();
  }
  unsubscribe(endpoint: string): Promise<unknown> {
    this.calls.push(['DELETE', endpoint]);
    return this.onUnsubscribe();
  }
  test(): Promise<{ queued: number }> {
    this.calls.push(['TEST']);
    const answer = this.testAnswers[Math.min(this.testIndex, this.testAnswers.length - 1)]!;
    this.testIndex += 1;
    return answer();
  }
  posts(): unknown[] {
    return this.calls.filter((c) => c[0] === 'POST').map((c) => c[1]);
  }
}

const notConfigured = () =>
  new ApiResponseError(404, 'Web Push is not configured', {
    extensions: { code: PUSH_NOT_CONFIGURED },
  });

const CTX: PushContext = { userId: 'u1', canSubscribe: true, vapidPublicKey: KEY, locale: 'pl' };

interface Harness {
  controller: PushController;
  browser: FakeBrowser;
  server: FakeServer;
  clock: FakeClock;
  linked: Set<string>;
  notConfiguredCalls: number;
  sessionStaleCalls: number;
  state(ctx?: Partial<PushContext>): PushStateId;
}

const harnesses: Harness[] = [];

function make(
  opts: { browser?: FakeBrowser | null; linked?: Set<string>; server?: FakeServer } = {},
): Harness {
  const browser = opts.browser === undefined ? new FakeBrowser() : opts.browser;
  const server = opts.server ?? new FakeServer();
  const clock = new FakeClock();
  const linked = opts.linked ?? new Set<string>();
  const h: Harness = {
    controller: null as unknown as PushController,
    browser: browser as FakeBrowser,
    server,
    clock,
    linked,
    notConfiguredCalls: 0,
    sessionStaleCalls: 0,
    state(ctx = {}) {
      const c = { ...CTX, ...ctx };
      return pushStateOf({
        ...h.controller.getSnapshot(),
        canSubscribe: c.canSubscribe,
        config: c.vapidPublicKey === null ? 'disabled' : 'enabled',
      });
    },
  };
  h.controller = createPushController({
    browser,
    server,
    timers: clock.timers,
    now: () => clock.now,
    linked,
    onNotConfigured: () => {
      h.notConfiguredCalls += 1;
    },
    onSessionStale: () => {
      h.sessionStaleCalls += 1;
    },
  });
  harnesses.push(h);
  return h;
}

afterEach(() => {
  for (const h of harnesses.splice(0)) h.controller.dispose();
});

/** Signed in with the right, config enabled, probe done. */
async function ready(h: Harness, ctx: Partial<PushContext> = {}): Promise<void> {
  h.controller.setContext({ ...CTX, ...ctx });
  await settle();
}

/** Ready + «Włączone» (subscribed, granted, already linked in this tab). */
async function on(h: Harness): Promise<FakeSubscription> {
  h.browser.perm = 'granted';
  const sub = h.browser.withSubscription();
  h.linked.add('u1');
  await ready(h);
  expect(h.state()).toBe('S10');
  return sub;
}

// ─── Helpers ───────────────────────────────────────────────

describe('subscribeBodyOf', () => {
  it('takes endpoint + keys + locale only — never expirationTime (strict body)', () => {
    const sub = new FakeSubscription(new FakeBrowser());
    expect(subscribeBodyOf(sub, 'en')).toEqual({
      endpoint: sub.endpoint,
      keys: { p256dh: P256DH, auth: AUTH },
      locale: 'en',
    });
  });

  it('throws on a subscription without keys', () => {
    const sub = { endpoint: 'https://fcm.googleapis.com/x', toJSON: () => ({}), unsubscribe: () => Promise.resolve(true) };
    expect(() => subscribeBodyOf(sub, 'pl')).toThrow();
  });
});

describe('pushApiErrorKind', () => {
  it.each([
    ['404 PUSH_NOT_CONFIGURED', notConfigured(), 'notConfigured'],
    ['404 without the code', new ApiResponseError(404, 'x', {}), 'other'],
    ['401', new ApiResponseError(401, 'x'), 'sessionStale'],
    ['403', new ApiResponseError(403, 'x'), 'sessionStale'],
    ['400', new ApiResponseError(400, 'x'), 'badRequest'],
    ['429', new PushRateLimitedError(5_000), 'rateLimited'],
    ['500', new ApiResponseError(500, 'x'), 'other'],
    ['network', new TypeError('Failed to fetch'), 'other'],
  ] as const)('%s → %s', (_label, err, kind) => {
    expect(pushApiErrorKind(err)).toBe(kind);
  });
});

// ─── Session & the shared-PC guard ─────────────────────────

describe('session (decision 38) and the shared-PC guard (§6)', () => {
  it('/auth/me still loading → nothing is decided: no browser call, no api call', async () => {
    const h = make();
    h.browser.withSubscription();
    h.browser.calls = [];
    h.controller.setContext({ ...CTX, userId: null, canSubscribe: false, vapidPublicKey: null });
    await settle();
    expect(h.browser.calls).toEqual([]);
    expect(h.server.calls).toEqual([]);
    expect(h.browser.current).not.toBeNull();
    expect(h.state({ canSubscribe: false })).toBe('S0');
  });

  it('without push.subscribe → the browser subscription is dropped locally, no api call (S0)', async () => {
    const h = make();
    const sub = h.browser.withSubscription();
    h.browser.calls = [];
    h.controller.setContext({ ...CTX, canSubscribe: false, vapidPublicKey: null });
    await settle();
    expect(h.browser.calls).toEqual(['getRegistration', `unsubscribe:${sub.endpoint}`]);
    expect(h.browser.current).toBeNull();
    expect(h.server.calls).toEqual([]);
    expect(h.state({ canSubscribe: false })).toBe('S0');
  });

  it('without push.subscribe and no worker registered → nothing registered, nothing sent', async () => {
    const h = make();
    h.controller.setContext({ ...CTX, canSubscribe: false, vapidPublicKey: null });
    await settle();
    expect(h.browser.calls).toEqual(['getRegistration']);
    expect(h.browser.registered).toBe(false);
    expect(h.server.calls).toEqual([]);
  });

  it('without push support at all (http on a LAN IP) → nothing happens', async () => {
    const h = make({ browser: null });
    h.controller.setContext({ ...CTX, canSubscribe: false });
    await settle();
    expect(h.server.calls).toEqual([]);
  });

  it('the right revoked mid-session (ME refetch) → dropped locally, no DELETE', async () => {
    const h = make();
    const sub = await on(h);
    h.controller.setContext({ ...CTX, canSubscribe: false });
    await settle();
    expect(h.browser.calls).toContain(`unsubscribe:${sub.endpoint}`);
    expect(h.server.calls).toEqual([]);
  });

  it('with the right but config not enabled → no worker registered (R3)', async () => {
    const h = make();
    h.controller.setContext({ ...CTX, vapidPublicKey: null });
    await settle();
    expect(h.browser.calls).toEqual([]);
    expect(h.state({ vapidPublicKey: null })).toBe('S1');
  });

  it('with the right → registers, reads, and re-binds ONCE per tab and user', async () => {
    const linked = new Set<string>();
    const h = make({ linked });
    h.browser.perm = 'granted';
    const sub = h.browser.withSubscription();
    h.browser.registered = false;
    await ready(h, { locale: 'en' });
    expect(h.browser.calls.slice(0, 1)).toEqual(['register']);
    expect(h.server.posts()).toEqual([
      { endpoint: sub.endpoint, keys: { p256dh: P256DH, auth: AUTH }, locale: 'en' },
    ]);
    expect(h.state()).toBe('S10');

    // StrictMode remount / another header mount in the same tab: no second POST.
    const again = make({ browser: h.browser, linked, server: h.server });
    await ready(again, { locale: 'en' });
    expect(h.server.posts()).toHaveLength(1);
    expect(again.state()).toBe('S10');
  });

  it('another account signs in in this tab → re-bound to them (the «any login» rule)', async () => {
    const linked = new Set<string>();
    const h = make({ linked });
    h.browser.perm = 'granted';
    h.browser.withSubscription();
    await ready(h);
    await ready(h, { userId: 'u2' });
    expect(h.server.posts()).toHaveLength(2);
    expect([...linked].sort()).toEqual(['u1', 'u2']);
  });

  it('no subscription in the browser → no re-bind POST', async () => {
    const h = make();
    h.browser.perm = 'granted';
    await ready(h);
    expect(h.server.calls).toEqual([]);
    expect(h.state()).toBe('S5');
  });

  it('a re-bind 404 PUSH_NOT_CONFIGURED is silent: config re-read, no S16', async () => {
    const h = make();
    h.server.onSubscribe = () => Promise.reject(notConfigured());
    h.browser.perm = 'granted';
    h.browser.withSubscription();
    await ready(h);
    expect(h.notConfiguredCalls).toBe(1);
    expect(h.controller.getSnapshot().unavailable).toBe(false);
    expect(h.state()).toBe('S10');
  });

  it('a re-bind 403 (right revoked) re-reads /auth/me', async () => {
    const h = make();
    h.server.onSubscribe = () => Promise.reject(new ApiResponseError(403, 'Forbidden'));
    h.browser.perm = 'granted';
    h.browser.withSubscription();
    await ready(h);
    expect(h.sessionStaleCalls).toBe(1);
  });

  it('opening the panel re-binds with the current language', async () => {
    const h = make();
    await on(h);
    h.controller.panelOpened();
    await settle();
    expect(h.server.posts()).toHaveLength(1);
  });

  it('a language change re-binds with the new locale (R5)', async () => {
    const h = make();
    await on(h);
    h.controller.setContext({ ...CTX, locale: 'en' });
    await settle();
    expect(h.server.posts()).toEqual([expect.objectContaining({ locale: 'en' satisfies SupportedLocale })]);
  });

  it('a language change while off → no POST', async () => {
    const h = make();
    h.browser.perm = 'granted';
    await ready(h);
    h.controller.setContext({ ...CTX, locale: 'en' });
    await settle();
    expect(h.server.calls).toEqual([]);
  });

  it('unsupported browser → S3 without any call', async () => {
    const h = make({ browser: null });
    await ready(h);
    expect(h.state()).toBe('S3');
    expect(h.server.calls).toEqual([]);
  });

  it('the worker does not register → S3', async () => {
    const h = make();
    h.browser.registerFails = true;
    await ready(h);
    expect(h.state()).toBe('S3');
  });
});

// ─── Live permission (R6) ──────────────────────────────────

describe('live permission (§24.4, R6)', () => {
  it('a subscription found with the permission denied is dropped here and on the api', async () => {
    const h = make();
    h.browser.perm = 'denied';
    const sub = h.browser.withSubscription();
    await ready(h);
    expect(h.browser.current).toBeNull();
    expect(h.server.calls).toEqual([['DELETE', sub.endpoint]]);
    expect(h.state()).toBe('S7');
  });

  it('blocked in the site settings while «on» → S7, unsubscribe + DELETE', async () => {
    const h = make();
    const sub = await on(h);
    h.browser.perm = 'denied';
    h.browser.firePermissionChange();
    await settle();
    expect(h.browser.current).toBeNull();
    expect(h.server.calls).toEqual([['DELETE', sub.endpoint]]);
    expect(h.state()).toBe('S7');
  });

  it('unblocked (denied → granted) → S5; denied → default → S4. Nothing turns on by itself', async () => {
    const h = make();
    h.browser.perm = 'denied';
    await ready(h);
    expect(h.state()).toBe('S7');
    h.browser.perm = 'granted';
    h.browser.firePermissionChange();
    await settle();
    expect(h.state()).toBe('S5');
    h.browser.perm = 'default';
    h.browser.firePermissionChange();
    await settle();
    expect(h.state()).toBe('S4');
    expect(h.browser.calls).not.toContain('requestPermission');
    expect(h.server.calls).toEqual([]);
  });

  it('stops watching on dispose', async () => {
    const h = make();
    await ready(h);
    expect(h.browser.watchers.size).toBe(1);
    h.controller.dispose();
    expect(h.browser.watchers.size).toBe(0);
  });
});

// ─── «Włącz» ───────────────────────────────────────────────

describe('enable (R4, S6–S9, S16)', () => {
  it('requestPermission() is the first call, synchronous inside the click', async () => {
    const h = make();
    await ready(h);
    h.browser.calls = [];
    h.controller.enable();
    // No await yet — the gesture is still on the stack.
    expect(h.browser.calls).toEqual(['requestPermission']);
    expect(h.state()).toBe('S8');
    await settle();
  });

  it('granted → register → subscribe(VAPID) → POST → S10', async () => {
    const h = make();
    await ready(h);
    h.browser.calls = [];
    h.controller.enable();
    await settle();
    expect(h.browser.calls).toEqual(['requestPermission', 'register', `subscribe:${KEY}`]);
    expect(h.server.posts()).toEqual([
      { endpoint: h.browser.current?.endpoint, keys: { p256dh: P256DH, auth: AUTH }, locale: 'pl' },
    ]);
    expect(h.state()).toBe('S10');
  });

  it('the dialog closed without an answer → S6, nothing subscribed; the note goes with the panel', async () => {
    const h = make();
    await ready(h);
    h.browser.answer = 'default';
    h.controller.panelOpened();
    h.controller.enable();
    await settle();
    expect(h.state()).toBe('S6');
    expect(h.browser.current).toBeNull();
    expect(h.server.calls).toEqual([]);
    h.controller.panelClosed();
    expect(h.state()).toBe('S4');
  });

  it('blocked in the dialog → S7', async () => {
    const h = make();
    await ready(h);
    h.browser.answer = 'denied';
    h.controller.enable();
    await settle();
    expect(h.state()).toBe('S7');
    expect(h.server.calls).toEqual([]);
  });

  it('subscribe() throws (Brave without Google services) → S9 browser, no POST', async () => {
    const h = make();
    await ready(h);
    h.browser.subscribeFails = true;
    h.controller.enable();
    await settle();
    expect(h.state()).toBe('S9');
    expect(h.controller.getSnapshot().action).toEqual({ kind: 'enableFailed', reason: 'browser' });
    expect(h.server.calls).toEqual([]);
  });

  it.each([
    ['network', () => new TypeError('Failed to fetch'), 'save'],
    ['5xx', () => new ApiResponseError(503, 'x'), 'save'],
    ['400 host not on the list', () => new ApiResponseError(400, 'x'), 'serviceNotSupported'],
  ] as const)('POST fails (%s) → rolled back: unsubscribed, S9 %s', async (_label, error, reason) => {
    const h = make();
    await ready(h);
    h.server.onSubscribe = () => Promise.reject(error());
    h.controller.enable();
    await settle();
    expect(h.browser.calls.some((c) => c.startsWith('unsubscribe:'))).toBe(true);
    expect(h.browser.current).toBeNull();
    expect(h.state()).toBe('S9');
    expect(h.controller.getSnapshot().action).toEqual({ kind: 'enableFailed', reason });
  });

  it('POST 403 (right revoked) → rolled back and /auth/me re-read', async () => {
    const h = make();
    await ready(h);
    h.server.onSubscribe = () => Promise.reject(new ApiResponseError(403, 'Forbidden'));
    h.controller.enable();
    await settle();
    expect(h.browser.current).toBeNull();
    expect(h.sessionStaleCalls).toBe(1);
    // The ME refetch then flips the right: the session rule takes over (S0).
    h.controller.setContext({ ...CTX, canSubscribe: false });
    await settle();
    expect(h.state({ canSubscribe: false })).toBe('S0');
  });

  it('POST 404 PUSH_NOT_CONFIGURED → S16, the new subscription removed, config re-read; S1 after the panel closes', async () => {
    const h = make();
    await ready(h);
    h.server.onSubscribe = () => Promise.reject(notConfigured());
    h.controller.panelOpened();
    h.controller.enable();
    await settle();
    expect(h.state()).toBe('S16');
    expect(h.browser.current).toBeNull();
    expect(h.notConfiguredCalls).toBe(1);
    // The refetched config says disabled — still S16 while the panel is open.
    expect(h.state({ vapidPublicKey: null })).toBe('S16');
    h.controller.panelClosed();
    expect(h.state({ vapidPublicKey: null })).toBe('S1');
  });

  it('a second click while enabling is ignored', async () => {
    const h = make();
    await ready(h);
    h.controller.enable();
    h.controller.enable();
    await settle();
    expect(h.browser.calls.filter((c) => c === 'requestPermission')).toHaveLength(1);
    expect(h.server.posts()).toHaveLength(1);
  });

  it('no action without the right or the config', async () => {
    const h = make();
    await ready(h, { vapidPublicKey: null });
    h.controller.enable();
    await settle();
    expect(h.browser.calls).not.toContain('requestPermission');
  });
});

// ─── «Wyłącz» ──────────────────────────────────────────────

describe('disable (R8, S11)', () => {
  it('unsubscribe() then DELETE → S5', async () => {
    const h = make();
    const sub = await on(h);
    h.controller.disable();
    expect(h.state()).toBe('S11');
    await settle();
    expect(h.browser.current).toBeNull();
    expect(h.server.calls).toEqual([['DELETE', sub.endpoint]]);
    expect(h.state()).toBe('S5');
  });

  it('a failed DELETE is not shown', async () => {
    const h = make();
    await on(h);
    h.server.onUnsubscribe = () => Promise.reject(new TypeError('Failed to fetch'));
    h.controller.disable();
    await settle();
    expect(h.state()).toBe('S5');
  });

  it('the browser refuses to unsubscribe → stays S10 with errors.disable, no DELETE', async () => {
    const h = make();
    const sub = await on(h);
    sub.unsubscribeResult = false;
    h.controller.disable();
    await settle();
    expect(h.state()).toBe('S10');
    expect(h.controller.getSnapshot().action).toEqual({ kind: 'disableFailed' });
    expect(h.server.calls).toEqual([]);
  });
});

// ─── «Wyślij test» ─────────────────────────────────────────

describe('test (R1, R7, S12–S15)', () => {
  async function onWithPanel(h: Harness): Promise<FakeSubscription> {
    const sub = await on(h);
    h.controller.panelOpened();
    await settle();
    h.server.calls = [];
    return sub;
  }

  it('queued ≥ 1 → S12 → the worker signal → S13a', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    await settle();
    expect(h.state()).toBe('S12');
    h.browser.postFromWorker({ type: PUSH_TEST_RECEIVED_MESSAGE });
    expect(h.state()).toBe('S13a');
    expect(h.browser.messageListeners.size).toBe(0);
    expect(h.clock.pending).toBe(0);
  });

  it('no signal for 30 s → S13b, the listener removed', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    await h.clock.advance(PUSH_TEST_TIMEOUT_MS - 1);
    expect(h.state()).toBe('S12');
    await h.clock.advance(1);
    expect(h.state()).toBe('S13b');
    expect(h.browser.messageListeners.size).toBe(0);
  });

  it('other worker messages are ignored', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    await settle();
    h.browser.postFromWorker({ type: 'something-else' });
    h.browser.postFromWorker('mt:push-test-received');
    expect(h.state()).toBe('S12');
  });

  it('the signal arriving before the 202 still counts', async () => {
    const h = make();
    await onWithPanel(h);
    let release: (v: { queued: number }) => void = () => undefined;
    h.server.testAnswers = [() => new Promise((r) => (release = r))];
    h.controller.sendTest();
    await settle();
    h.browser.postFromWorker({ type: PUSH_TEST_RECEIVED_MESSAGE });
    release({ queued: 1 });
    await settle();
    expect(h.state()).toBe('S13a');
  });

  it('queued: 0 → silent re-bind (POST) and one resend → S12 (S14 path)', async () => {
    const h = make();
    const sub = await onWithPanel(h);
    h.server.testAnswers = [() => Promise.resolve({ queued: 0 }), () => Promise.resolve({ queued: 1 })];
    h.controller.sendTest();
    await settle();
    expect(h.server.calls).toEqual([
      ['TEST'],
      ['POST', { endpoint: sub.endpoint, keys: { p256dh: P256DH, auth: AUTH }, locale: 'pl' }],
      ['TEST'],
    ]);
    expect(h.state()).toBe('S12');
  });

  it('queued: 0 twice → S14 relinkFailed (one resend only)', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.resolve({ queued: 0 })];
    h.controller.sendTest();
    await settle();
    expect(h.server.calls.filter((c) => c[0] === 'TEST')).toHaveLength(2);
    expect(h.state()).toBe('S14');
  });

  it('queued: 0 and the re-bind fails → S14 without a resend', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.resolve({ queued: 0 })];
    h.server.onSubscribe = () => Promise.reject(new ApiResponseError(500, 'x'));
    h.controller.sendTest();
    await settle();
    expect(h.server.calls.filter((c) => c[0] === 'TEST')).toHaveLength(1);
    expect(h.state()).toBe('S14');
  });

  it('429 with Retry-After → S15 for that long; clicks ignored; outlives the panel; then S10', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.reject(new PushRateLimitedError(15_000))];
    h.controller.sendTest();
    await settle();
    expect(h.state()).toBe('S15');
    h.controller.sendTest();
    await settle();
    expect(h.server.calls.filter((c) => c[0] === 'TEST')).toHaveLength(1);
    h.controller.panelClosed();
    h.controller.panelOpened();
    expect(h.state()).toBe('S15');
    await h.clock.advance(15_000);
    expect(h.state()).toBe('S10');
  });

  it('429 without a readable Retry-After → 60 s', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.reject(new PushRateLimitedError(null))];
    h.controller.sendTest();
    await h.clock.advance(PUSH_TEST_RATE_LIMIT_FALLBACK_MS - 1);
    expect(h.state()).toBe('S15');
    await h.clock.advance(1);
    expect(h.state()).toBe('S10');
  });

  it('404 PUSH_NOT_CONFIGURED → S16 + config re-read', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.reject(notConfigured())];
    h.controller.sendTest();
    await settle();
    expect(h.state()).toBe('S16');
    expect(h.notConfiguredCalls).toBe(1);
    expect(h.browser.messageListeners.size).toBe(0);
  });

  it('5xx / network → test.failed (S10)', async () => {
    const h = make();
    await onWithPanel(h);
    h.server.testAnswers = [() => Promise.reject(new TypeError('Failed to fetch'))];
    h.controller.sendTest();
    await settle();
    expect(h.state()).toBe('S10');
    expect(h.controller.getSnapshot().test).toEqual({ kind: 'failed' });
  });

  it('closing the panel cancels the wait: no timer, no listener, result cleared', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    await settle();
    expect(h.clock.pending).toBe(1);
    h.controller.panelClosed();
    expect(h.clock.pending).toBe(0);
    expect(h.browser.messageListeners.size).toBe(0);
    expect(h.state()).toBe('S10');
  });

  it('the panel closed while the request was in flight → no wait starts', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    h.controller.panelClosed();
    await settle();
    expect(h.clock.pending).toBe(0);
    expect(h.browser.messageListeners.size).toBe(0);
    expect(h.state()).toBe('S10');
  });

  it('dispose (unmount) clears the timer and the listener', async () => {
    const h = make();
    await onWithPanel(h);
    h.controller.sendTest();
    await settle();
    h.controller.dispose();
    expect(h.clock.pending).toBe(0);
    expect(h.browser.messageListeners.size).toBe(0);
  });
});

// ─── «Połącz ponownie» ─────────────────────────────────────

describe('reconnect (S13b / S14)', () => {
  it('unsubscribe → subscribe → POST → test.reconnected', async () => {
    const h = make();
    const old = await on(h);
    h.controller.reconnect();
    expect(h.controller.getSnapshot().test).toEqual({ kind: 'reconnecting' });
    await settle();
    expect(h.browser.calls).toContain(`unsubscribe:${old.endpoint}`);
    expect(h.browser.current).not.toBeNull();
    expect(h.browser.current?.endpoint).not.toBe(old.endpoint);
    expect(h.server.posts()).toEqual([expect.objectContaining({ endpoint: h.browser.current?.endpoint })]);
    expect(h.controller.getSnapshot().test).toEqual({ kind: 'reconnected' });
    expect(h.state()).toBe('S10');
  });

  it('the POST fails → the new subscription removed too → S9 save (never half-enabled)', async () => {
    const h = make();
    await on(h);
    h.server.onSubscribe = () => Promise.reject(new TypeError('Failed to fetch'));
    h.controller.reconnect();
    await settle();
    expect(h.browser.current).toBeNull();
    expect(h.state()).toBe('S9');
  });
});
