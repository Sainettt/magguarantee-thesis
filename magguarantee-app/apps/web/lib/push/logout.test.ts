// docs/35 decision 17 / §6, decision 40, docs/14 §24.8 R9 — sign-out drops
// this browser's push subscription: DELETE first (the call needs the session),
// then the local unsubscribe, which happens even when the DELETE fails; the
// whole thing is time-bound so logout never hangs.

import { describe, expect, it } from 'vitest';

import { LOGOUT_PUSH_TIMEOUT_MS, clearBrowserPush } from './logout';
import type {
  PushBrowserRegistration,
  PushBrowserSubscription,
  PushTimers,
} from './pushController';

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await new Promise<void>((r) => setImmediate(r));
}

class ManualTimers implements PushTimers {
  private seq = 0;
  readonly tasks = new Map<number, { ms: number; fn: () => void }>();
  setTimeout(fn: () => void, ms: number): unknown {
    this.seq += 1;
    this.tasks.set(this.seq, { ms, fn });
    return this.seq;
  }
  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }
  fireAll(): void {
    for (const [id, task] of [...this.tasks]) {
      this.tasks.delete(id);
      task.fn();
    }
  }
}

function fakeBrowser(opts: { subscription?: boolean; hangRegistration?: boolean } = {}) {
  const log: string[] = [];
  let releaseRegistration: () => void = () => undefined;
  const subscription: PushBrowserSubscription & { unsubscribeResult: boolean | 'throw' } = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    unsubscribeResult: true,
    toJSON: () => ({}),
    unsubscribe() {
      log.push('unsubscribe');
      if (subscription.unsubscribeResult === 'throw') return Promise.reject(new Error('x'));
      return Promise.resolve(subscription.unsubscribeResult);
    },
  };
  const registration: PushBrowserRegistration = {
    getSubscription: () => Promise.resolve(opts.subscription === false ? null : subscription),
    subscribe: () => Promise.reject(new Error('not used')),
  };
  const browser = {
    getRegistration(): Promise<PushBrowserRegistration | null> {
      log.push('getRegistration');
      if (opts.hangRegistration) {
        return new Promise((resolve) => {
          releaseRegistration = () => resolve(registration);
        });
      }
      return Promise.resolve(registration);
    },
  };
  return { browser, subscription, log, release: () => releaseRegistration() };
}

describe('clearBrowserPush', () => {
  it('«Wyloguj»: DELETE { endpoint } first, then unsubscribe() → cleared', async () => {
    const { browser, log } = fakeBrowser();
    const outcome = await clearBrowserPush({
      browser,
      deleteOnServer: async (endpoint) => {
        log.push(`DELETE ${endpoint}`);
      },
    });
    expect(outcome).toBe('cleared');
    expect(log).toEqual([
      'getRegistration',
      'DELETE https://fcm.googleapis.com/fcm/send/abc',
      'unsubscribe',
    ]);
  });

  it('the DELETE fails → still unsubscribes locally', async () => {
    const { browser, log } = fakeBrowser();
    const outcome = await clearBrowserPush({
      browser,
      deleteOnServer: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    expect(outcome).toBe('cleared');
    expect(log).toContain('unsubscribe');
  });

  it('forced password change (decision 40): local only, no api call', async () => {
    const { browser, log } = fakeBrowser();
    const outcome = await clearBrowserPush({ browser });
    expect(outcome).toBe('cleared');
    expect(log).toEqual(['getRegistration', 'unsubscribe']);
  });

  it('no subscription → none, no api call', async () => {
    const { browser } = fakeBrowser({ subscription: false });
    let deleted = false;
    const outcome = await clearBrowserPush({
      browser,
      deleteOnServer: async () => {
        deleted = true;
      },
    });
    expect(outcome).toBe('none');
    expect(deleted).toBe(false);
  });

  it('push unsupported here (browser null) → none at once', async () => {
    expect(await clearBrowserPush({ browser: null })).toBe('none');
  });

  it('the browser refuses / throws → failed, never rejects', async () => {
    const refused = fakeBrowser();
    refused.subscription.unsubscribeResult = false;
    expect(await clearBrowserPush({ browser: refused.browser })).toBe('failed');
    const thrown = fakeBrowser();
    thrown.subscription.unsubscribeResult = 'throw';
    expect(await clearBrowserPush({ browser: thrown.browser })).toBe('failed');
    const broken = {
      getRegistration: () => Promise.reject(new Error('sw broken')),
    };
    expect(await clearBrowserPush({ browser: broken })).toBe('failed');
  });

  it('a hung DELETE: the deadline resolves the logout, aborts the DELETE, unsubscribes anyway', async () => {
    const { browser, log } = fakeBrowser();
    const timers = new ManualTimers();
    let seenSignal: AbortSignal | null = null;
    const pending = clearBrowserPush({
      browser,
      timers,
      deleteOnServer: (_endpoint, signal) => {
        seenSignal = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      },
    });
    await settle();
    expect([...timers.tasks.values()].map((t) => t.ms)).toEqual([LOGOUT_PUSH_TIMEOUT_MS]);
    expect(log).not.toContain('unsubscribe');
    timers.fireAll();
    expect(await pending).toBe('timeout');
    expect((seenSignal as AbortSignal | null)?.aborted).toBe(true);
    await settle();
    expect(log).toContain('unsubscribe');
  });

  it('a hung service worker: deadline → timeout; when it wakes up, no DELETE after the logout', async () => {
    const { browser, log, release } = fakeBrowser({ hangRegistration: true });
    const timers = new ManualTimers();
    let deleted = false;
    const pending = clearBrowserPush({
      browser,
      timers,
      deleteOnServer: async () => {
        deleted = true;
      },
    });
    await settle();
    timers.fireAll();
    expect(await pending).toBe('timeout');
    release();
    await settle();
    expect(deleted).toBe(false);
    expect(log).toContain('unsubscribe');
  });

  it('a quick clear leaves no timer behind', async () => {
    const { browser } = fakeBrowser();
    const timers = new ManualTimers();
    await clearBrowserPush({ browser, timers, deleteOnServer: async () => undefined });
    expect(timers.tasks.size).toBe(0);
  });
});
