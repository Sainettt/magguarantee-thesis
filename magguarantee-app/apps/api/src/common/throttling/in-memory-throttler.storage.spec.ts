// InMemoryThrottlerStorage (docs/35 §6, stage 1b): the contract
// ThrottlerGuard.handleRequest (@nestjs/throttler 6.x) consumes, the regression
// of the library storage's timer bug, isolation of keys and throttler names,
// timers and the sweep. A fake clock drives time; DI wiring is in
// throttler-module.options.spec.ts.

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';

import { InMemoryThrottlerStorage } from './in-memory-throttler.storage';
import { UserOrIpThrottlerGuard } from './user-or-ip-throttler.guard';

const TTL = 60_000;
const LIMIT = 3;
const NAME = 'default';

class FakeClock {
  ms = Date.UTC(2026, 10, 10, 8, 0, 0);
  readonly now = (): number => this.ms;
  advance(ms: number): void {
    this.ms += ms;
  }
}

let clock: FakeClock;
let storage: InMemoryThrottlerStorage;

interface Hit {
  key?: string;
  limit?: number;
  ttl?: number;
  blockDuration?: number;
  name?: string;
}

function hit({ key = 'k', limit = LIMIT, ttl = TTL, blockDuration = ttl, name = NAME }: Hit = {}) {
  return storage.increment(key, ttl, limit, blockDuration, name);
}

async function hits(times: number, props: Hit = {}): Promise<void> {
  for (let i = 0; i < times; i++) {
    expect((await hit(props)).isBlocked).toBe(false);
  }
}

beforeEach(() => {
  clock = new FakeClock();
  storage = new InMemoryThrottlerStorage(clock.now);
});

afterEach(() => {
  // Real timers first: a fake clearInterval would not clear the native handle.
  jest.useRealTimers();
  jest.restoreAllMocks();
  storage.onApplicationShutdown();
});

describe('InMemoryThrottlerStorage — the contract of ThrottlerGuard.handleRequest', () => {
  it('first hit: 1, the window in whole seconds, not blocked, timeToBlockExpire 0', async () => {
    expect(await hit()).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
  });

  it('rounds seconds up: 59 001 ms left → 60, 1 ms left → 1', async () => {
    await hit();
    clock.advance(999);
    expect((await hit()).timeToExpire).toBe(60);
    clock.advance(TTL - 999 - 1);
    expect((await hit()).timeToExpire).toBe(1);
  });

  it('hits 1..limit pass; hit limit + 1 blocks with timeToBlockExpire = ceil(blockDuration / 1000)', async () => {
    for (let i = 1; i <= LIMIT; i++) {
      expect(await hit({ blockDuration: 90_500 })).toEqual({
        totalHits: i,
        timeToExpire: 60,
        isBlocked: false,
        timeToBlockExpire: 0,
      });
    }

    expect(await hit({ blockDuration: 90_500 })).toEqual({
      totalHits: LIMIT + 1,
      timeToExpire: 91,
      isBlocked: true,
      timeToBlockExpire: 91,
    });
  });

  it('hits while blocked are not counted; the block counts down', async () => {
    await hits(LIMIT);
    await hit();

    clock.advance(20_000);
    for (let i = 0; i < 5; i++) {
      expect(await hit()).toEqual({
        totalHits: LIMIT + 1,
        timeToExpire: 40,
        isBlocked: true,
        timeToBlockExpire: 40,
      });
    }
  });

  it('the block ends → the next hit opens a fresh window at 1 and passes', async () => {
    await hits(LIMIT);
    await hit(); // blocked for TTL from here

    clock.advance(TTL - 1);
    expect(await hit()).toEqual(expect.objectContaining({ isBlocked: true, timeToBlockExpire: 1 }));

    clock.advance(1);
    expect(await hit()).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
  });

  it('the window ends → the count restarts at 1 (fixed window)', async () => {
    await hits(LIMIT);

    clock.advance(TTL);
    expect(await hit()).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
  });

  it('uses the limit of the current call (the global limit is resolved per request)', async () => {
    await hits(2, { limit: 300 });

    expect(await hit({ limit: 2 })).toEqual(expect.objectContaining({ totalHits: 3, isBlocked: true }));
  });

  it('a running window keeps its end; the ttl of a later call shapes only the next window', async () => {
    await hit({ ttl: TTL });
    clock.advance(10_000);
    expect((await hit({ ttl: 5_000 })).timeToExpire).toBe(50);

    clock.advance(50_000);
    expect(await hit({ ttl: 5_000 })).toEqual(expect.objectContaining({ totalHits: 1, timeToExpire: 5 }));
  });

  it('fixed window: up to 2 × limit pass around a window boundary (accepted, docs/35 §6)', async () => {
    await hit();
    clock.advance(TTL - 1);
    await hits(LIMIT - 1);
    clock.advance(1);

    await hits(LIMIT);
    expect((await hit()).isBlocked).toBe(true);
  });
});

describe('InMemoryThrottlerStorage — isolation', () => {
  it('regression: key A unblocking does not touch key B — B keeps its count and its window', async () => {
    await hits(LIMIT, { key: 'a' });
    expect((await hit({ key: 'a', blockDuration: 10_000 })).isBlocked).toBe(true);
    clock.advance(1_000);
    await hits(2, { key: 'b' });

    clock.advance(10_000); // A's block is over
    expect(await hit({ key: 'a' })).toEqual(expect.objectContaining({ totalHits: 1, isBlocked: false }));

    // B: same window (opened 10 s ago), count carried on — not reset, not lost.
    expect(await hit({ key: 'b' })).toEqual({ totalHits: 3, timeToExpire: 50, isBlocked: false, timeToBlockExpire: 0 });
    expect((await hit({ key: 'b' })).isBlocked).toBe(true);
  });

  it('regression: after another key unblocks, a steady user never collects a 429 from hits of past windows', async () => {
    // The library bug: A's unblock cancelled the pending decay timers of every
    // key under `default` — B's hits of this window never decayed, so B got a
    // 429 on its first hit of the next window. (Verified against
    // ThrottlerStorageService 6.5.0 with fake timers: it fails right there.)
    await hits(LIMIT, { key: 'b' });
    await hits(LIMIT, { key: 'a' });
    await hit({ key: 'a', blockDuration: 1_000 });
    clock.advance(1_000);
    await hit({ key: 'a' }); // A's block ends while B's hits are pending
    clock.advance(TTL);

    for (let window = 0; window < 5; window++) {
      await hits(LIMIT, { key: 'b' });
      clock.advance(TTL);
    }
  });

  it('the same key under two throttler names is two buckets', async () => {
    await hits(1, { limit: 1, name: 'default' });
    expect((await hit({ limit: 1, name: 'default' })).isBlocked).toBe(true);

    expect(await hit({ limit: 1, name: 'auth-ip' })).toEqual(
      expect.objectContaining({ totalHits: 1, isBlocked: false }),
    );
  });

  it('a name and a key never run together into one bucket', async () => {
    await hit({ name: 'x', key: '|y', limit: 1 });

    expect((await hit({ name: 'x|', key: 'y', limit: 1 })).totalHits).toBe(1);
    expect((await hit({ name: 'x', key: '|y', limit: 1 })).isBlocked).toBe(true);
  });
});

describe('InMemoryThrottlerStorage — through the real guard (headers)', () => {
  interface FakeResponse {
    header: jest.Mock;
  }

  class FixtureController {
    list(): void {}
  }

  function contextFor(res: FakeResponse): ExecutionContext {
    const req = { ip: '10.0.0.1', headers: {}, user: { sub: 'user-a' } };
    return {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      getClass: () => FixtureController,
      getHandler: () => FixtureController.prototype.list,
    } as unknown as ExecutionContext;
  }

  it('X-RateLimit-Reset counts down in seconds; the 429 carries Retry-After = the block in seconds', async () => {
    const guard = new UserOrIpThrottlerGuard([{ ttl: TTL, limit: 2 }], storage, new Reflector());
    await guard.onModuleInit();

    const first: FakeResponse = { header: jest.fn() };
    await guard.canActivate(contextFor(first));
    expect(first.header).toHaveBeenCalledWith('X-RateLimit-Reset', 60);
    expect(first.header).toHaveBeenCalledWith('X-RateLimit-Remaining', 1);

    clock.advance(15_200);
    const second: FakeResponse = { header: jest.fn() };
    await guard.canActivate(contextFor(second));
    expect(second.header).toHaveBeenCalledWith('X-RateLimit-Reset', 45);
    expect(second.header).toHaveBeenCalledWith('X-RateLimit-Remaining', 0);

    const refused: FakeResponse = { header: jest.fn() };
    await expect(guard.canActivate(contextFor(refused))).rejects.toBeInstanceOf(ThrottlerException);
    expect(refused.header).toHaveBeenCalledWith('Retry-After', 60);

    clock.advance(TTL);
    const fresh: FakeResponse = { header: jest.fn() };
    expect(await guard.canActivate(contextFor(fresh))).toBe(true);
    expect(fresh.header).toHaveBeenCalledWith('X-RateLimit-Remaining', 1);
    expect(fresh.header).toHaveBeenCalledWith('X-RateLimit-Reset', 60);
  });
});

describe('InMemoryThrottlerStorage — timers and the sweep', () => {
  it('creates no timer per hit', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const setIntervalSpy = jest.spyOn(global, 'setInterval');

    for (let i = 0; i < 1_000; i++) {
      await hit({ key: `k-${i % 10}`, limit: 50 });
    }

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('one sweep interval per storage, unref’d, cleared on shutdown (idempotent)', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');

    const own = new InMemoryThrottlerStorage(clock.now);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const handle: unknown = setIntervalSpy.mock.results[0]?.value;
    expect((handle as NodeJS.Timeout).hasRef()).toBe(false);

    own.onApplicationShutdown();
    own.onApplicationShutdown();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledWith(handle);
  });

  it('the interval runs the sweep; Date.now is the default clock', async () => {
    jest.useFakeTimers({ now: clock.ms });
    const own = new InMemoryThrottlerStorage(undefined, 1_000);
    const sweep = jest.spyOn(own, 'sweep');
    await own.increment('k', TTL, LIMIT, TTL, NAME);

    jest.advanceTimersByTime(1_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(own.size).toBe(1); // window still running

    jest.advanceTimersByTime(TTL);
    expect(own.size).toBe(0);
    own.onApplicationShutdown();
  });

  it('deletes what the next hit would replace anyway, keeps what still counts', async () => {
    await hit({ key: 'expired-window', ttl: 1_000 });
    await hit({ key: 'live-window' });
    // Blocked; its window ends before its block does.
    await hits(1, { key: 'blocked', limit: 1, ttl: 1_000, blockDuration: TTL });
    await hit({ key: 'blocked', limit: 1, ttl: 1_000, blockDuration: TTL });
    // Blocked shortly inside a long window: once the block is over it is dead,
    // even though the window still runs (the next hit opens a fresh one).
    await hits(1, { key: 'block-over', limit: 1 });
    await hit({ key: 'block-over', limit: 1, blockDuration: 1_000 });
    expect(storage.size).toBe(4);

    clock.advance(1_000);
    expect(storage.sweep()).toBe(2);

    expect(storage.size).toBe(2);
    expect((await hit({ key: 'live-window' })).totalHits).toBe(2);
    expect((await hit({ key: 'blocked', limit: 1, ttl: 1_000 })).isBlocked).toBe(true);
  });

  it('a sweep changes no answer: a swept key answers exactly like an unswept dead one', async () => {
    const unswept = new InMemoryThrottlerStorage(clock.now);
    try {
      for (const s of [storage, unswept]) {
        for (let i = 0; i < LIMIT + 1; i++) await s.increment('k', TTL, LIMIT, TTL, NAME);
      }
      clock.advance(TTL);

      expect(storage.sweep()).toBe(1);
      expect(storage.size).toBe(0);
      expect(unswept.size).toBe(1);

      const afterSweep = await storage.increment('k', TTL, LIMIT, TTL, NAME);
      expect(await unswept.increment('k', TTL, LIMIT, TTL, NAME)).toEqual(afterSweep);
      expect(afterSweep).toEqual({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 });
    } finally {
      unswept.onApplicationShutdown();
    }
  });
});
