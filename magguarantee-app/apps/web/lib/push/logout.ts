// Sign-out drops this browser's push subscription (docs/35 decision 17 and
// §6 «Общий компьютер», docs/14 §24.8 R9). One helper for both exits:
//   * «Wyloguj» in <UserMenu> — `DELETE /push/subscriptions { endpoint }`
//     BEFORE `/auth/logout` (the call needs the session), then
//     `unsubscribe()`. The local unsubscribe happens even when the DELETE
//     fails — the api drops the row on the next send (410);
//   * «Wyloguj» on the forced password change (`/login/change-password`,
//     decision 40) — local `unsubscribe()` only, no api call.
//
// Time-bound (`LOGOUT_PUSH_TIMEOUT_MS`): a hung service worker or api must
// never hold the logout. On the deadline the DELETE is aborted — it must not
// reach the api after `/auth/logout`, where its 401 would start a refresh with
// the revoked cookie — and the local unsubscribe still runs in the background.
//
// `clearBrowserPush` is the injected-I/O core (unit-tested in
// `logout.test.ts`); `clearPushOnLogout` wires the browser and the api.

import { unsubscribePush } from '@/lib/api/push';

import { createBrowserPush } from './browserPush';
import type { PushBrowser, PushTimers } from './pushController';

export const LOGOUT_PUSH_TIMEOUT_MS = 2_000;

export interface ClearBrowserPushDeps {
  /** `null` — push unsupported here (http on a LAN IP, private window): nothing to clear. */
  browser: Pick<PushBrowser, 'getRegistration'> | null;
  /** `DELETE /push/subscriptions`; absent → local only (decision 40). */
  deleteOnServer?: (endpoint: string, signal: AbortSignal) => Promise<unknown>;
  timers?: PushTimers;
  timeoutMs?: number;
}

/**
 * `none` — no subscription in this browser; `cleared` — unsubscribed;
 * `failed` — the browser refused to unsubscribe; `timeout` — the deadline came
 * first (the unsubscribe goes on in the background).
 */
export type ClearBrowserPushOutcome = 'none' | 'cleared' | 'failed' | 'timeout';

const GLOBAL_TIMERS: PushTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export function clearBrowserPush(deps: ClearBrowserPushDeps): Promise<ClearBrowserPushOutcome> {
  const { browser } = deps;
  if (browser === null) return Promise.resolve('none');
  const timers = deps.timers ?? GLOBAL_TIMERS;
  const controller = new AbortController();

  const work = (async (): Promise<ClearBrowserPushOutcome> => {
    const registration = await browser.getRegistration();
    const subscription = registration ? await registration.getSubscription() : null;
    if (subscription === null) return 'none';
    // Past the deadline the logout is already under way: no api call any more.
    if (deps.deleteOnServer && !controller.signal.aborted) {
      try {
        await deps.deleteOnServer(subscription.endpoint, controller.signal);
      } catch {
        // Unsubscribe locally anyway.
      }
    }
    try {
      return (await subscription.unsubscribe()) ? 'cleared' : 'failed';
    } catch {
      return 'failed';
    }
  })().catch((): ClearBrowserPushOutcome => 'failed');

  return new Promise<ClearBrowserPushOutcome>((resolve) => {
    const deadline = timers.setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, deps.timeoutMs ?? LOGOUT_PUSH_TIMEOUT_MS);
    void work.then((outcome) => {
      timers.clearTimeout(deadline);
      resolve(outcome);
    });
  });
}

/**
 * Drops this browser's push subscription on sign-out. `server: true` — also
 * `DELETE` the row first (<UserMenu>); `false` — local only (forced password
 * change, decision 40). Never rejects, resolves within ~2 s.
 */
export function clearPushOnLogout({ server }: { server: boolean }): Promise<ClearBrowserPushOutcome> {
  let browser: PushBrowser | null;
  try {
    browser = createBrowserPush();
  } catch {
    browser = null;
  }
  return clearBrowserPush({
    browser,
    deleteOnServer: server ? (endpoint, signal) => unsubscribePush(endpoint, signal) : undefined,
  });
}
