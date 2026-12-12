'use client';

// The «Powiadomienia w przeglądarce» panel (docs/14 §24.2–§24.5, a11y §24.7).
// A disclosure region, not a portal or a modal: it hangs under the header at
// the right content edge, focus is never trapped. Closes on Esc (focus back to
// whoever opened it), on a pointerdown outside it and outside the pill, and on
// a second click on the pill. No toasts anywhere (N7): every result shows
// here — the badge (live region) and the test result block (live region).

import { AlertCircle, CheckCircle2, Info, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, type ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { LockNotice } from '@/components/ui/LockNotice';
import type { UseBrowserNotificationsResult } from '@/lib/hooks/useBrowserNotifications';
import { blockedStepsFor } from '@/lib/push/detect';
import { isOnState, type EnableFailure, type PushTest } from '@/lib/push/state';

interface BrowserNotificationsPanelProps {
  notifications: UseBrowserNotificationsResult;
}

const ENABLE_ERROR_KEY: Record<EnableFailure, string> = {
  browser: 'errors.browser',
  save: 'errors.save',
  serviceNotSupported: 'errors.serviceNotSupported',
};

/** B4 recipe without the absolute positioning: neutral text, the danger colour only on the edge and the icon. */
function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-danger/50 bg-card px-3 py-2">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-danger" aria-hidden />
      <div role="alert" className="min-w-0 space-y-1 text-[13px] font-semibold text-text">
        {children}
      </div>
    </div>
  );
}

function Spinner({ size }: { size: number }) {
  return <Loader2 size={size} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />;
}

export function BrowserNotificationsPanel({ notifications }: BrowserNotificationsPanelProps) {
  const t = useTranslations('browserNotifications');
  const {
    state,
    status,
    snapshot,
    browser,
    audience,
    userName,
    openedFrom,
    panelId,
    titleId,
    pillRef,
    closePanel,
    enable,
    disable,
    sendTest,
    reconnect,
  } = notifications;
  const panelRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const hintId = useId();
  const dismissedId = useId();

  // Opened from the <UserMenu> item: its trigger went away with the menu, so
  // the focus lands on the heading (§24.7). From the pill it stays on the pill.
  useEffect(() => {
    if (openedFrom === 'menu') titleRef.current?.focus();
  }, [openedFrom]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closePanel(true);
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node | null;
      if (target && (panelRef.current?.contains(target) || pillRef.current?.contains(target))) return;
      closePanel(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [closePanel, pillRef]);

  const { action, test, permission } = snapshot;
  const brave = browser === 'brave';
  const busy = state === 'S8' || state === 'S11';
  const on = isOnState(state);

  let body: ReactNode = null;

  if (state === 'S3') {
    body = <LockNotice icon={Info}>{t('unsupported.body')}</LockNotice>;
  } else if (state === 'S16') {
    body = <LockNotice icon={Info}>{t('errors.unavailable')}</LockNotice>;
  } else if (state === 'S7') {
    const steps = blockedStepsFor(browser);
    body = (
      <>
        <p className="text-sm text-text">{t('blocked.intro')}</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-text">
          <li>{t(`blocked.${steps}.step1`)}</li>
          <li>{t(`blocked.${steps}.step2`)}</li>
        </ol>
        <p className="text-xs text-text-sub">{t('blocked.footnote')}</p>
      </>
    );
  } else if (on) {
    const testBusy = test.kind === 'sending' || test.kind === 'reconnecting';
    const testDisabled = busy || testBusy || test.kind === 'waiting' || test.kind === 'rateLimited';
    body = (
      <>
        <p className="text-xs text-text-sub">{t('on.scope', { name: userName })}</p>
        {action.kind === 'disableFailed' && <ErrorBox>{t('errors.disable')}</ErrorBox>}
        <div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              onClick={sendTest}
              disabled={testDisabled}
              aria-busy={test.kind === 'sending' || undefined}
            >
              {test.kind === 'sending' && <Spinner size={14} />}
              {t('actions.test')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-sm:h-11"
              onClick={disable}
              disabled={busy || testBusy}
              aria-busy={state === 'S11' || undefined}
            >
              {state === 'S11' ? (
                <>
                  <Spinner size={14} />
                  {t('actions.disabling')}
                </>
              ) : (
                t('actions.disable')
              )}
            </Button>
          </div>
          {/* Always mounted while «on», so a result appearing inside it is announced. */}
          <div aria-live="polite">
            <TestResult test={test} brave={brave} onReconnect={reconnect} />
          </div>
        </div>
      </>
    );
  } else {
    // Off: S4, S5, S6, S8, S9.
    const failure = action.kind === 'enableFailed' ? action.reason : null;
    const showButton = failure !== 'serviceNotSupported';
    const describedBy = [state === 'S6' ? dismissedId : null, hintId].filter(Boolean).join(' ');
    body = (
      <>
        {state === 'S6' && (
          <LockNotice icon={Info} id={dismissedId}>
            {t('off.dismissed')}
          </LockNotice>
        )}
        {failure !== null && (
          <ErrorBox>
            <p>{t(ENABLE_ERROR_KEY[failure])}</p>
            {failure === 'browser' && brave && <p>{t('errors.brave')}</p>}
          </ErrorBox>
        )}
        {showButton && (
          <div className="space-y-1.5">
            <Button
              type="button"
              className="w-full"
              onClick={enable}
              disabled={busy}
              aria-busy={busy || undefined}
              aria-describedby={describedBy}
            >
              {busy ? (
                <>
                  <Spinner size={16} />
                  {t('actions.enabling')}
                </>
              ) : failure !== null ? (
                t('actions.retry')
              ) : (
                t('actions.enable')
              )}
            </Button>
            <p id={hintId} className="text-xs text-text-sub">
              {permission === 'granted' ? t('off.grantedHint') : t('off.promptHint')}
            </p>
          </div>
        )}
      </>
    );
  }

  return (
    <section
      ref={panelRef}
      id={panelId}
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      className="absolute right-0 top-full z-30 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-5rem)] space-y-3 overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-modal"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} ref={titleRef} tabIndex={-1} className="text-sm font-bold text-text focus:outline-none">
          {t('title')}
        </h2>
        <div aria-live="polite" aria-atomic="true" className="shrink-0">
          {status !== null && state !== 'S16' && (
            <Badge variant={status === 'on' ? 'success' : 'muted'}>{t(`status.${status}`)}</Badge>
          )}
        </div>
      </div>
      <p className="text-xs text-text-sub">{t(`description.${audience}`)}</p>
      {body}
    </section>
  );
}

interface TestResultProps {
  test: PushTest;
  brave: boolean;
  onReconnect: () => void;
}

/** The result block under the «on» actions (§24.5): nothing while idle / sending. */
function TestResult({ test, brave, onReconnect }: TestResultProps) {
  const t = useTranslations('browserNotifications');

  const reconnectButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="max-sm:h-11"
      onClick={onReconnect}
      disabled={test.kind === 'reconnecting'}
      aria-busy={test.kind === 'reconnecting' || undefined}
    >
      {test.kind === 'reconnecting' && <Spinner size={14} />}
      {t('actions.reconnect')}
    </Button>
  );

  let content: ReactNode;
  switch (test.kind) {
    case 'waiting':
      content = (
        <p className="flex items-start gap-2 text-sm text-text">
          <span className="mt-0.5 text-text-sub">
            <Spinner size={14} />
          </span>
          {t('test.waiting')}
        </p>
      );
      break;
    case 'received':
      content = (
        <>
          <p className="flex items-start gap-2 text-sm">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success-dark dark:text-success" aria-hidden />
            <span className="font-semibold text-text">{t('test.received')}</span>
          </p>
          <p className="text-xs text-text-sub">{t('test.receivedHint')}</p>
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-text-sub">
            <li>{t('test.windowsDnd')}</li>
            <li>{t('test.windowsApp')}</li>
            <li>{t('test.browserClosed')}</li>
          </ul>
        </>
      );
      break;
    case 'timeout':
      content = (
        <>
          <p className="flex items-start gap-2 text-sm text-text">
            <Info size={16} className="mt-0.5 shrink-0 text-text-sub" aria-hidden />
            {t('test.timeout')}
          </p>
          <p className="text-xs text-text-sub">{t('test.timeoutHint')}</p>
          {brave && <p className="text-xs text-text-sub">{t('errors.brave')}</p>}
          {reconnectButton}
        </>
      );
      break;
    case 'relinkFailed':
      content = (
        <>
          <ErrorBox>{t('test.relinkFailed')}</ErrorBox>
          {reconnectButton}
        </>
      );
      break;
    case 'reconnecting':
      content = reconnectButton;
      break;
    case 'rateLimited':
      content = (
        <p className="flex items-start gap-2 text-sm text-text">
          <Info size={16} className="mt-0.5 shrink-0 text-text-sub" aria-hidden />
          {t('test.rateLimited')}
        </p>
      );
      break;
    case 'failed':
      content = <ErrorBox>{t('test.failed')}</ErrorBox>;
      break;
    case 'reconnected':
      content = (
        <p className="flex items-start gap-2 text-sm text-text">
          <Info size={16} className="mt-0.5 shrink-0 text-text-sub" aria-hidden />
          {t('test.reconnected')}
        </p>
      );
      break;
    default:
      return null;
  }

  return <div className="mt-3 space-y-2 border-t border-border pt-3">{content}</div>;
}
