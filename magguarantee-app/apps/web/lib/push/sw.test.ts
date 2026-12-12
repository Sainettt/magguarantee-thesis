// docs/35 stage 6 — `public/sw.js`, run in node through `node:vm` against a
// fake worker global: `self` with `registration`, `clients`, `location`.
// Covers the push → notification mapping (decisions 15, 39), the fallback for
// an unreadable payload, the test signal (docs/14 §24.8 R1) and the click
// navigation (same origin only).

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

const SW_SOURCE = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../public/sw.js'),
  'utf8',
);

const ORIGIN = 'https://magguarantee.example';

interface FakeClient {
  url: string;
  focused: boolean;
  messages: unknown[];
  postMessage(message: unknown): void;
  focus(): Promise<FakeClient>;
  navigate(url: string): Promise<FakeClient | null>;
  navigatedTo: string | null;
  failNavigate?: boolean;
}

function fakeClient(url: string, opts: { focused?: boolean; failNavigate?: boolean } = {}): FakeClient {
  const client: FakeClient = {
    url,
    focused: opts.focused ?? false,
    messages: [],
    navigatedTo: null,
    failNavigate: opts.failNavigate,
    postMessage(message) {
      client.messages.push(message);
    },
    focus() {
      client.focused = true;
      return Promise.resolve(client);
    },
    navigate(target) {
      if (client.failNavigate) return Promise.reject(new TypeError('not controlled'));
      client.navigatedTo = target;
      return Promise.resolve(client);
    },
  };
  return client;
}

type Handler = (event: unknown) => void;

interface Worker {
  handlers: Map<string, Handler>;
  shown: Array<{ title: string; options: Record<string, unknown> }>;
  /** Controlled tabs (`matchAll({ type: 'window' })`). */
  controlled: FakeClient[];
  /** Plus tabs the worker does not control (`includeUncontrolled: true`). */
  uncontrolled: FakeClient[];
  opened: string[];
  matchAllCalls: unknown[];
  claimed: boolean;
  skipped: boolean;
  showFails: boolean;
}

function loadWorker(): Worker {
  const w: Worker = {
    handlers: new Map(),
    shown: [],
    controlled: [],
    uncontrolled: [],
    opened: [],
    matchAllCalls: [],
    claimed: false,
    skipped: false,
    showFails: false,
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, handler: Handler) {
      w.handlers.set(type, handler);
    },
    skipWaiting() {
      w.skipped = true;
      return Promise.resolve();
    },
    registration: {
      showNotification(title: string, options: Record<string, unknown>) {
        if (w.showFails) return Promise.reject(new TypeError('no permission'));
        w.shown.push({ title, options });
        return Promise.resolve();
      },
    },
    clients: {
      claim() {
        w.claimed = true;
        return Promise.resolve();
      },
      matchAll(options: { includeUncontrolled?: boolean }) {
        w.matchAllCalls.push(options);
        return Promise.resolve(
          options.includeUncontrolled ? [...w.controlled, ...w.uncontrolled] : [...w.controlled],
        );
      },
      openWindow(url: string) {
        w.opened.push(url);
        return Promise.resolve(null);
      },
    },
  };
  const context = createContext({ self, URL, Promise });
  runInContext(SW_SOURCE, context, { filename: 'sw.js' });
  return w;
}

/** Dispatches an event with `waitUntil` and waits for the extended promise. */
async function dispatch(w: Worker, type: string, init: Record<string, unknown> = {}): Promise<void> {
  const handler = w.handlers.get(type);
  if (!handler) throw new Error(`no ${type} handler`);
  let pending: Promise<unknown> = Promise.resolve();
  handler({
    ...init,
    waitUntil(p: Promise<unknown>) {
      pending = p;
    },
  });
  await pending.catch(() => undefined);
}

function pushData(value: unknown): { json(): unknown } {
  return {
    json() {
      if (typeof value === 'string') return JSON.parse(value);
      return value;
    },
  };
}

function clickEvent(data: unknown): { notification: { data: unknown; close(): void; closed: boolean } } {
  const notification = {
    data,
    closed: false,
    close() {
      notification.closed = true;
    },
  };
  return { notification };
}

let w: Worker;
beforeEach(() => {
  w = loadWorker();
});

describe('sw.js — lifecycle', () => {
  it('registers no fetch handler (no caching, nothing in front of navigations or SSE)', () => {
    expect(w.handlers.has('fetch')).toBe(false);
    expect([...w.handlers.keys()].sort()).toEqual(['activate', 'install', 'notificationclick', 'push']);
  });

  it('install → skipWaiting, activate → clients.claim', async () => {
    await dispatch(w, 'install');
    await dispatch(w, 'activate');
    expect(w.skipped).toBe(true);
    expect(w.claimed).toBe(true);
  });
});

describe('sw.js — push', () => {
  it('shows the payload with tag, renotify and the url in data', async () => {
    await dispatch(w, 'push', {
      data: pushData({
        title: 'Nowy wyjazd do akceptacji',
        body: 'WGM1234 · Trans-Pol · plan 12.11 08:00',
        url: '/eksport/delegations?open=abc',
        tag: 'delegation-abc',
      }),
    });
    expect(w.shown).toEqual([
      {
        title: 'Nowy wyjazd do akceptacji',
        options: {
          body: 'WGM1234 · Trans-Pol · plan 12.11 08:00',
          tag: 'delegation-abc',
          renotify: true,
          data: { url: '/eksport/delegations?open=abc' },
        },
      },
    ]);
    expect(w.shown[0]?.options).not.toHaveProperty('icon');
  });

  it.each([
    ['no data', undefined],
    ['not JSON', { json: () => JSON.parse('{oops') }],
    ['JSON null', pushData(null)],
    ['an array', pushData([1, 2])],
    ['no title', pushData({ body: 'x', url: '/', tag: 't' })],
    ['an empty title', pushData({ title: '', url: '/', tag: 't' })],
  ])('an unreadable payload (%s) still shows a notification', async (_label, data) => {
    await dispatch(w, 'push', { data });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]).toEqual({
      title: 'MAGGuarantee',
      options: { body: '', tag: 'mt-push', renotify: true, data: { url: '/' } },
    });
  });

  it('a payload without tag still gets one (renotify needs it)', async () => {
    await dispatch(w, 'push', { data: pushData({ title: 'T', body: 'B', url: '/x' }) });
    expect(w.shown[0]?.options).toMatchObject({ tag: 'mt-push', renotify: true });
  });

  it('the test push tells every window — controlled or not — that it arrived', async () => {
    const a = fakeClient(`${ORIGIN}/eksport`);
    const b = fakeClient(`${ORIGIN}/eksport/km`);
    w.controlled = [a];
    w.uncontrolled = [b];
    await dispatch(w, 'push', {
      data: pushData({ title: 'Powiadomienia działają', body: '', url: '/eksport', tag: 'push-test' }),
    });
    expect(w.shown).toHaveLength(1);
    expect(w.matchAllCalls).toEqual([{ type: 'window', includeUncontrolled: true }]);
    expect(a.messages).toEqual([{ type: 'mt:push-test-received' }]);
    expect(b.messages).toEqual([{ type: 'mt:push-test-received' }]);
  });

  it('a wyjazd push sends no test signal', async () => {
    const a = fakeClient(`${ORIGIN}/eksport`);
    w.controlled = [a];
    await dispatch(w, 'push', {
      data: pushData({ title: 'T', body: '', url: '/eksport/delegations?open=1', tag: 'delegation-1' }),
    });
    expect(a.messages).toEqual([]);
    expect(w.matchAllCalls).toEqual([]);
  });

  it('no test signal when the notification could not be shown', async () => {
    const a = fakeClient(`${ORIGIN}/eksport`);
    w.controlled = [a];
    w.showFails = true;
    await dispatch(w, 'push', {
      data: pushData({ title: 'T', body: '', url: '/eksport', tag: 'push-test' }),
    });
    expect(a.messages).toEqual([]);
  });
});

describe('sw.js — notificationclick', () => {
  it('closes the notification, focuses an open tab and navigates it to the url', async () => {
    const tab = fakeClient(`${ORIGIN}/eksport/km`);
    w.controlled = [tab];
    const event = clickEvent({ url: '/eksport/delegations?open=abc' });
    await dispatch(w, 'notificationclick', event);
    expect(event.notification.closed).toBe(true);
    expect(tab.focused).toBe(true);
    expect(tab.navigatedTo).toBe(`${ORIGIN}/eksport/delegations?open=abc`);
    expect(w.opened).toEqual([]);
  });

  it('prefers the focused tab', async () => {
    const a = fakeClient(`${ORIGIN}/eksport`);
    const b = fakeClient(`${ORIGIN}/eksport/km`, { focused: true });
    w.controlled = [a, b];
    await dispatch(w, 'notificationclick', clickEvent({ url: '/eksport/delegations?open=1' }));
    expect(b.navigatedTo).toBe(`${ORIGIN}/eksport/delegations?open=1`);
    expect(a.navigatedTo).toBeNull();
  });

  it('no open tab → opens a window', async () => {
    await dispatch(w, 'notificationclick', clickEvent({ url: '/weryfikator/delegations?open=9' }));
    expect(w.opened).toEqual([`${ORIGIN}/weryfikator/delegations?open=9`]);
  });

  it('a tab on another origin is not reused', async () => {
    const foreign = fakeClient('https://other.example/page');
    w.controlled = [foreign];
    await dispatch(w, 'notificationclick', clickEvent({ url: '/eksport' }));
    expect(foreign.navigatedTo).toBeNull();
    expect(w.opened).toEqual([`${ORIGIN}/eksport`]);
  });

  it('a failed navigation falls back to a new window', async () => {
    const tab = fakeClient(`${ORIGIN}/eksport`, { failNavigate: true });
    w.controlled = [tab];
    await dispatch(w, 'notificationclick', clickEvent({ url: '/eksport/delegations?open=2' }));
    expect(w.opened).toEqual([`${ORIGIN}/eksport/delegations?open=2`]);
  });

  it.each([
    ['protocol-relative //evil.host', '//evil.host/phish'],
    ['an absolute foreign URL', 'https://evil.host/phish'],
    ['javascript:', 'javascript:alert(1)'],
    ['a non-string', 42],
    ['an empty string', ''],
  ])('%s is refused — the app root opens instead', async (_label, url) => {
    await dispatch(w, 'notificationclick', clickEvent({ url }));
    expect(w.opened).toEqual([`${ORIGIN}/`]);
  });

  it('no data at all → the app root', async () => {
    await dispatch(w, 'notificationclick', clickEvent(null));
    expect(w.opened).toEqual([`${ORIGIN}/`]);
  });

  it('an absolute URL on this origin is accepted', async () => {
    await dispatch(w, 'notificationclick', clickEvent({ url: `${ORIGIN}/eksport/delegations` }));
    expect(w.opened).toEqual([`${ORIGIN}/eksport/delegations`]);
  });
});
