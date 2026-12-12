'use client';

// «Powiadomienia w przeglądarce» as a <UserMenu> item — the below-`sm` trigger
// (docs/14 §24.2, N4): on phones the header has no room for the pill. Same
// hook instance as the pill (owned by <Header>): a click closes the menu and
// opens the SAME panel; the focus goes to its heading, and Esc brings it back
// to the <UserMenu> button. Not rendered from `sm` up (the pill is there).

import { useTranslations } from 'next-intl';
import type { RefObject } from 'react';

import type { UseBrowserNotificationsResult } from '@/lib/hooks/useBrowserNotifications';
import { cn } from '@/lib/utils';

import { BROWSER_NOTIFICATIONS_ICON } from './BrowserNotificationsButton';

interface BrowserNotificationsMenuItemProps {
  notifications: UseBrowserNotificationsResult;
  /** Closes the surrounding menu. */
  onSelect: () => void;
  /** The <UserMenu> button — the focus returns there on Esc. */
  menuButtonRef: RefObject<HTMLButtonElement | null>;
}

export function BrowserNotificationsMenuItem({
  notifications,
  onSelect,
  menuButtonRef,
}: BrowserNotificationsMenuItemProps) {
  const t = useTranslations('browserNotifications');
  const { status, openFromMenu } = notifications;

  if (status === null) return null;

  const Icon = BROWSER_NOTIFICATIONS_ICON[status];

  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        onSelect();
        openFromMenu(menuButtonRef.current);
      }}
      className={cn(
        'sm:hidden w-full text-left rounded-[8px] px-3 py-2 flex items-center gap-2 max-sm:min-h-11',
        'hover:bg-input transition-colors font-semibold',
      )}
    >
      <Icon size={14} aria-hidden className="shrink-0" />
      <span className="min-w-0">{t('title')}</span>
      <span className="ml-auto shrink-0 text-[11px] font-medium text-text-sub">
        {t(`status.${status}`)}
      </span>
    </button>
  );
}
