'use client';

// `useBrowserNotifications` — «Powiadomienia w przeglądarce» in the header
// (docs/14 §24, docs/35 stage 6). ONE instance per header (<Header> owns it,
// like `useBugbotHandoff`, R2): the bell pill (sm+) and the <UserMenu> item
// (below sm) are two triggers for the same panel and state.
//
// The rules live in the framework-free `lib/push/pushController.ts`; this hook
// feeds it `/auth/me`, the right, the config and the UI language, renders its
// snapshot through `lib/push/state.ts`, and owns the panel's open / focus state.
//
//   * S0 makes no request: `GET /push/config` is enabled only with
//     `push.subscribe` (R2). It is never toasted (`SUPPRESS_GLOBAL_ERROR`, N7);
//     a failure is S1. `staleTime: Infinity` — the config changes with a deploy.
//   * The controller is created in an effect (the server render and the first
//     client render share the initial snapshot: nothing renders until the
//     state is known, N3) and disposed on unmount — timers and listeners go
//     with it.
//   * Every user — carriers and admin included — gets `setContext`: without
//     the right, the controller drops a subscription left in this browser by
//     someone else (docs/35 §6), locally, with no api call.
//   * `LINKED_USERS` is module-level: the «once per tab and user» re-bind
//     (decision 38) must survive StrictMode remounts and the header remounting
//     between route groups.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { DEFAULT_LOCALE, isSupportedLocale, type SupportedLocale } from '@magguarantee/shared';

import {
  getPushConfig,
  sendPushTest,
  subscribePush,
  unsubscribePush,
} from '@/lib/api/push';
import { createBrowserPush } from '@/lib/push/browserPush';
import { detectBrowser, type BrowserKind } from '@/lib/push/detect';
import {
  createPushController,
  type PushController,
  type PushServer,
} from '@/lib/push/pushController';
import {
  INITIAL_PUSH_SNAPSHOT,
  pushStateOf,
  pushStatusOf,
  type PushConfigState,
  type PushSnapshot,
  type PushStateId,
  type PushStatus,
} from '@/lib/push/state';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { ME_QUERY_KEY, useAuth } from './useAuth';
import { useCan } from './useCan';

export { PUSH_TEST_TIMEOUT_MS } from '@/lib/push/pushController';

export const PUSH_CONFIG_KEY = ['push', 'config'] as const;

/** Users this tab already re-bound the subscription for (decision 38). */
const LINKED_USERS = new Set<string>();

const PUSH_SERVER: PushServer = {
  subscribe: subscribePush,
  unsubscribe: (endpoint) => unsubscribePush(endpoint),
  test: sendPushTest,
};

const noopSubscribe = (): (() => void) => () => undefined;
const initialSnapshot = (): PushSnapshot => INITIAL_PUSH_SNAPSHOT;

/** Which description the panel shows (§24.2). */
export type BrowserNotificationsAudience = 'eksport' | 'weryfikator' | 'generic';

export type PanelOpener = 'pill' | 'menu';

export interface UseBrowserNotificationsResult {
  state: PushStateId;
  /** The pill's status; `null` — render nothing (S0, S1, S2). */
  status: PushStatus | null;
  snapshot: PushSnapshot;
  browser: BrowserKind;
  audience: BrowserNotificationsAudience;
  /** `{name}` of `on.scope`. */
  userName: string;
  panelOpen: boolean;
  openedFrom: PanelOpener;
  panelId: string;
  titleId: string;
  pillRef: RefObject<HTMLButtonElement | null>;
  /** The pill's click: open / close. */
  togglePanel: () => void;
  /** The <UserMenu> item (below sm); `returnFocusTo` gets the focus back on Esc. */
  openFromMenu: (returnFocusTo: HTMLElement | null) => void;
  /** `restoreFocus` — Esc: back to the pill or the <UserMenu> button (§24.7). */
  closePanel: (restoreFocus: boolean) => void;
  /** Call straight from `onClick` (R4: the permission request is its first call). */
  enable: () => void;
  disable: () => void;
  sendTest: () => void;
  reconnect: () => void;
}

interface Options {
  /** R11 — the panel and the BugBot error hang in the same spot: opening one dismisses the other. */
  onPanelOpen?: () => void;
}

export function useBrowserNotifications({ onPanelOpen }: Options = {}): UseBrowserNotificationsResult {
  const qc = useQueryClient();
  const { user } = useAuth();
  const canSubscribe = useCan('push.subscribe');
  const rawLocale = useLocale();
  const locale: SupportedLocale = isSupportedLocale(rawLocale) ? rawLocale : DEFAULT_LOCALE;

  const configQ = useQuery({
    queryKey: PUSH_CONFIG_KEY,
    queryFn: getPushConfig,
    enabled: canSubscribe,
    staleTime: Infinity,
    retry: false,
    meta: SUPPRESS_GLOBAL_ERROR,
  });

  const [controller, setController] = useState<PushController | null>(null);
  useEffect(() => {
    const created = createPushController({
      browser: createBrowserPush(),
      server: PUSH_SERVER,
      linked: LINKED_USERS,
      onNotConfigured: () => {
        void qc.invalidateQueries({ queryKey: PUSH_CONFIG_KEY });
      },
      onSessionStale: () => {
        void qc.invalidateQueries({ queryKey: ME_QUERY_KEY });
      },
    });
    setController(created);
    return () => created.dispose();
  }, [qc]);

  const snapshot = useSyncExternalStore(
    controller ? controller.subscribe : noopSubscribe,
    controller ? controller.getSnapshot : initialSnapshot,
    initialSnapshot,
  );

  const userId = user?.id ?? null;
  const vapidPublicKey = configQ.data?.enabled ? configQ.data.vapidPublicKey : null;
  useEffect(() => {
    controller?.setContext({ userId, canSubscribe, vapidPublicKey, locale });
  }, [controller, userId, canSubscribe, vapidPublicKey, locale]);

  const config: PushConfigState = configQ.data
    ? configQ.data.enabled
      ? 'enabled'
      : 'disabled'
    : configQ.isError
      ? 'error'
      : 'pending';
  const state = pushStateOf({ ...snapshot, canSubscribe, config });
  const status = pushStatusOf(state);

  // ─── Panel ──────────────────────────────────────────────
  const [panelOpen, setPanelOpen] = useState(false);
  const [openedFrom, setOpenedFrom] = useState<PanelOpener>('pill');
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const panelId = useId();
  const titleId = useId();
  const onPanelOpenRef = useRef(onPanelOpen);
  useEffect(() => {
    onPanelOpenRef.current = onPanelOpen;
  }, [onPanelOpen]);

  const open = useCallback(
    (from: PanelOpener, returnFocusTo: HTMLElement | null) => {
      returnFocusRef.current = returnFocusTo;
      setOpenedFrom(from);
      setPanelOpen(true);
      onPanelOpenRef.current?.();
      controller?.panelOpened();
    },
    [controller],
  );

  const closePanel = useCallback(
    (restoreFocus: boolean) => {
      setPanelOpen(false);
      controller?.panelClosed();
      if (restoreFocus) returnFocusRef.current?.focus();
    },
    [controller],
  );

  const togglePanel = useCallback(() => {
    if (panelOpen) closePanel(false);
    else open('pill', pillRef.current);
  }, [panelOpen, closePanel, open]);

  const openFromMenu = useCallback(
    (returnFocusTo: HTMLElement | null) => open('menu', returnFocusTo),
    [open],
  );

  // Nothing to show any more (the right revoked, the config off): the panel goes too.
  useEffect(() => {
    if (status === null && panelOpen) {
      setPanelOpen(false);
      controller?.panelClosed();
    }
  }, [status, panelOpen, controller]);

  // Detected on the client only (the pill never renders on the server).
  const [browser, setBrowser] = useState<BrowserKind>('other');
  useEffect(() => {
    setBrowser(detectBrowser(navigator));
  }, []);

  // scope: a description of the user TYPE (the panel text), not a right.
  const audience: BrowserNotificationsAudience =
    user?.role === 'eksport' ? 'eksport' : user?.role === 'weryfikator' ? 'weryfikator' : 'generic';

  const enable = useCallback(() => controller?.enable(), [controller]);
  const disable = useCallback(() => controller?.disable(), [controller]);
  const sendTest = useCallback(() => controller?.sendTest(), [controller]);
  const reconnect = useCallback(() => controller?.reconnect(), [controller]);

  return {
    state,
    status,
    snapshot,
    browser,
    audience,
    userName: user?.name ?? '',
    panelOpen,
    openedFrom,
    panelId,
    titleId,
    pillRef,
    togglePanel,
    openFromMenu,
    closePanel,
    enable,
    disable,
    sendTest,
    reconnect,
  };
}
