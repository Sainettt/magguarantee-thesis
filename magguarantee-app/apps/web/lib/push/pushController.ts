// The browser side of «Powiadomienia w przeglądarce» (docs/35 stage 6,
// docs/14 §24.8 R2–R9). Framework-free with injected I/O — the browser
// (permission, worker registration, push subscription, worker messages), the
// api, timers and the clock — so every rule below is unit-tested in node
// (`pushController.test.ts`). `useBrowserNotifications` wires the browser and
// renders the snapshot; `state.ts` turns the snapshot into S0…S16.
//
// Session (decision 38, docs/35 §6 «Общий компьютер»). `setContext` is fed
// `/auth/me` + `push.subscribe` + the config. Nothing is decided until `/auth/me`
// resolved (`userId` non-null): `useCan` is false while it loads, and acting on
// that would unsubscribe every eksport on every page load.
//   * without the right → the browser's subscription is dropped LOCALLY
//     (`unsubscribe()`), no api call: the row is someone else's and `DELETE`
//     only removes the caller's; the next send gets 410 and the api drops it.
//     Runs for every role (carrier, admin, other staff) and after a revoke
//     (ME refetch flips the right);
//   * with the right → once config says `enabled`: register `/sw.js`, read
//     the subscription and the permission (R3 — never `serviceWorker.ready`
//     before registering: it never resolves when nothing is registered), then
//     re-bind (`POST /push/subscriptions`) ONCE per tab and user (`linked` is
//     a module-level set in the app, so React StrictMode remounts don't
//     repeat it). Also re-bound: when the bell panel opens, when the UI
//     language changes (R5) and on `queued: 0` (S14). A re-bind failure is
//     silent; a 404 `PUSH_NOT_CONFIGURED` re-reads the config.
//
// Actions:
//   * `enable()` — call straight from the click handler: its FIRST call is
//     `requestPermission()`, before any await (Firefox needs the gesture, R4).
//     Then register → subscribe → POST. Any failure after the browser handed
//     out a subscription unsubscribes it: never half-enabled (S9).
//   * `disable()` — `unsubscribe()`, then `DELETE`; a failed `DELETE` is not
//     shown (S11, R8).
//   * `sendTest()` — `POST /push/test`; `queued ≥ 1` → wait up to
//     `PUSH_TEST_TIMEOUT_MS` for the worker's `mt:push-test-received` (R1, R7);
//     `queued: 0` → one silent re-bind and one resend (S14); 429 → the button
//     stays off for `Retry-After` or 60 s (S15); 404 `PUSH_NOT_CONFIGURED` →
//     S16 + config re-read.
//   * `reconnect()` — «Połącz ponownie»: unsubscribe → subscribe → POST.
// A 403 on any POST means the right was revoked: `onForbidden` re-reads
// `/auth/me`, and the session rule above then drops the subscription.
//
// Live permission (§24.4, R6): `browser.watch` fires on a permission change or
// when the tab becomes visible; the snapshot is re-read, and a subscription
// left without `granted` is dropped (`unsubscribe()` + `DELETE`).

import { PUSH_NOT_CONFIGURED, type SupportedLocale } from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode } from '@/lib/api/problemCode';
import type { PushSubscribeWire } from '@/lib/api/push';

import {
  INITIAL_PUSH_SNAPSHOT,
  type EnableFailure,
  type PushPermission,
  type PushSnapshot,
} from './state';

/** S13b: no worker signal this long after `queued ≥ 1` → «Nie dotarło» (§24.8 R7). */
export const PUSH_TEST_TIMEOUT_MS = 30_000;
/** S15 when the 429 carries no readable `Retry-After` (the api's window is fixed, ≤ 60 s). */
export const PUSH_TEST_RATE_LIMIT_FALLBACK_MS = 60_000;
/** What the worker posts when the test push arrived (`public/sw.js`, R1). */
export const PUSH_TEST_RECEIVED_MESSAGE = 'mt:push-test-received';

// ─── Injected I/O ───────────────────────────────────────────

/** `PushSubscription`, as far as the controller uses it. */
export interface PushBrowserSubscription {
  readonly endpoint: string;
  toJSON(): { endpoint?: string; keys?: Record<string, string | undefined> };
  unsubscribe(): Promise<boolean>;
}

/** `ServiceWorkerRegistration` + its `pushManager`. */
export interface PushBrowserRegistration {
  getSubscription(): Promise<PushBrowserSubscription | null>;
  /** `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`; the key is base64url. */
  subscribe(vapidPublicKey: string): Promise<PushBrowserSubscription>;
}

/** The browser; `null` in the deps when push is unsupported (S3). */
export interface PushBrowser {
  permission(): PushPermission;
  requestPermission(): Promise<PushPermission>;
  /** `navigator.serviceWorker.register('/sw.js', { scope: '/' })`. */
  register(): Promise<PushBrowserRegistration>;
  /** The existing registration, without registering anything. */
  getRegistration(): Promise<PushBrowserRegistration | null>;
  /** Calls `listener` when the permission may have changed; returns the unsubscribe. */
  watch(listener: () => void): () => void;
  /** Messages from the worker; returns the unsubscribe. */
  onMessage(listener: (data: unknown) => void): () => void;
}

export interface PushServer {
  subscribe(body: PushSubscribeWire): Promise<unknown>;
  unsubscribe(endpoint: string): Promise<unknown>;
  test(): Promise<{ queued: number }>;
}

export interface PushTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PushControllerDeps {
  browser: PushBrowser | null;
  server: PushServer;
  timers?: PushTimers;
  now?: () => number;
  /** Users this tab already re-bound for (decision 38). Module-level in the app. */
  linked?: Set<string>;
  /** `404 PUSH_NOT_CONFIGURED` — re-read `['push','config']`. */
  onNotConfigured?: () => void;
  /** 401 / 403 from the api — re-read `/auth/me` (a revoked right, a dead session). */
  onSessionStale?: () => void;
}

export interface PushContext {
  /** `null` while `/auth/me` loads (or anonymous): nothing is decided. */
  userId: string | null;
  canSubscribe: boolean;
  /** Set only when `GET /push/config` answered `enabled: true`. */
  vapidPublicKey: string | null;
  locale: SupportedLocale;
}

export interface PushController {
  getSnapshot(): PushSnapshot;
  subscribe(listener: () => void): () => void;
  setContext(context: PushContext): void;
  /** Call straight from the click handler (R4). */
  enable(): void;
  disable(): void;
  sendTest(): void;
  reconnect(): void;
  /** The bell panel opened: re-read the permission, re-bind (decision 38). */
  panelOpened(): void;
  /** The bell panel closed: drop notes and results, cancel the test wait, clear S16. */
  panelClosed(): void;
  dispose(): void;
}

// ─── Pure helpers ───────────────────────────────────────────

/** The strict body of `POST /push/subscriptions` from a browser subscription (no `expirationTime`). */
export function subscribeBodyOf(
  subscription: PushBrowserSubscription,
  locale: SupportedLocale,
): PushSubscribeWire {
  const json = subscription.toJSON();
  const endpoint = subscription.endpoint || json.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) throw new Error('incomplete push subscription');
  return { endpoint, keys: { p256dh, auth }, locale };
}

export type PushApiErrorKind = 'notConfigured' | 'sessionStale' | 'badRequest' | 'rateLimited' | 'other';

/** How a push call failed: the codes and statuses of docs/13 §Web Push. */
export function pushApiErrorKind(err: unknown): PushApiErrorKind {
  if (!(err instanceof ApiResponseError)) return 'other';
  if (err.status === 404 && problemCode(err) === PUSH_NOT_CONFIGURED) return 'notConfigured';
  if (err.status === 401 || err.status === 403) return 'sessionStale';
  if (err.status === 400) return 'badRequest';
  if (err.status === 429) return 'rateLimited';
  return 'other';
}

function retryAfterOf(err: unknown): number | null {
  if (typeof err !== 'object' || err === null || !('retryAfterMs' in err)) return null;
  const value = (err as { retryAfterMs: unknown }).retryAfterMs;
  return typeof value === 'number' && value > 0 ? value : null;
}

function isTestSignal(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === PUSH_TEST_RECEIVED_MESSAGE
  );
}

async function safeUnsubscribe(subscription: PushBrowserSubscription | null): Promise<boolean> {
  if (subscription === null) return true;
  try {
    return await subscription.unsubscribe();
  } catch {
    return false;
  }
}

/** Late-bound, so fake timers installed after import still apply. */
const GLOBAL_TIMERS: PushTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

type RelinkResult = 'linked' | 'none' | PushApiErrorKind;

// ─── The controller ─────────────────────────────────────────

export function createPushController(deps: PushControllerDeps): PushController {
  const { browser, server } = deps;
  const timers = deps.timers ?? GLOBAL_TIMERS;
  const now = deps.now ?? (() => Date.now());
  const linked = deps.linked ?? new Set<string>();

  let snapshot: PushSnapshot = INITIAL_PUSH_SNAPSHOT;
  const listeners = new Set<() => void>();
  let disposed = false;

  let context: PushContext | null = null;
  /** `userId|canSubscribe` the current epoch belongs to. */
  let sessionKey: string | null = null;
  /** Bumped on every session change and on dispose: older async results are dropped. */
  let epoch = 0;
  let probeState: 'idle' | 'running' | 'done' | 'failed' = 'idle';
  let unwatch: (() => void) | null = null;

  /** The bell panel is open: the only place a test result is shown. */
  let panelOpen = false;
  let testTimer: unknown = null;
  let rateTimer: unknown = null;
  let stopListening: (() => void) | null = null;
  /** The worker's signal arrived while `POST /push/test` was still in flight. */
  let signalWhileSending = false;

  function update(patch: Partial<PushSnapshot>): void {
    if (disposed) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  const isStale = (e: number): boolean => disposed || e !== epoch;

  function isBusy(): boolean {
    const { action, test } = snapshot;
    return (
      action.kind === 'enabling' ||
      action.kind === 'disabling' ||
      test.kind === 'sending' ||
      test.kind === 'reconnecting'
    );
  }

  // ─── Test wait ──────────────────────────────────────────

  function stopTestWait(): void {
    if (testTimer !== null) timers.clearTimeout(testTimer);
    testTimer = null;
    stopListening?.();
    stopListening = null;
    signalWhileSending = false;
  }

  function listenForSignal(): void {
    if (stopListening !== null || browser === null) return;
    stopListening = browser.onMessage((data) => {
      if (!isTestSignal(data)) return;
      if (snapshot.test.kind === 'waiting') {
        stopTestWait();
        update({ test: { kind: 'received' } });
      } else if (snapshot.test.kind === 'sending') {
        signalWhileSending = true;
      }
    });
  }

  function startWaiting(e: number): void {
    if (isStale(e)) return;
    if (!panelOpen) {
      // Closed while the request was in flight: the wait is cancelled (§24.5).
      stopTestWait();
      update({ test: { kind: 'idle' } });
      return;
    }
    if (signalWhileSending) {
      stopTestWait();
      update({ test: { kind: 'received' } });
      return;
    }
    update({ test: { kind: 'waiting' } });
    if (testTimer !== null) timers.clearTimeout(testTimer);
    testTimer = timers.setTimeout(() => {
      testTimer = null;
      if (isStale(e) || snapshot.test.kind !== 'waiting') return;
      stopTestWait();
      update({ test: { kind: 'timeout' } });
    }, PUSH_TEST_TIMEOUT_MS);
  }

  function startRateLimit(retryAfterMs: number | null): void {
    const ms = retryAfterMs ?? PUSH_TEST_RATE_LIMIT_FALLBACK_MS;
    const until = now() + ms;
    if (rateTimer !== null) timers.clearTimeout(rateTimer);
    update({ test: { kind: 'rateLimited', until } });
    rateTimer = timers.setTimeout(() => {
      rateTimer = null;
      const { test } = snapshot;
      if (test.kind === 'rateLimited' && test.until === until) update({ test: { kind: 'idle' } });
    }, ms);
  }

  // ─── Browser state ──────────────────────────────────────

  async function readSubscription(): Promise<PushBrowserSubscription | null> {
    if (browser === null) return null;
    const registration = await browser.getRegistration();
    return registration ? registration.getSubscription() : null;
  }

  /** R6: a subscription left without `granted` is useless — drop it here and on the api. */
  async function dropOrphan(subscription: PushBrowserSubscription): Promise<void> {
    const endpoint = subscription.endpoint;
    if (await safeUnsubscribe(subscription)) {
      server.unsubscribe(endpoint).catch(() => undefined);
    }
  }

  /** Re-reads the permission and the subscription (panel open, permission change, tab shown). */
  async function refresh(e: number): Promise<PushBrowserSubscription | null> {
    if (browser === null || probeState !== 'done') return null;
    let subscription: PushBrowserSubscription | null;
    try {
      subscription = await readSubscription();
    } catch {
      return null;
    }
    if (isStale(e)) return null;
    const permission = browser.permission();
    // Mid-action the action owns the snapshot; it re-reads at its end.
    if (isBusy()) return null;
    if (subscription !== null && permission !== 'granted') {
      update({ permission, subscribed: false });
      await dropOrphan(subscription);
      return null;
    }
    update({ permission, subscribed: subscription !== null });
    return subscription;
  }

  async function relink(e: number): Promise<RelinkResult> {
    const ctx = context;
    if (ctx === null || ctx.userId === null) return 'none';
    let subscription: PushBrowserSubscription | null;
    try {
      subscription = await readSubscription();
    } catch {
      return 'other';
    }
    if (isStale(e)) return 'none';
    if (subscription === null) {
      update({ subscribed: false });
      return 'none';
    }
    try {
      linked.add(ctx.userId);
      await server.subscribe(subscribeBodyOf(subscription, ctx.locale));
      return 'linked';
    } catch (err) {
      const kind = pushApiErrorKind(err);
      if (!isStale(e)) {
        if (kind === 'notConfigured') deps.onNotConfigured?.();
        if (kind === 'sessionStale') deps.onSessionStale?.();
      }
      return kind;
    }
  }

  /** Silent re-bind: panel open, language change. */
  function relinkIfOn(e: number): void {
    if (!snapshot.subscribed || snapshot.permission !== 'granted' || isBusy()) return;
    void relink(e);
  }

  async function probe(e: number, userId: string): Promise<void> {
    if (browser === null) return;
    probeState = 'running';
    let subscription: PushBrowserSubscription | null;
    try {
      const registration = await browser.register();
      subscription = await registration.getSubscription();
    } catch {
      if (isStale(e)) return;
      // The worker would not register (script blocked or redirected, service
      // workers switched off): push cannot work in this tab — S3 until the
      // header mounts again.
      probeState = 'failed';
      update({ support: 'unsupported' });
      return;
    }
    if (isStale(e)) return;
    probeState = 'done';
    const permission = browser.permission();
    if (subscription !== null && permission !== 'granted') {
      update({ probed: true, permission, subscribed: false });
      await dropOrphan(subscription);
    } else {
      update({ probed: true, permission, subscribed: subscription !== null });
      if (subscription !== null && !linked.has(userId)) void relink(e);
    }
    if (unwatch === null && !isStale(e)) {
      unwatch = browser.watch(() => {
        void refresh(epoch);
      });
    }
  }

  /** Decision 38 / §6: no right → drop this browser's subscription locally, no api call. */
  async function dropForeign(e: number): Promise<void> {
    try {
      const subscription = await readSubscription();
      if (subscription !== null && !isStale(e)) await safeUnsubscribe(subscription);
    } catch {
      // Nothing to do: the api drops the row on the next send (410).
    }
  }

  function resetSession(): void {
    epoch += 1;
    probeState = 'idle';
    unwatch?.();
    unwatch = null;
    stopTestWait();
    if (rateTimer !== null) timers.clearTimeout(rateTimer);
    rateTimer = null;
    snapshot = INITIAL_PUSH_SNAPSHOT;
    for (const listener of [...listeners]) listener();
  }

  // ─── Actions ────────────────────────────────────────────

  async function runEnable(
    e: number,
    permissionRequest: Promise<PushPermission>,
    vapidPublicKey: string,
    locale: SupportedLocale,
    userId: string,
  ): Promise<void> {
    if (browser === null) return;
    let permission: PushPermission;
    try {
      permission = await permissionRequest;
    } catch {
      permission = browser.permission();
    }
    if (isStale(e)) return;
    if (permission === 'default') {
      update({ permission, action: { kind: 'dismissed' } }); // S6
      return;
    }
    if (permission === 'denied') {
      update({ permission, action: { kind: 'idle' } }); // S7
      return;
    }

    let subscription: PushBrowserSubscription;
    try {
      const registration = await browser.register();
      subscription =
        (await registration.getSubscription()) ?? (await registration.subscribe(vapidPublicKey));
    } catch {
      if (!isStale(e)) update({ permission, action: { kind: 'enableFailed', reason: 'browser' } });
      return;
    }

    try {
      linked.add(userId);
      await server.subscribe(subscribeBodyOf(subscription, locale));
    } catch (err) {
      // Never half-enabled: the api does not know this subscription.
      await safeUnsubscribe(subscription);
      if (isStale(e)) return;
      const kind = pushApiErrorKind(err);
      if (kind === 'notConfigured') {
        update({ permission, subscribed: false, action: { kind: 'idle' }, unavailable: true });
        deps.onNotConfigured?.();
        return;
      }
      if (kind === 'sessionStale') deps.onSessionStale?.();
      const reason: EnableFailure = kind === 'badRequest' ? 'serviceNotSupported' : 'save';
      update({ permission, subscribed: false, action: { kind: 'enableFailed', reason } });
      return;
    }
    if (isStale(e)) {
      // The session changed under the click (logout / another account): not ours to keep.
      await safeUnsubscribe(subscription);
      return;
    }
    update({ permission, subscribed: true, action: { kind: 'idle' } });
  }

  async function runDisable(e: number): Promise<void> {
    let subscription: PushBrowserSubscription | null;
    try {
      subscription = await readSubscription();
    } catch {
      if (!isStale(e)) update({ action: { kind: 'disableFailed' } });
      return;
    }
    if (isStale(e)) return;
    if (subscription === null) {
      update({ subscribed: false, action: { kind: 'idle' } });
      return;
    }
    const endpoint = subscription.endpoint;
    const ok = await safeUnsubscribe(subscription);
    if (isStale(e)) return;
    if (!ok) {
      update({ action: { kind: 'disableFailed' } });
      return;
    }
    update({ subscribed: false, action: { kind: 'idle' } }); // S5
    // Not shown when it fails: the browser is unsubscribed, the api drops the row on 410.
    server.unsubscribe(endpoint).catch(() => undefined);
  }

  /** `POST /push/test`; `handled` — it failed and the snapshot already says how. */
  async function postTest(e: number): Promise<'queued' | 'empty' | 'handled'> {
    try {
      const { queued } = await server.test();
      return queued >= 1 ? 'queued' : 'empty';
    } catch (err) {
      if (isStale(e)) return 'handled';
      const kind = pushApiErrorKind(err);
      if (kind === 'rateLimited') {
        stopTestWait();
        startRateLimit(retryAfterOf(err));
      } else if (kind === 'notConfigured') {
        stopTestWait();
        update({ test: { kind: 'idle' }, unavailable: true });
        deps.onNotConfigured?.();
      } else {
        if (kind === 'sessionStale') deps.onSessionStale?.();
        stopTestWait();
        update({ test: { kind: 'failed' } });
      }
      return 'handled';
    }
  }

  async function runTest(e: number): Promise<void> {
    listenForSignal();
    const first = await postTest(e);
    if (isStale(e) || first === 'handled') return;
    if (first === 'queued') {
      startWaiting(e);
      return;
    }
    // S14: the api knows no subscription of this user — re-bind this browser, send again.
    const relinked = await relink(e);
    if (isStale(e)) return;
    if (relinked === 'notConfigured') {
      stopTestWait();
      update({ test: { kind: 'idle' }, unavailable: true });
      return;
    }
    if (relinked !== 'linked') {
      stopTestWait();
      update({ test: { kind: 'relinkFailed' } });
      return;
    }
    const second = await postTest(e);
    if (isStale(e) || second === 'handled') return;
    if (second === 'queued') {
      startWaiting(e);
      return;
    }
    stopTestWait();
    update({ test: { kind: 'relinkFailed' } });
  }

  async function runReconnect(
    e: number,
    vapidPublicKey: string,
    locale: SupportedLocale,
    userId: string,
  ): Promise<void> {
    if (browser === null) return;
    let subscription: PushBrowserSubscription;
    try {
      const registration = await browser.register();
      const old = await registration.getSubscription();
      if (old !== null && !(await safeUnsubscribe(old))) {
        if (!isStale(e)) update({ test: { kind: 'relinkFailed' } });
        return;
      }
      subscription = await registration.subscribe(vapidPublicKey);
    } catch {
      if (!isStale(e)) {
        update({
          subscribed: false,
          test: { kind: 'idle' },
          action: { kind: 'enableFailed', reason: 'browser' },
        });
      }
      return;
    }
    try {
      linked.add(userId);
      await server.subscribe(subscribeBodyOf(subscription, locale));
    } catch (err) {
      await safeUnsubscribe(subscription);
      if (isStale(e)) return;
      const kind = pushApiErrorKind(err);
      if (kind === 'notConfigured') {
        update({ subscribed: false, test: { kind: 'idle' }, unavailable: true });
        deps.onNotConfigured?.();
        return;
      }
      if (kind === 'sessionStale') deps.onSessionStale?.();
      const reason: EnableFailure = kind === 'badRequest' ? 'serviceNotSupported' : 'save';
      update({ subscribed: false, test: { kind: 'idle' }, action: { kind: 'enableFailed', reason } });
      return;
    }
    if (isStale(e)) {
      await safeUnsubscribe(subscription);
      return;
    }
    update({ subscribed: true, permission: 'granted', test: { kind: 'reconnected' } });
  }

  /** The context an action may run in: signed in, with the right, config enabled. */
  function actionContext(): (PushContext & { userId: string; vapidPublicKey: string }) | null {
    const ctx = context;
    if (disposed || browser === null || ctx === null) return null;
    if (ctx.userId === null || !ctx.canSubscribe || ctx.vapidPublicKey === null) return null;
    return ctx as PushContext & { userId: string; vapidPublicKey: string };
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    setContext(next) {
      if (disposed) return;
      const previous = context;
      context = next;
      if (next.userId === null) return; // `/auth/me` not resolved: decide nothing (decision 38)

      const key = `${next.userId}|${next.canSubscribe ? 1 : 0}`;
      if (key !== sessionKey) {
        sessionKey = key;
        resetSession();
        if (!next.canSubscribe) {
          if (browser !== null) void dropForeign(epoch);
          return;
        }
      }
      if (!next.canSubscribe) return;

      if (browser === null) {
        if (snapshot.support !== 'unsupported') update({ support: 'unsupported' });
        return;
      }
      if (snapshot.support === 'pending') update({ support: 'supported' });
      // R3: nothing is registered before the config said `enabled`.
      if (next.vapidPublicKey === null) return;

      if (probeState === 'idle') {
        void probe(epoch, next.userId);
        return;
      }
      if (probeState === 'done' && previous !== null && previous.locale !== next.locale) {
        relinkIfOn(epoch); // R5
      }
    },

    enable() {
      const ctx = actionContext();
      if (ctx === null || browser === null || isBusy()) return;
      // FIRST call, before any await (R4: Firefox requires the user gesture).
      let permissionRequest: Promise<PushPermission>;
      try {
        permissionRequest = browser.requestPermission();
      } catch (err) {
        permissionRequest = Promise.reject(err);
      }
      const e = epoch;
      stopTestWait();
      update({ action: { kind: 'enabling' }, test: { kind: 'idle' } });
      void runEnable(e, permissionRequest, ctx.vapidPublicKey, ctx.locale, ctx.userId);
    },

    disable() {
      if (actionContext() === null || isBusy()) return;
      const e = epoch;
      stopTestWait();
      update({ action: { kind: 'disabling' }, test: { kind: 'idle' } });
      void runDisable(e);
    },

    sendTest() {
      if (actionContext() === null || isBusy()) return;
      if (snapshot.test.kind === 'waiting' || snapshot.test.kind === 'rateLimited') return;
      const e = epoch;
      stopTestWait();
      update({ test: { kind: 'sending' }, action: { kind: 'idle' } });
      void runTest(e);
    },

    reconnect() {
      const ctx = actionContext();
      if (ctx === null || isBusy()) return;
      const e = epoch;
      stopTestWait();
      update({ test: { kind: 'reconnecting' }, action: { kind: 'idle' } });
      void runReconnect(e, ctx.vapidPublicKey, ctx.locale, ctx.userId);
    },

    panelOpened() {
      panelOpen = true;
      if (actionContext() === null || probeState !== 'done') return;
      const e = epoch;
      void refresh(e).then((subscription) => {
        if (subscription !== null && !isStale(e)) relinkIfOn(e);
      });
    },

    panelClosed() {
      panelOpen = false;
      if (disposed) return;
      const { action, test } = snapshot;
      const patch: Partial<PushSnapshot> = {};
      if (action.kind === 'dismissed' || action.kind === 'enableFailed' || action.kind === 'disableFailed') {
        patch.action = { kind: 'idle' };
      }
      // The 429 window outlives the panel: reopening must not re-enable the button.
      if (test.kind !== 'idle' && test.kind !== 'rateLimited' && test.kind !== 'sending' && test.kind !== 'reconnecting') {
        stopTestWait();
        patch.test = { kind: 'idle' };
      }
      if (snapshot.unavailable) patch.unavailable = false;
      if (Object.keys(patch).length > 0) update(patch);
    },

    dispose() {
      if (disposed) return;
      epoch += 1;
      stopTestWait();
      if (rateTimer !== null) timers.clearTimeout(rateTimer);
      rateTimer = null;
      unwatch?.();
      unwatch = null;
      disposed = true;
      listeners.clear();
    },
  };
}
