// The real browser behind `PushBrowser` (`pushController.ts`): Notification,
// the service worker container and the push manager. `null` wherever push
// cannot work — the server render, an insecure context (a LAN IP over http has
// no `navigator.serviceWorker`), a Firefox private window, iOS outside an
// installed PWA — so every caller feature-detects through this one function.

import { decodeBase64Url, stripBase64UrlPadding } from '@magguarantee/shared';

import { isPushSupported, pushEnvironment } from './detect';
import type { PushBrowser, PushBrowserRegistration, PushBrowserSubscription } from './pushController';
import type { PushPermission } from './state';

export const SERVICE_WORKER_URL = '/sw.js';
export const SERVICE_WORKER_SCOPE = '/';

/** The VAPID public key (base64url, as `GET /push/config` sends it) as bytes. */
function applicationServerKey(vapidPublicKey: string): Uint8Array<ArrayBuffer> {
  const body = stripBase64UrlPadding(vapidPublicKey);
  const bytes = body === null ? null : decodeBase64Url(body);
  if (bytes === null) throw new Error('invalid VAPID public key');
  // A copy on a plain ArrayBuffer — what `BufferSource` accepts.
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

function readPermission(): PushPermission {
  const value = Notification.permission;
  return value === 'granted' || value === 'denied' ? value : 'default';
}

function wrapRegistration(registration: ServiceWorkerRegistration): PushBrowserRegistration {
  return {
    getSubscription: () =>
      registration.pushManager.getSubscription() as Promise<PushBrowserSubscription | null>,
    subscribe: (vapidPublicKey) =>
      registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(vapidPublicKey),
      }) as Promise<PushBrowserSubscription>,
  };
}

export function createBrowserPush(): PushBrowser | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  if (!isPushSupported(pushEnvironment(window))) return null;
  const container = navigator.serviceWorker;

  return {
    permission: readPermission,

    async requestPermission() {
      const result = await Notification.requestPermission();
      return result === 'granted' || result === 'denied' ? result : 'default';
    },

    async register() {
      const registration = await container.register(SERVICE_WORKER_URL, {
        scope: SERVICE_WORKER_SCOPE,
        // Always revalidate the script with the server (paired with the
        // `Cache-Control: no-cache` header in next.config.mjs).
        updateViaCache: 'none',
      });
      return wrapRegistration(registration);
    },

    async getRegistration() {
      const registration = await container.getRegistration(SERVICE_WORKER_SCOPE);
      return registration ? wrapRegistration(registration) : null;
    },

    watch(listener) {
      // §24.4: `permissions.query` `change` where supported, and a re-read
      // whenever the tab becomes visible again (the user was in the browser's
      // site settings).
      let cancelled = false;
      let status: PermissionStatus | null = null;
      const onChange = (): void => listener();
      navigator.permissions
        ?.query({ name: 'notifications' })
        .then((s) => {
          if (cancelled) return;
          status = s;
          s.addEventListener('change', onChange);
        })
        .catch(() => undefined);
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') listener();
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        cancelled = true;
        status?.removeEventListener('change', onChange);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },

    onMessage(listener) {
      const onMessage = (event: MessageEvent): void => listener(event.data);
      container.addEventListener('message', onMessage);
      return () => container.removeEventListener('message', onMessage);
    },
  };
}
