// The live-updates stream client (docs/35 stage 3, decisions 10–13, 29).
//
// `GET /api/v1/live/stream` carries SIGNALS («something in these topics
// changed»); the client turns them into TanStack invalidations of the queries
// on screen. Framework-free with injected I/O (fetch, timers, random, clock,
// visibility, QueryClient) so every rule below is unit-tested in node
// (`liveClient.test.ts`); `components/live/LiveStream.tsx` wires the browser.
//
// Transport — `fetchWithRefresh`, not `EventSource` (п. 10): a 401 goes
// through the shared single-flight `refreshOnce()` and the request is replayed
// with the same `init` (including `signal`). The frames are parsed by
// `sseParser.ts`.
//
// Status rules. Requests count against limits the whole office shares, so the
// client never loops:
//   * 401 — the refresh already failed: terminal. `ME_QUERY_KEY` is
//     invalidated so `SessionGate` sees the dead session and redirects. Never
//     a backoff against `/auth/refresh`.
//   * 403 — terminal until the user or the permission changes (the React mount
//     makes a new client then). `ME_QUERY_KEY` is invalidated too: a revoked
//     `live.subscribe` then flips `useCan` and unmounts the stream for good.
//   * 429 — backoff, at least `Retry-After` when the browser can read it (it
//     can't cross-origin in dev: the header is not CORS-exposed).
//   * 5xx, network error, a 200 that isn't `text/event-stream`, a stream that
//     ends before `ready`, no bytes for `IDLE_TIMEOUT_MS` — backoff.
//
// Reconnect (п. 11, 12):
//   * backoff: 1–2 s, doubling up to 15–30 s, with jitter (`backoffDelay`);
//   * a clean server close of a stream that lived ≥ `HEALTHY_STREAM_MS` (the
//     access token's `exp`) reconnects after 0–5 s; a shorter one counts as a
//     failure, so a server that keeps closing right after `ready` gets backoff;
//   * after ANY reconnect (not the very first connect) the client invalidates
//     every active query — on `ready`, not when the socket opens: after a
//     deploy the refetch then hits an api that is up (no toast burst).
//
// Visibility (п. 29, replaces the hidden-tab topic collection of п. 13):
//   * only a visible tab holds a stream. A tab that starts hidden doesn't
//     connect until shown;
//   * hidden for `HIDDEN_GRACE_MS` → abort WITHOUT backoff; visible again →
//     connect at once, invalidate everything on `ready`;
//   * a shorter hide keeps the stream: its events are remembered and flushed
//     the moment the tab is visible again;
//   * a reconnect due while hidden waits for the tab to be shown.
//
// Coalescing (п. 13): topics of `invalidate` events collect in a FIXED
// 500 ms window opened by the first event (not a trailing debounce — a Frame
// import or a bulk limits save would keep resetting one), then the union of
// their keys is invalidated with `refetchType: 'active'`. The tab's own echo
// (`origin === tabId`) is skipped; an unknown topic or an unreadable frame
// (a newer server) invalidates everything active.
//
// `stop()` aborts without arming anything — React StrictMode's dev double
// mount stops the first client this way.

import type { QueryClient } from '@tanstack/react-query';
import {
  isLiveTopic,
  LIVE_STREAM_EVENTS,
  type LiveInvalidateData,
  type LiveTopic,
} from '@magguarantee/shared';

import { ME_QUERY_KEY } from '@/lib/hooks/useAuth';

import { createSseParser, type SseMessage } from './sseParser';
import { keysForTopics } from './topics';

export const LIVE_STREAM_PATH = '/live/stream';

/** Fixed coalescing window, opened by the first event (п. 13). */
export const COALESCE_WINDOW_MS = 500;
/** A tab hidden this long drops its stream (п. 29). */
export const HIDDEN_GRACE_MS = 60_000;
export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
/** Spread of the reconnect after the server closed a healthy stream at `exp` (п. 11). */
export const EXP_RECONNECT_JITTER_MS = 5_000;
/** A stream that lived at least this long after `ready` counts as healthy. */
export const HEALTHY_STREAM_MS = 60_000;
/** No byte for this long (the server pings every 25 s) → the connection is dead. */
export const IDLE_TIMEOUT_MS = 70_000;
/** Ceiling on a `Retry-After` we honour, against a bogus header. */
export const RETRY_AFTER_MAX_MS = 10 * 60_000;

export interface VisibilitySource {
  isVisible(): boolean;
  /** Calls `listener` on every visibility change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface LiveTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface LiveClientDeps {
  /** `fetchWithRefresh` in the app. */
  fetch(path: string, init: RequestInit): Promise<Response>;
  queryClient: Pick<QueryClient, 'invalidateQueries'>;
  /** This tab's `X-Tab-Id` — events with this `origin` are its own echo. */
  tabId: string;
  visibility: VisibilitySource;
  timers?: LiveTimers;
  /** `[0, 1)`, like `Math.random`. */
  random?: () => number;
  now?: () => number;
}

export type LiveClientState =
  | 'idle' // created, not started
  | 'connecting' // request in flight, no `ready` yet
  | 'open' // `ready` received
  | 'waiting' // reconnect timer armed
  | 'paused' // hidden tab without a stream; connects when shown
  | 'stopped' // `stop()` — terminal
  | 'unauthorized' // 401 — terminal
  | 'forbidden'; // 403 — terminal

export interface LiveClient {
  start(): void;
  /** Idempotent; aborts the stream and every timer, never arms a reconnect. */
  stop(): void;
  getState(): LiveClientState;
}

/** Late-bound, so test fake timers installed after import still apply. */
const GLOBAL_TIMERS: LiveTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

/**
 * Delay before the reconnect after `failures` (≥ 1) consecutive failures:
 * «equal jitter» in `[cap/2, cap]`, `cap = 2^failures s` capped at 30 s —
 * 1–2 s, 2–4 s, 4–8 s, 8–16 s, then 15–30 s. Never under 1 s, so a dead api
 * sees at most ~3 attempts a minute per tab once the cap is reached.
 */
export function backoffDelay(failures: number, random: () => number): number {
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.max(1, failures));
  return Math.max(BACKOFF_MIN_MS, Math.round(cap / 2 + random() * (cap / 2)));
}

/** `Retry-After` as ms from `nowMs` (delta-seconds or an HTTP date); `null` when absent / unreadable. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, RETRY_AFTER_MAX_MS);
  // An HTTP-date starts with the day name («Tue, 10 Nov 2026 …»); `Date.parse`
  // alone would also take «-5» or «2026» as a date.
  if (!/^[A-Za-z]{3},/.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(0, at - nowMs), RETRY_AFTER_MAX_MS);
}

function isEventStream(contentType: string | null): boolean {
  return (
    contentType !== null &&
    contentType.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream'
  );
}

/** The `invalidate` payload as it arrives — topics not yet narrowed to `LiveTopic`. */
type WireInvalidate = Omit<LiveInvalidateData, 'topics'> & { topics: string[] };

function parseInvalidate(data: string): WireInvalidate | null {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const { topics, origin } = raw as Record<string, unknown>;
  if (!Array.isArray(topics)) return null;
  const names = topics.filter((t): t is string => typeof t === 'string');
  if (names.length !== topics.length) return null;
  return { topics: names, origin: typeof origin === 'string' ? origin : null };
}

function discardBody(res: Response): void {
  res.body?.cancel().catch(() => undefined);
}

type Outcome =
  | { kind: 'unauthorized' }
  | { kind: 'forbidden' }
  | { kind: 'rateLimited'; retryAfterMs: number | null }
  | { kind: 'error' }
  | { kind: 'closed' }; // clean end after `ready`

interface Connection {
  readonly id: number;
  readonly controller: AbortController;
  readyAt: number | null;
  idleTimer: unknown;
}

export function createLiveClient(deps: LiveClientDeps): LiveClient {
  const timers = deps.timers ?? GLOBAL_TIMERS;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? (() => Date.now());
  const { visibility, queryClient, tabId } = deps;

  let state: LiveClientState = 'idle';
  let started = false;
  let unsubscribeVisibility: (() => void) | null = null;

  let seq = 0;
  let conn: Connection | null = null;
  let reconnectTimer: unknown = null;
  let hiddenTimer: unknown = null;
  let flushTimer: unknown = null;

  /** Consecutive failed / short-lived connections — drives the backoff. */
  let failures = 0;
  /** Events may have been missed: invalidate everything on the next `ready`. */
  let refreshAllOnReady = false;
  /** A reconnect came due while hidden (or the stream was dropped for hiding). */
  let connectWhenVisible = false;

  const pendingTopics = new Set<LiveTopic>();
  let pendingAll = false;

  const isTerminal = (): boolean =>
    state === 'stopped' || state === 'unauthorized' || state === 'forbidden';

  function clearTimer(handle: unknown): null {
    if (handle !== null) timers.clearTimeout(handle);
    return null;
  }

  // ─── Invalidation ──────────────────────────────────────

  function invalidateAll(): void {
    void queryClient.invalidateQueries({ refetchType: 'active' });
  }

  function clearPending(): void {
    pendingTopics.clear();
    pendingAll = false;
    flushTimer = clearTimer(flushTimer);
  }

  function flushPending(): void {
    flushTimer = clearTimer(flushTimer);
    if (!pendingAll && pendingTopics.size === 0) return;
    if (pendingAll) {
      invalidateAll();
    } else {
      for (const queryKey of keysForTopics(pendingTopics)) {
        void queryClient.invalidateQueries({ queryKey, refetchType: 'active' });
      }
    }
    pendingTopics.clear();
    pendingAll = false;
  }

  function onFlushTimer(): void {
    flushTimer = null;
    // Hidden meanwhile: keep the topics, the tab flushes them when shown.
    if (visibility.isVisible()) flushPending();
  }

  function onInvalidate(data: string): void {
    const event = parseInvalidate(data);
    if (event === null) {
      pendingAll = true;
    } else {
      if (event.origin !== null && event.origin === tabId) return; // own echo
      if (event.topics.length === 0) return;
      for (const topic of event.topics) {
        if (isLiveTopic(topic)) pendingTopics.add(topic);
        else pendingAll = true; // a topic from a newer server
      }
    }
    if (flushTimer === null && visibility.isVisible()) {
      flushTimer = timers.setTimeout(onFlushTimer, COALESCE_WINDOW_MS);
    }
  }

  function onMessage(c: Connection, message: SseMessage): void {
    if (message.event === LIVE_STREAM_EVENTS.ready) {
      if (c.readyAt !== null) return;
      c.readyAt = now();
      state = 'open';
      if (refreshAllOnReady) {
        refreshAllOnReady = false;
        clearPending(); // the full refresh covers them
        invalidateAll();
      }
      return;
    }
    if (message.event === LIVE_STREAM_EVENTS.invalidate) onInvalidate(message.data);
    // Unknown event names: ignored.
  }

  // ─── Connection ────────────────────────────────────────

  function armIdle(c: Connection): void {
    c.idleTimer = clearTimer(c.idleTimer);
    c.idleTimer = timers.setTimeout(() => {
      c.idleTimer = null;
      if (conn !== c) return;
      settle(c, { kind: 'error' });
      c.controller.abort();
    }, IDLE_TIMEOUT_MS);
  }

  /** Drops the current connection on purpose: nothing gets armed. */
  function abortConnection(): void {
    const c = conn;
    if (c === null) return;
    conn = null;
    c.idleTimer = clearTimer(c.idleTimer);
    c.controller.abort();
  }

  async function run(c: Connection): Promise<Outcome> {
    const { signal } = c.controller;
    let res: Response;
    try {
      res = await deps.fetch(LIVE_STREAM_PATH, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        cache: 'no-store',
        signal,
      });
    } catch {
      return { kind: 'error' };
    }
    if (conn !== c) {
      discardBody(res); // dropped while the request was in flight — ignored by `settle`
      return { kind: 'error' };
    }
    if (res.status === 401) {
      discardBody(res);
      return { kind: 'unauthorized' };
    }
    if (res.status === 403) {
      discardBody(res);
      return { kind: 'forbidden' };
    }
    if (res.status === 429) {
      discardBody(res);
      return {
        kind: 'rateLimited',
        retryAfterMs: parseRetryAfter(res.headers.get('Retry-After'), now()),
      };
    }
    if (!res.ok || !res.body || !isEventStream(res.headers.get('Content-Type'))) {
      discardBody(res);
      return { kind: 'error' };
    }

    const reader = res.body.getReader();
    const cancel = (): void => {
      reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) {
      cancel();
      return { kind: 'error' }; // ignored by `settle`: the connection is gone
    }
    signal.addEventListener('abort', cancel, { once: true });
    const decoder = new TextDecoder();
    const parser = createSseParser();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (conn !== c) return { kind: 'error' }; // aborted meanwhile — ignored
        if (done) break;
        armIdle(c);
        for (const message of parser.push(decoder.decode(value, { stream: true }))) {
          onMessage(c, message);
          if (conn !== c) return { kind: 'error' };
        }
      }
    } catch {
      return { kind: 'error' };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    return c.readyAt === null ? { kind: 'error' } : { kind: 'closed' };
  }

  function connect(): void {
    if (isTerminal() || conn !== null) return;
    reconnectTimer = clearTimer(reconnectTimer);
    connectWhenVisible = false;
    seq += 1;
    const c: Connection = {
      id: seq,
      controller: new AbortController(),
      readyAt: null,
      idleTimer: null,
    };
    conn = c;
    state = 'connecting';
    armIdle(c);
    run(c).then(
      (outcome) => settle(c, outcome),
      () => settle(c, { kind: 'error' }),
    );
  }

  function scheduleReconnect(delay: number): void {
    state = 'waiting';
    reconnectTimer = clearTimer(reconnectTimer);
    reconnectTimer = timers.setTimeout(() => {
      reconnectTimer = null;
      if (isTerminal()) return;
      if (visibility.isVisible()) {
        connect();
      } else {
        connectWhenVisible = true;
        state = 'paused';
      }
    }, delay);
  }

  function terminate(next: LiveClientState): void {
    state = next;
    unsubscribeVisibility?.();
    unsubscribeVisibility = null;
    reconnectTimer = clearTimer(reconnectTimer);
    hiddenTimer = clearTimer(hiddenTimer);
    clearPending();
    abortConnection();
  }

  /** The end of connection `c`. A connection we dropped on purpose is already gone → no-op. */
  function settle(c: Connection, outcome: Outcome): void {
    if (conn !== c || isTerminal()) return;
    conn = null;
    c.idleTimer = clearTimer(c.idleTimer);
    refreshAllOnReady = true;
    const healthy = c.readyAt !== null && now() - c.readyAt >= HEALTHY_STREAM_MS;
    if (healthy) failures = 0;

    switch (outcome.kind) {
      case 'unauthorized':
        terminate('unauthorized');
        void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
        return;
      case 'forbidden':
        terminate('forbidden');
        void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
        return;
      case 'rateLimited': {
        failures += 1;
        const backoff = backoffDelay(failures, random);
        const retryAfter = outcome.retryAfterMs;
        scheduleReconnect(
          retryAfter === null
            ? backoff
            : Math.max(backoff, retryAfter + Math.round(random() * BACKOFF_MIN_MS)),
        );
        return;
      }
      case 'closed':
        if (healthy) {
          scheduleReconnect(Math.round(random() * EXP_RECONNECT_JITTER_MS));
          return;
        }
        failures += 1;
        scheduleReconnect(backoffDelay(failures, random));
        return;
      case 'error':
        failures += 1;
        scheduleReconnect(backoffDelay(failures, random));
        return;
    }
  }

  // ─── Visibility ────────────────────────────────────────

  function onHiddenTimeout(): void {
    hiddenTimer = null;
    if (isTerminal() || visibility.isVisible()) return;
    if (conn !== null) {
      abortConnection();
      refreshAllOnReady = true;
      connectWhenVisible = true;
      state = 'paused';
      clearPending(); // the full refresh on the next `ready` covers them
    }
    // A pending reconnect timer stays: when it fires hidden, it waits for the tab.
  }

  function onVisibilityChange(): void {
    if (isTerminal()) return;
    if (!visibility.isVisible()) {
      if (hiddenTimer === null) {
        hiddenTimer = timers.setTimeout(onHiddenTimeout, HIDDEN_GRACE_MS);
      }
      return;
    }
    hiddenTimer = clearTimer(hiddenTimer);
    if (connectWhenVisible && conn === null && reconnectTimer === null) connect();
    // Events remembered while hidden (the stream survived a short hide).
    flushPending();
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      if (isTerminal()) return; // stopped before it started
      unsubscribeVisibility = visibility.subscribe(onVisibilityChange);
      if (visibility.isVisible()) {
        connect();
      } else {
        // The page's data was loaded without a stream behind it.
        refreshAllOnReady = true;
        connectWhenVisible = true;
        state = 'paused';
      }
    },
    stop(): void {
      if (state === 'stopped') return;
      terminate('stopped');
    },
    getState: () => state,
  };
}
