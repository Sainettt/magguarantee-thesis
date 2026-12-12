'use client';

// «Powiadomienia w przeglądarce» — the bell pill in the header (docs/14 §24.2,
// N1–N4). Rendered FIRST in the header's right-hand block and only once the
// state is known (N3): it appears without moving anything to its right. Its
// icon is the state (N2) — no counter, no dot, no colour: this is a browser
// setting, not a notification centre.
//
// From `sm` up the pill is the trigger; below `sm` the same panel opens from
// the <UserMenu> item (<BrowserNotificationsMenuItem>, N4). The panel lives
// here either way — absolutely positioned against the header's right-hand
// block, like the BugBot error — so it renders for both triggers.

import { BellOff, BellPlus, BellRing, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { UseBrowserNotificationsResult } from '@/lib/hooks/useBrowserNotifications';
import type { PushStatus } from '@/lib/push/state';
import { cn } from '@/lib/utils';

import { BrowserNotificationsPanel } from './BrowserNotificationsPanel';

/** The pill / menu-item icon per status (N2) — shared with <BrowserNotificationsMenuItem>. */
export const BROWSER_NOTIFICATIONS_ICON: Record<PushStatus, LucideIcon> = {
  on: BellRing,
  off: BellPlus,
  blocked: BellOff,
  unsupported: BellOff,
};

interface BrowserNotificationsButtonProps {
  notifications: UseBrowserNotificationsResult;
}

export function BrowserNotificationsButton({ notifications }: BrowserNotificationsButtonProps) {
  const t = useTranslations('browserNotifications');
  const { status, panelOpen, panelId, pillRef, togglePanel } = notifications;

  if (status === null) return null;

  const Icon = BROWSER_NOTIFICATIONS_ICON[status];
  const label = t('trigger.label', { status });

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        onClick={togglePanel}
        aria-expanded={panelOpen}
        aria-controls={panelId}
        aria-label={label}
        title={label}
        className={cn(
          'hidden sm:inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-card/80 backdrop-blur',
          'text-text hover:bg-input aria-expanded:bg-input transition-colors',
          'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
        )}
      >
        <Icon size={16} aria-hidden />
      </button>
      {panelOpen && <BrowserNotificationsPanel notifications={notifications} />}
    </>
  );
}
