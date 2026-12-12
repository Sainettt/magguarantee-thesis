// docs/35 stage 3 — the live stream client: status rules, reconnect,
// visibility, coalescing, echo skip. Runs against real web streams (`Response`
// over a `ReadableStream`) with a hand-driven clock: every timer the client
// arms goes through `FakeClock`, so the tests advance time explicitly.

import type { InvalidateQueryFilters } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';

import { ME_QUERY_KEY } from '@/lib/hooks/useAuth';

import {
  BACKOFF_MAX_MS,
  COALESCE_WINDOW_MS,
  HEALTHY_STREAM_MS,
  HIDDEN_GRACE_MS,
  IDLE_TIMEOUT_MS,
  LIVE_STREAM_PATH,
  backoffDelay,
  createLiveClient,
  parseRetryAfter,
  type LiveClient,
  type LiveTimers,
} from './liveClient';
import { keysForTopics } from './topics';

const TAB = '0b8f7f0e-3c55-4d0e-9a51-6f1f2c3d4e5f';
const OTHER_TAB = '9a0e1c2d-1111-4222-8333-444455556666';

const READY = 'event: ready\ndata: {}\n\n';
const PING = ': ping\n\n';
function invalidate(topics: string[], origin: string | null = null): string {
  return `event: invalidate\ndata: ${JSON.stringify({ topics, origin })}\n\n`;
}

/** Lets promise chains and stream reads settle (real `setImmediate`). */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setImmediate(r));
}

class FakeClock {
  now = 0;
  private seq = 0;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();

  readonly timers: LiveTimers = {
    setTimeout: (fn, ms) => {
      this.seq += 1;
      this.tasks.set(this.seq, { at: this.now + ms, fn });
      return this.seq;
    },
    clearTimeout: (handle) => {
      this.tasks.delete(handle as number);
    },
  };

  /** Delays (from now) of the armed timers, soonest first. */
  pending(): number[] {
    return [...this.tasks.values()].map((t) => t.at - this.now).sort((a, b) => a - b);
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

class FakeStream {
  cancelled = false;
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  private readonly encoder = new TextEncoder();
  readonly body = new ReadableStream<Uint8Array>({
    start: (c) => {
      this.controller = c;
    },
    cancel: () => {
      this.cancelled = true;
    },
  });

  push(text: string): void {
    this.controller?.enqueue(this.encoder.encode(text));
  }

  close(): void {
    this.controller?.close();
  }

  fail(): void {
    this.controller?.error(new TypeError('network error'));
  }
}

function fakeVisibility(initial: boolean) {
  let visible = initial;
  const listeners = new Set<() => void>();
  return {
    source: {
      isVisible: () => visible,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    set(next: boolean) {
      visible = next;
      for (const l of [...listeners]) l();
    },
    listeners: () => listeners.size,
  };
}

type Responder = () => Promise<Response>;

function setup(opts: { visible?: boolean } = {}) {
  const clock = new FakeClock();
  const visibility = fakeVisibility(opts.visible ?? true);
  const invalidations: InvalidateQueryFilters[] = [];
  const queryClient = {
    invalidateQueries(filters?: InvalidateQueryFilters): Promise<void> {
      invalidations.push(filters ?? {});
      return Promise.resolve();
    },
  };
  const requests: RequestInit[] = [];
  const queue: Responder[] = [];
  let random = 0.5;

  const client: LiveClient = createLiveClient({
    fetch(path, init) {
      expect(path).toBe(LIVE_STREAM_PATH);
      requests.push(init);
      const next = queue.shift();
      // No scripted answer: the request hangs, like a slow network.
      return next ? next() : new Promise<Response>(() => undefined);
    },
    queryClient,
    tabId: TAB,
    visibility: visibility.source,
    timers: clock.timers,
    random: () => random,
    now: () => clock.now,
  });

  return {
    clock,
    visibility,
    invalidations,
    requests,
    client,
    setRandom(value: number) {
      random = value;
    },
    /** The next request answers 200 `text/event-stream` with a stream the test drives. */
    stream(contentType = 'text/event-stream; charset=utf-8'): FakeStream {
      const s = new FakeStream();
      queue.push(() =>
        Promise.resolve(
          new Response(s.body, { status: 200, headers: { 'Content-Type': contentType } }),
        ),
      );
      return s;
    },
    status(status: number, headers: Record<string, string> = {}): FakeStream {
      const s = new FakeStream();
      queue.push(() => Promise.resolve(new Response(s.body, { status, headers })));
      return s;
    },
    networkError(): void {
      queue.push(() => Promise.reject(new TypeError('Failed to fetch')));
    },
  };
}

const ALL = { refetchType: 'active' };

let running: LiveClient[] = [];
afterEach(() => {
  for (const c of running) c.stop();
  running = [];
});

/** Starts the client and waits until the stream has delivered `ready`. */
async function startOpen(h: ReturnType<typeof setup>): Promise<FakeStream> {
  const s = h.stream();
  running.push(h.client);
  h.client.start();
  s.push(READY);
  await settle();
  expect(h.client.getState()).toBe('open');
  return s;
}

describe('connect', () => {
  it('opens GET /live/stream with the abort signal, and does not refresh on the first ready', async () => {
    const h = setup();
    await startOpen(h);
    expect(h.requests).toHaveLength(1);
    const init = h.requests[0]!;
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('Accept')).toBe('text/event-stream');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(h.invalidations).toEqual([]);
  });

  it('ignores comments and unknown event names', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(`${PING}event: future\ndata: {"x":1}\n\n`);
    await h.clock.advance(COALESCE_WINDOW_MS * 2);
    expect(h.invalidations).toEqual([]);
    expect(h.client.getState()).toBe('open');
  });

  it('does not connect while the tab starts hidden, then refreshes everything on ready', async () => {
    const h = setup({ visible: false });
    running.push(h.client);
    const s = h.stream();
    h.client.start();
    await h.clock.advance(HIDDEN_GRACE_MS * 3);
    expect(h.requests).toHaveLength(0);
    expect(h.client.getState()).toBe('paused');

    h.visibility.set(true);
    expect(h.requests).toHaveLength(1);
    s.push(READY);
    await settle();
    expect(h.invalidations).toEqual([ALL]);
  });
});

describe('coalescing', () => {
  it('invalidates the union of the mapped keys after a FIXED 500 ms window', async () => {
    const h = setup();
    const s = await startOpen(h);

    s.push(invalidate(['claim']));
    await h.clock.advance(200);
    s.push(invalidate(['guarantee', 'claim']));
    await h.clock.advance(200);
    s.push(invalidate(['settings']));
    await h.clock.advance(99);
    expect(h.invalidations).toEqual([]);

    // The window opened at t=0 closes at 500 — later events do not push it back.
    await h.clock.advance(1);
    const expected = keysForTopics(['claim', 'guarantee', 'settings']).map((queryKey) => ({
      queryKey,
      refetchType: 'active',
    }));
    expect(h.invalidations).toEqual(expected);
  });

  it('opens a new window for an event after the flush', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(invalidate(['user']));
    await h.clock.advance(COALESCE_WINDOW_MS);
    expect(h.invalidations).toHaveLength(keysForTopics(['user']).length);

    h.invalidations.length = 0;
    await h.clock.advance(100);
    s.push(invalidate(['document_verification']));
    await h.clock.advance(COALESCE_WINDOW_MS - 1);
    expect(h.invalidations).toEqual([]);
    await h.clock.advance(1);
    expect(h.invalidations).toEqual([
      { queryKey: ['document-verification'], refetchType: 'active' },
    ]);
  });

  it('skips the own echo but not another tab, a cron or a request without a tab id', async () => {
    const h = setup();
    const s = await startOpen(h);

    s.push(invalidate(['delegation'], TAB));
    await h.clock.advance(COALESCE_WINDOW_MS * 2);
    expect(h.invalidations).toEqual([]);

    s.push(invalidate(['document_verification'], OTHER_TAB));
    s.push(invalidate(['document_verification'], null));
    await h.clock.advance(COALESCE_WINDOW_MS);
    expect(h.invalidations).toEqual([
      { queryKey: ['document-verification'], refetchType: 'active' },
    ]);
  });

  it('invalidates every active query on a topic from a newer server', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(invalidate(['claim', 'parking_lot']));
    await h.clock.advance(COALESCE_WINDOW_MS);
    expect(h.invalidations).toEqual([ALL]);
  });

  it('invalidates every active query on an unreadable invalidate frame', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push('event: invalidate\ndata: {not json\n\n');
    await h.clock.advance(COALESCE_WINDOW_MS);
    expect(h.invalidations).toEqual([ALL]);
  });

  it('ignores an event with no topics', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(invalidate([]));
    await h.clock.advance(COALESCE_WINDOW_MS * 2);
    expect(h.invalidations).toEqual([]);
  });
});

describe('status rules', () => {
  it('401 (refresh already failed) is terminal and invalidates the session query', async () => {
    const h = setup();
    running.push(h.client);
    const body = h.status(401);
    h.client.start();
    await settle();
    expect(h.client.getState()).toBe('unauthorized');
    expect(h.invalidations).toEqual([{ queryKey: ME_QUERY_KEY }]);
    expect(h.clock.pending()).toEqual([]);
    expect(body.cancelled).toBe(true);

    await h.clock.advance(BACKOFF_MAX_MS * 10);
    h.visibility.set(false);
    h.visibility.set(true);
    expect(h.requests).toHaveLength(1);
    expect(h.visibility.listeners()).toBe(0);
  });

  it('403 stops until the user / permission changes (no retry)', async () => {
    const h = setup();
    running.push(h.client);
    h.status(403);
    h.client.start();
    await settle();
    expect(h.client.getState()).toBe('forbidden');
    expect(h.invalidations).toEqual([{ queryKey: ME_QUERY_KEY }]);
    expect(h.clock.pending()).toEqual([]);
    await h.clock.advance(BACKOFF_MAX_MS * 10);
    expect(h.requests).toHaveLength(1);
  });

  it('429 waits for Retry-After', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(0);
    h.status(429, { 'Retry-After': '42' });
    h.client.start();
    await settle();
    expect(h.client.getState()).toBe('waiting');
    expect(h.clock.pending()).toEqual([42_000]);

    h.stream();
    await h.clock.advance(41_999);
    expect(h.requests).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.requests).toHaveLength(2);
  });

  it('429 without a readable Retry-After falls back to the backoff', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(1);
    h.status(429);
    h.client.start();
    await settle();
    expect(h.clock.pending()).toEqual([2_000]);
  });

  it('5xx backs off 1–2 s, then 2–4 s, … up to 30 s', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(1); // the top of each range
    for (let i = 0; i < 7; i += 1) h.status(503);
    h.client.start();
    const delays: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      await settle();
      const [delay] = h.clock.pending();
      delays.push(delay ?? -1);
      await h.clock.advance(delay ?? 0);
    }
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(h.requests).toHaveLength(8);
  });

  it('a network error backs off, and a later ready refreshes everything', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(0);
    h.networkError();
    h.client.start();
    await settle();
    expect(h.client.getState()).toBe('waiting');
    expect(h.clock.pending()).toEqual([1_000]);

    const s = h.stream();
    await h.clock.advance(1_000);
    expect(h.requests).toHaveLength(2);
    expect(h.invalidations).toEqual([]); // not on socket open…
    s.push(READY);
    await settle();
    expect(h.invalidations).toEqual([ALL]); // …on ready
  });

  it('a 200 that is not text/event-stream is an error', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(0);
    const body = h.stream('text/html; charset=utf-8');
    h.client.start();
    await settle();
    expect(h.client.getState()).toBe('waiting');
    expect(h.clock.pending()).toEqual([1_000]);
    expect(body.cancelled).toBe(true);
  });

  it('a stream that ends before ready is an error', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(0);
    const s = h.stream();
    h.client.start();
    s.push(PING);
    s.close();
    await settle();
    expect(h.client.getState()).toBe('waiting');
    expect(h.clock.pending()).toEqual([1_000]);
  });

  it('a connection silent for IDLE_TIMEOUT_MS is dropped and retried', async () => {
    const h = setup();
    h.setRandom(0);
    const s = await startOpen(h);
    await h.clock.advance(IDLE_TIMEOUT_MS - 1);
    s.push(PING); // a ping re-arms the watchdog
    await h.clock.advance(IDLE_TIMEOUT_MS - 1);
    expect(h.client.getState()).toBe('open');
    await h.clock.advance(1);
    expect(s.cancelled).toBe(true);
    expect(h.client.getState()).toBe('waiting');
  });
});

describe('reconnect after the server closes the stream', () => {
  it('reconnects 0–5 s after a healthy stream closes at exp, then refreshes everything on ready', async () => {
    const h = setup();
    const s = await startOpen(h);
    await h.clock.advance(HEALTHY_STREAM_MS + 1_000);
    h.setRandom(0.5);
    s.close();
    await settle();
    expect(h.clock.pending()).toEqual([2_500]);

    h.setRandom(0.99);
    const next = h.stream();
    await h.clock.advance(2_500);
    expect(h.requests).toHaveLength(2);
    next.push(READY);
    await settle();
    expect(h.invalidations).toEqual([ALL]);
  });

  it('spreads the exp reconnect over the whole 0–5 s', async () => {
    for (const [random, delay] of [
      [0, 0],
      [0.999, 4_995],
    ] as const) {
      const h = setup();
      const s = await startOpen(h);
      await h.clock.advance(HEALTHY_STREAM_MS);
      h.setRandom(random);
      s.close();
      await settle();
      expect(h.clock.pending()).toEqual([delay]);
    }
  });

  it('treats a close soon after ready as a failure (backoff, not a tight loop)', async () => {
    const h = setup();
    const s = await startOpen(h);
    await h.clock.advance(5_000);
    h.setRandom(1);
    s.close();
    await settle();
    expect(h.clock.pending()).toEqual([2_000]);

    const again = h.stream();
    await h.clock.advance(2_000);
    again.push(READY);
    await settle();
    again.close();
    await settle();
    expect(h.clock.pending()).toEqual([4_000]);
  });
});

describe('visibility', () => {
  it('drops the stream after 60 s hidden without arming a reconnect, reconnects when shown', async () => {
    const h = setup();
    const s = await startOpen(h);
    h.visibility.set(false);
    await h.clock.advance(HIDDEN_GRACE_MS - 1);
    expect(s.cancelled).toBe(false);
    await h.clock.advance(1);
    expect(s.cancelled).toBe(true);
    expect(h.client.getState()).toBe('paused');
    expect(h.clock.pending()).toEqual([]);

    await h.clock.advance(10 * 60_000);
    expect(h.requests).toHaveLength(1);

    const next = h.stream();
    h.visibility.set(true);
    expect(h.requests).toHaveLength(2);
    expect(h.invalidations).toEqual([]);
    next.push(READY);
    await settle();
    expect(h.invalidations).toEqual([ALL]);
  });

  it('keeps the stream through a short hide and flushes the remembered events when shown', async () => {
    const h = setup();
    const s = await startOpen(h);
    h.visibility.set(false);
    s.push(invalidate(['claim']));
    await h.clock.advance(30_000);
    s.push(invalidate(['guarantee']));
    await h.clock.advance(20_000);
    expect(h.invalidations).toEqual([]);

    h.visibility.set(true);
    expect(h.invalidations).toEqual(
      keysForTopics(['claim', 'guarantee']).map((queryKey) => ({ queryKey, refetchType: 'active' })),
    );
    // The hide timer is gone: past the 60 s mark the stream is still up.
    s.push(PING);
    await h.clock.advance(HIDDEN_GRACE_MS + 1);
    expect(s.cancelled).toBe(false);
    expect(h.client.getState()).toBe('open');
    expect(h.requests).toHaveLength(1);
  });

  it('keeps a window that closed while hidden until the tab is shown', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(invalidate(['claim']));
    await h.clock.advance(100);
    h.visibility.set(false);
    await h.clock.advance(COALESCE_WINDOW_MS);
    expect(h.invalidations).toEqual([]);
    h.visibility.set(true);
    expect(h.invalidations.length).toBeGreaterThan(0);
  });

  it('defers a reconnect that comes due while hidden until the tab is shown', async () => {
    const h = setup();
    running.push(h.client);
    h.setRandom(0);
    h.status(500);
    h.client.start();
    await settle();
    h.visibility.set(false);
    await h.clock.advance(1_000);
    expect(h.requests).toHaveLength(1);
    expect(h.client.getState()).toBe('paused');

    h.stream();
    h.visibility.set(true);
    expect(h.requests).toHaveLength(2);
  });
});

describe('stop', () => {
  it('aborts the stream without arming a reconnect', async () => {
    const h = setup();
    const s = await startOpen(h);
    s.push(invalidate(['claim']));
    await settle();
    h.client.stop();
    expect(h.client.getState()).toBe('stopped');
    await settle();
    expect(s.cancelled).toBe(true);
    expect(h.clock.pending()).toEqual([]);
    expect(h.visibility.listeners()).toBe(0);
    await h.clock.advance(BACKOFF_MAX_MS * 10);
    expect(h.requests).toHaveLength(1);
    expect(h.invalidations).toEqual([]);
    h.client.stop(); // idempotent
  });

  it('survives the StrictMode double mount: the first client stops mid-request, the second runs', async () => {
    const first = setup();
    let rejectFirst: (reason: unknown) => void = () => undefined;
    // `fetchWithRefresh` rejects with AbortError once the signal fires.
    const firstClient = createLiveClient({
      fetch: (_path, init) =>
        new Promise<Response>((_resolve, reject) => {
          rejectFirst = reject;
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
      queryClient: { invalidateQueries: () => Promise.resolve() },
      tabId: TAB,
      visibility: first.visibility.source,
      timers: first.clock.timers,
      now: () => first.clock.now,
    });
    firstClient.start();
    firstClient.stop();
    await settle();
    rejectFirst(new TypeError('late'));
    await first.clock.advance(BACKOFF_MAX_MS * 10);
    expect(first.clock.pending()).toEqual([]);
    expect(firstClient.getState()).toBe('stopped');

    const second = setup();
    await startOpen(second);
  });

  it('stop before start never connects', async () => {
    const h = setup();
    h.client.stop();
    h.client.start();
    await settle();
    expect(h.requests).toHaveLength(0);
  });
});

describe('backoffDelay', () => {
  it('stays within [cap/2, cap], cap = 2^n s ≤ 30 s, never under 1 s', () => {
    expect([1, 2, 3, 4, 5, 6, 50].map((n) => backoffDelay(n, () => 0))).toEqual([
      1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000,
    ]);
    expect([1, 2, 3, 4, 5, 6, 50].map((n) => backoffDelay(n, () => 1))).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
    expect(backoffDelay(0, () => 0)).toBe(1_000);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  it('reads delta-seconds and HTTP dates', () => {
    expect(parseRetryAfter('42', now)).toBe(42_000);
    expect(parseRetryAfter(' 0 ', now)).toBe(0);
    expect(parseRetryAfter('Tue, 10 Nov 2026 12:01:30 GMT', now)).toBe(90_000);
    expect(parseRetryAfter('Tue, 10 Nov 2026 11:00:00 GMT', now)).toBe(0);
  });

  it('caps a huge value and rejects junk', () => {
    expect(parseRetryAfter('999999', now)).toBe(10 * 60_000);
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('', now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter('-5', now)).toBeNull();
  });
});
