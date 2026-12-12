'use client';

// Shared app-header for every authenticated route group. Renders the brand
// (logo + app name), language + theme toggles, and the <UserMenu>. The
// optional `leftSlot` is used by shells that need a burger / nav-trigger
// inside the header (Phase 4 employee panel on mobile — see <EmployeeShell>).
//
// BugBot «Zgłoś problem» / «Zgłoś pomysł» (off unless
// NEXT_PUBLIC_BUGBOT_ENABLED): the header owns the ONE handoff instance and
// hands it to both triggers — <BugbotButtons> pills from `lg`, <UserMenu>
// items below `lg` — so they share the pending state and the inline error.
//
// «Powiadomienia w przeglądarce» (docs/14 §24, docs/35 stage 6): same pattern —
// the header owns ONE `useBrowserNotifications` instance for the bell pill
// (`sm` up) and the <UserMenu> item (below `sm`). The pill is the FIRST item
// of the right-hand block: it is the latest conditional element (it appears
// after a request), so nothing to its right moves when it does (§24.1). The
// hook runs for every signed-in user: without `push.subscribe` it makes no
// request and only drops a push subscription another account left in this
// browser (docs/35 §6).

import Image from 'next/image';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Role } from '@magguarantee/shared';

import { BrowserNotificationsButton } from '@/components/browser-notifications/BrowserNotificationsButton';
import { LanguageToggle } from '@/components/ui/LanguageToggle';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { effectivePermissionsOf } from '@/lib/auth/permissions';
import { useAuth } from '@/lib/hooks/useAuth';
import { useBrowserNotifications } from '@/lib/hooks/useBrowserNotifications';
import { useBugbotHandoff } from '@/lib/hooks/useBugbotHandoff';
import { landingFor } from '@/lib/roles';

import { BugbotButtons } from './BugbotButtons';
import { HEADER_CONTAINER_CLASS, type HeaderWidth } from './headerWidth';
import { UserMenu } from './UserMenu';

interface HeaderProps {
  /** Rendered at the very left of the header, before the brand. Use for a
   *  mobile burger / nav-trigger that opens a sidebar drawer. */
  leftSlot?: ReactNode;
  /**
   * The inner container's width (docs/14 §27.3): `default` — `max-w-7xl`, as
   * every internal shell; `wide` — `max-w-screen-2xl`, the carrier portal only
   * (<CarrierShell>), on the left edge of its tabs and pages.
   */
  width?: HeaderWidth;
}

export function Header({ leftSlot, width = 'default' }: HeaderProps = {}) {
  const t = useTranslations('app');
  const { user } = useAuth();
  const bugbot = useBugbotHandoff(user ? effectivePermissionsOf(user) : null);
  // R11 — the panel and the BugBot error hang in the same spot: opening the
  // panel dismisses the error.
  const notifications = useBrowserNotifications({ onPanelOpen: bugbot.dismissError });

  // The logo doubles as the home link — resolves to the role's landing path
  // (a real page, so there is no redirect loop: eksport → the delegations
  // board `/eksport/delegations`, weryfikator → the km board `/weryfikator/km`;
  // `lib/roles.ts` ROLE_LANDING). Anonymous: inert logo.
  // scope: a landing is per panel role, not a right.
  const homeHref = user ? landingFor(user.role as Role) : undefined;
  const logo = (
    <Image
      src="/logo.svg"
      alt="myfloat"
      width={160}
      height={48}
      unoptimized
      className="h-8 w-auto dark:brightness-110"
    />
  );

  // Top chrome layer at `z-30` — strictly ABOVE the sub-navs (e.g.
  // <CarrierTabs>, which sticks at `top-16 z-20` with its own `backdrop-blur`
  // stacking context). The two are siblings; at equal z-index the later-in-DOM
  // sub-nav would paint over the header — and over the <UserMenu> dropdown,
  // which lives INSIDE the header's stacking context and so cannot escape a
  // `z-20` header to clear a `z-20` sub-nav. Lifting the header to `z-30` keeps
  // the dropdown above the sub-nav band. Hierarchy: header z-30 > sub-nav z-20
  // > page content z-10; modals portal to body at z-40/z-50 and still cover it.
  return (
    <header className="sticky top-0 z-30 bg-card/90 backdrop-blur border-b border-border">
      <div className={HEADER_CONTAINER_CLASS[width]}>
        <div className="flex items-center gap-3">
          {leftSlot}
          {homeHref ? (
            <Link
              href={homeHref}
              aria-label={t('name')}
              className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {logo}
            </Link>
          ) : (
            logo
          )}
          <span className="hidden md:inline-block h-6 w-px bg-border" aria-hidden />
          <span className="hidden md:inline text-[15px] font-extrabold text-text tracking-tight">
            {t('name')}
          </span>
        </div>

        {/* `relative self-stretch`: full bar height, so <BugbotButtons>' inline
            error and the notifications panel (absolute, `top-full`) hang right
            below the header border. */}
        <div className="relative self-stretch flex items-center gap-2 sm:gap-3">
          {user && <BrowserNotificationsButton notifications={notifications} />}
          {user && <BugbotButtons handoff={bugbot} />}
          <LanguageToggle />
          <ThemeToggle />
          {user && <UserMenu user={user} bugbot={bugbot} notifications={notifications} />}
        </div>
      </div>
    </header>
  );
}
