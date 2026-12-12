'use client';

// The carrier portal's phone navigation (docs/14 §27.4, docs/42 stage 4) — a
// bar fixed to the bottom of the screen below `md`; from `md` up the sections
// are the top strip (<CarrierTabs>). Both read `useCarrierTabs`, so the
// sections, their conditions, the active rule and the counts are the same.
//
//   - Items: the `bar` sections (Start, Wyjazdy, Wnioski, Flota) as links,
//     then «Więcej». An equal-width row of however many there are
//     (`grid-flow-col auto-cols-fr`): five since docs/42 stage 5 added Start.
//   - «Więcej» — a disclosure button (`aria-expanded` / `aria-controls`) that
//     opens the project <Popover> upward (`align="end"`; the flip and the
//     height cap by `visualViewport` are the popover's own, §26.6) with links
//     to the `more` sections (Porozumienie, Przebieg, Moja firma*, Dokumenty*).
//     Focus goes to the first link on open and back to the button on close
//     (Escape, a pick, the button); a click outside keeps the focus where the
//     user put it. A route change closes the list.
//   - «Więcej» is active while one of its sections is open, and carries the
//     sum of their counts in the worst tone (`moreBadge`).
//   - A click on the active section refreshes its data (§14) — its icon (or
//     «Więcej»'s, for a section behind it) spins meanwhile.
//   - While the on-screen keyboard is open the bar slides away
//     (`translate-y-full`, no animation under reduced motion) and leaves the
//     tab order and the accessibility tree (`aria-hidden` + `inert`).
//
// Layers: `z-30`, like the header (they never meet); dialogs, sheets and the
// popover (`z-40` / `z-50`) cover it. <CarrierShell> pads `<main>` by the bar's
// height so the last control of a page is never under it.

import { Ellipsis, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';

import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/Popover';
import { useActiveNavRefresh } from '@/lib/hooks/useActiveNavRefresh';
import { useCarrierTabs } from '@/lib/hooks/useCarrierTabs';
import { useKeyboardOpen } from '@/lib/hooks/useKeyboardOpen';
import { cn } from '@/lib/utils';

import {
  isCarrierTabActive,
  isMoreActive,
  moreBadge,
  splitCarrierTabs,
} from './carrierTabsConfig';
import { NavCountBadge } from './NavCountBadge';

/** One bar item — a link or the «Więcej» button. */
const ITEM =
  'relative flex w-full min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-semibold leading-tight transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-brand/40';
/** The active item: brand text and a short brand line along its top edge. */
const ITEM_ACTIVE =
  'text-brand before:absolute before:inset-x-3 before:top-0 before:h-0.5 before:rounded-full before:bg-brand';
const ITEM_IDLE = 'text-text-sub hover:text-text';
/** The count sits at the icon's top-right corner. */
const ITEM_BADGE = 'absolute top-1.5 left-1/2 ml-2';

export function CarrierBottomNav() {
  const t = useTranslations('carrier');
  const tCommon = useTranslations('common');
  const { pathname, tabs, badges, labelOf, badgeAriaOf } = useCarrierTabs();
  const { isRefreshing, onActiveNavClick } = useActiveNavRefresh();
  const keyboardOpen = useKeyboardOpen();

  const { bar, more } = splitCarrierTabs(tabs);
  const moreCount = moreBadge(more, badges);
  const moreActive = isMoreActive(more, pathname);

  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  // A route change (a pick, back / forward) closes the list.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  // The first link takes the focus each time the list mounts (= opens).
  const focusOnMount = useCallback((node: HTMLAnchorElement | null) => {
    node?.focus();
  }, []);

  // A pick closes the list and returns the focus to «Więcej» (the link is
  // about to go); a pick of the open section refreshes it instead (§14).
  const onPick = (active: boolean, e: MouseEvent<HTMLAnchorElement>) => {
    if (active) onActiveNavClick(e);
    close(true);
  };

  return (
    <nav
      aria-label={t('tabs.ariaLabel')}
      aria-hidden={keyboardOpen || undefined}
      inert={keyboardOpen || undefined}
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 md:hidden border-t border-border bg-card/95 backdrop-blur',
        'pb-[env(safe-area-inset-bottom)] motion-safe:transition-transform duration-200',
        keyboardOpen && 'translate-y-full',
      )}
    >
      <ul className="grid grid-flow-col auto-cols-fr">
        {bar.map((tab) => {
          const active = isCarrierTabActive(tab, pathname);
          const badge = badges[tab.key];
          const Icon = tab.icon;
          return (
            <li key={tab.href} className="flex">
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                aria-label={badgeAriaOf(tab)}
                title={active ? tCommon('refreshHint') : undefined}
                aria-busy={(active && isRefreshing) || undefined}
                onClick={active ? onActiveNavClick : undefined}
                className={cn(ITEM, active ? ITEM_ACTIVE : ITEM_IDLE)}
              >
                {active && isRefreshing ? (
                  <RefreshCw className="h-5 w-5 shrink-0 animate-spin" aria-hidden />
                ) : (
                  <Icon className="h-5 w-5 shrink-0" aria-hidden />
                )}
                <span className="max-w-full truncate">{labelOf(tab)}</span>
                {badge ? <NavCountBadge badge={badge} className={ITEM_BADGE} /> : null}
              </Link>
            </li>
          );
        })}

        {more.length > 0 ? (
          <li className="flex">
            <Popover
              open={open && !keyboardOpen}
              onOpenChange={(next, reason) => {
                if (next) setOpen(true);
                else close(reason === 'escape');
              }}
            >
              <PopoverAnchor>
                <button
                  ref={buttonRef}
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? listId : undefined}
                  aria-label={
                    moreCount
                      ? t('nav.moreAriaCount', { count: moreCount.count })
                      : t('nav.moreAria')
                  }
                  aria-busy={(moreActive && isRefreshing) || undefined}
                  onClick={() => setOpen((o) => !o)}
                  className={cn(ITEM, moreActive ? ITEM_ACTIVE : ITEM_IDLE)}
                >
                  {moreActive && isRefreshing ? (
                    <RefreshCw className="h-5 w-5 shrink-0 animate-spin" aria-hidden />
                  ) : (
                    <Ellipsis className="h-5 w-5 shrink-0" aria-hidden />
                  )}
                  <span className="max-w-full truncate">{t('nav.more')}</span>
                  {moreCount ? (
                    <NavCountBadge badge={moreCount} className={ITEM_BADGE} />
                  ) : null}
                </button>
              </PopoverAnchor>
              <PopoverContent
                align="end"
                sideOffset={8}
                className="w-60 max-w-[calc(100vw-1rem)] max-h-[var(--popover-available-height)] overflow-y-auto"
              >
                {/* The id lives here: <PopoverContent> takes none. */}
                <ul id={listId} aria-label={t('nav.moreAria')} className="py-1">
                  {more.map((tab, index) => {
                    const active = isCarrierTabActive(tab, pathname);
                    const badge = badges[tab.key];
                    const Icon = tab.icon;
                    return (
                      <li key={tab.href}>
                        <Link
                          ref={index === 0 ? focusOnMount : undefined}
                          href={tab.href}
                          aria-current={active ? 'page' : undefined}
                          aria-label={badgeAriaOf(tab)}
                          title={active ? tCommon('refreshHint') : undefined}
                          onClick={(e) => onPick(active, e)}
                          className={cn(
                            'flex min-h-12 items-center gap-3 px-4 text-sm font-medium transition-colors',
                            'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-brand/40',
                            active
                              ? 'text-brand bg-brand-50 dark:bg-brand/10'
                              : 'text-text hover:bg-input',
                          )}
                        >
                          <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{labelOf(tab)}</span>
                          {badge ? <NavCountBadge badge={badge} /> : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </PopoverContent>
            </Popover>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
