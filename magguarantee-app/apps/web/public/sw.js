/*
 * MAGGuarantee service worker — Web Push only (docs/35 stage 6, docs/14 §24.8).
 *
 * Plain JS, served as-is from /sw.js (scope `/`), registered by
 * `lib/push/browserPush.ts`. Deliberately NO `fetch` handler and NO caches: a
 * fetch handler would sit in front of every navigation and of the live-updates
 * SSE stream (docs/35 stage 3). This worker only shows notifications.
 *
 *   push              → a system notification on EVERY push (decision 15: Chrome
 *                       requires one per push, `userVisibleOnly`), even when the
 *                       payload is unreadable. `tag` + `renotify` (decision 39):
 *                       a repeat for the same wyjazd replaces the notification
 *                       and rings again. The test push (`tag: 'push-test'`) also
 *                       tells every open tab it arrived (R1).
 *   notificationclick → the payload `url`, resolved against this origin and
 *                       refused when it lands elsewhere (`//host` would pass a
 *                       plain «starts with /» check). An open tab of the app is
 *                       focused and navigated; otherwise a new window opens.
 *
 * No icon: `public/` only has the wide logo, which renders badly as one.
 * Unit-tested in node through `node:vm` (`lib/push/sw.test.ts`).
 */
'use strict';

var PUSH_TEST_TAG = 'push-test';
var PUSH_TEST_RECEIVED = 'mt:push-test-received';
/** `renotify` needs a non-empty tag: used when the payload brings none. */
var DEFAULT_TAG = 'mt-push';
var FALLBACK_TITLE = 'MAGGuarantee';

self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', function (event) {
  // Take over the open tabs at once, so `notificationclick` can navigate them.
  event.waitUntil(self.clients.claim());
});

/** The payload `{ title, body, url, tag }`, or `null` when unreadable. Hand-rolled: no Zod here. */
function readPayload(data) {
  if (!data) return null;
  var raw;
  try {
    raw = data.json();
  } catch (e) {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.title !== 'string' || raw.title === '') return null;
  return {
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : '',
    url: typeof raw.url === 'string' ? raw.url : '/',
    tag: typeof raw.tag === 'string' && raw.tag !== '' ? raw.tag : DEFAULT_TAG,
  };
}

function notifyTestReceived() {
  // `includeUncontrolled`: a tab opened before the first registration is not
  // controlled by this worker, and it is the one waiting for the signal.
  return self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then(function (list) {
      list.forEach(function (client) {
        client.postMessage({ type: PUSH_TEST_RECEIVED });
      });
    });
}

self.addEventListener('push', function (event) {
  var payload = readPayload(event.data) || {
    title: FALLBACK_TITLE,
    body: '',
    url: '/',
    tag: DEFAULT_TAG,
  };
  event.waitUntil(
    self.registration
      .showNotification(payload.title, {
        body: payload.body,
        tag: payload.tag,
        renotify: true,
        data: { url: payload.url },
      })
      .then(function () {
        if (payload.tag === PUSH_TEST_TAG) return notifyTestReceived();
        return undefined;
      }),
  );
});

/** Absolute URL on this origin for `url`; the origin's root for anything else. */
function resolveTarget(url) {
  var origin = self.location.origin;
  var root = origin + '/';
  if (typeof url !== 'string' || url === '') return root;
  var parsed;
  try {
    parsed = new URL(url, origin);
  } catch (e) {
    return root;
  }
  return parsed.origin === origin ? parsed.href : root;
}

function sameOrigin(client) {
  try {
    return new URL(client.url).origin === self.location.origin;
  } catch (e) {
    return false;
  }
}

function openWindow(href) {
  return self.clients.openWindow ? self.clients.openWindow(href) : Promise.resolve(null);
}

function focusOrOpen(href) {
  // Controlled tabs only: `navigate()` rejects on a tab this worker does not
  // control. `clients.claim()` makes every open tab of the app controlled.
  return self.clients.matchAll({ type: 'window' }).then(function (list) {
    var tabs = list.filter(sameOrigin);
    var tab =
      tabs.find(function (c) {
        return c.focused;
      }) || tabs[0];
    if (!tab || typeof tab.navigate !== 'function') return openWindow(href);
    // Focus first: Firefox lets a worker focus a window only shortly after
    // the click. A refused focus still navigates; a refused navigation (the
    // tab went away meanwhile) opens a new window.
    return tab
      .focus()
      .then(
        function (focused) {
          return focused || tab;
        },
        function () {
          return tab;
        },
      )
      .then(function (target) {
        return target.navigate(href);
      })
      .catch(function () {
        return openWindow(href);
      });
  });
}

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data;
  var url = data && typeof data === 'object' ? data.url : undefined;
  event.waitUntil(focusOrOpen(resolveTarget(url)));
});
