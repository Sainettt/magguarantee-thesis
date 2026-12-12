'use client';

// Phase 4 — left sidebar for the employee shell. Renders the role-filtered
// nav list passed from the server-component layout. The mobile drawer's
// open/close state is owned by the parent shell (the burger button lives
// inside <Header>'s leftSlot), so this component only renders the
// permanent sidebar + the <Sheet> body — no internal toggle button.
//
// Lucide icon components aren't serialisable across the server/client
// boundary, so each nav item carries an `iconName` string and we map it
// back to the Lucide component locally via `ICONS`.
//
// Layout:
//   - md+ : permanent left sidebar, 240px wide, sticky next to <main>.
//   - <md : drawer opened by the parent's burger. Same `<Sheet>` primitive
//           Phase 2 uses for edit forms.
//
// Active-state matching prefers the entry whose href is the *longest*
// prefix of the current pathname; this prevents short-prefix entries
// from lighting up for unrelated child routes.

import {
  Activity,
  ArrowLeftRight,
  BellRing,
  Building2,
  Container,
  FileCheck2,
  FileText,
  Gauge,
  HeartHandshake,
  History,
  KeyRound,
  LayoutDashboard,
  MapPin,
  RefreshCw,
  Satellite,
  Settings2,
  SlidersHorizontal,
  Truck,
  UserCog,
  Users,
  Users2,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/Sheet';
import { opiekaAttentionCount } from '@/components/opieka/opiekunAttentionModel';
import { pendingPillCount } from '@/lib/documents/verificationQueue';
import { useActiveNavRefresh } from '@/lib/hooks/useActiveNavRefresh';
import { useAlerts } from '@/lib/hooks/useAlerts';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';
import { useDocumentVerificationCount } from '@/lib/hooks/useDocumentVerification';
import { useOpiekunFleet } from '@/lib/hooks/useOpiekunFleet';
import { usePendingDecideCount } from '@/lib/hooks/usePlannerTransfers';
import { cn } from '@/lib/utils';

/** Nav key of the «Moja opieka» entry — the one that carries the count pill. */
const OPIEKA_NAV_KEY = 'opieka';

/** Nav key of the «Alerty» entry — carries a red expiring-docs count pill. */
const ALERTS_NAV_KEY = 'alerts';

/** Nav key of «Przekazania» — admin-only pending pill (docs/14 §17.4.3). */
const TRANSFERS_NAV_KEY = 'transfers';

/** Nav key of «Weryfikacja dokumentów» — red pending-files pill (docs/14 §19.4 C.2). */
const DOCUMENT_VERIFICATION_NAV_KEY = 'document-verification';

/** Plain-JSON shape passed from the server-component layout. */
export interface NavItem {
  key: string;
  href: string;
  labelKey: string;
  /** Name of a Lucide icon component — resolved client-side via `ICONS`. */
  iconName: string;
}

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard,
  FileText,
  Building2,
  Truck,
  Users,
  Container,
  Settings2,
  Gauge,
  UserCog,
  History,
  Activity,
  KeyRound,
  HeartHandshake,
  MapPin,
  Users2,
  BellRing,
  ArrowLeftRight,
  FileCheck2,
  // docs/14 §20.10 — admin «Ustawienia».
  SlidersHorizontal,
  // docs/14 §20.9.1 — «Urządzenia GPS».
  Satellite,
};

interface EmployeeSidebarProps {
  items: readonly NavItem[];
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
}

export function EmployeeSidebar({
  items,
  mobileOpen,
  onMobileOpenChange,
}: EmployeeSidebarProps) {
  const t = useTranslations();
  const pathname = usePathname();
  const { user } = useAuth();
  const { isRefreshing, onActiveNavClick } = useActiveNavRefresh();

  // «Moja opieka» attention count. An opiekun sees the tally of HIS carriers;
  // an admin (2026-11-18, user decision) sees it over EVERY carrier — the same
  // `GET /fleet/opiekun` aggregate the opieka page shows him, so after the
  // carrier import he can see how many still have «Braki danych» or another
  // reason. The query key matches the opieka list page, so on /employee/opieka
  // the data is shared (no extra request).
  // scope: WHOSE carriers the tally covers (his own vs all), not a right —
  // both roles hold `panel.opiekun`.
  const tallyAttention = user?.role === 'opiekun' || user?.role === 'admin';
  const showsOpieka = items.some((l) => l.key === OPIEKA_NAV_KEY);
  const fleetQ = useOpiekunFleet({ enabled: tallyAttention && showsOpieka });
  // ANY reason counts — the non-blocking `pendingFleet` too (docs/37
  // decision 14, docs/14 §19.13.4 BR10): one pill, no separate tally.
  const attentionCount = tallyAttention
    ? opiekaAttentionCount(fleetQ.data?.carriers ?? [])
    : 0;

  // «Alerty» pill — count of documents already invalid OR expiring today
  // (expired + critical); the softer warning/upcoming buckets don't earn a nav
  // badge. Gated (and cache-shared) with the alerts page: `panel.opiekun`
  // (admin + opiekun) only.
  const showsAlerts = items.some((l) => l.key === ALERTS_NAV_KEY);
  const canSeeAlerts = useCan('panel.opiekun');
  const alertsQ = useAlerts({ enabled: showsAlerts && canSeeAlerts });
  const alertsCount = alertsQ.data
    ? alertsQ.data.meta.totals.expired + alertsQ.data.meta.totals.critical
    : 0;

  // «Przekazania» pill — pending planner-transfer requests awaiting a
  // decision. Deciders only (`vehicles.planner_transfer.decide` — in this
  // shell the admin): the opiekun's entry is his own requests list (D5, no
  // pill). Not a notification (R9) — the only signal a request exists.
  // Shares the «Do decyzji» tab's query, so the numbers cannot disagree.
  const showsTransfers = items.some((l) => l.key === TRANSFERS_NAV_KEY);
  const canDecideTransfers = useCan('vehicles.planner_transfer.decide');
  const transfersCount =
    usePendingDecideCount({
      enabled: showsTransfers && canDecideTransfers,
    }) ?? 0;

  // «Weryfikacja dokumentów» pill — every pending file of every carrier (no
  // page filters), `GET /document-verification/count`. Same cache namespace as
  // the queue page (each queue fetch reseeds it), so the two cannot disagree;
  // no polling — window focus, a click on the active item (§14) and every
  // decision refresh it. Hidden while loading and at 0 (`pendingPillCount`).
  const showsVerification = items.some((l) => l.key === DOCUMENT_VERIFICATION_NAV_KEY);
  const canVerify = useCan('carrier_documents.verify');
  const verificationCountQ = useDocumentVerificationCount({
    enabled: showsVerification && canVerify,
  });
  const verificationCount =
    showsVerification && canVerify ? (pendingPillCount(verificationCountQ.data) ?? 0) : 0;

  // Compute one active key per render — the entry whose href is the
  // longest prefix of the current pathname.
  const activeKey = items.reduce<string | null>((best, link) => {
    const matches =
      pathname === link.href || pathname.startsWith(link.href + '/');
    if (!matches) return best;
    if (!best) return link.key;
    const bestHref = items.find((l) => l.key === best)?.href ?? '';
    return link.href.length > bestHref.length ? link.key : best;
  }, null);

  const renderList = (onNavigate?: () => void) => (
    <ul className="flex flex-col gap-0.5 p-2">
      {items.map((link) => {
        const active = link.key === activeKey;
        // Клик по активному пункту = рефреш данных страницы (docs/14 §14) —
        // на время рефетча иконка пункта подменяется крутящимся <RefreshCw>.
        const spinning = active && isRefreshing;
        const Icon = spinning ? RefreshCw : (ICONS[link.iconName] ?? FileText);
        // Per-entry count pill: «Moja opieka» → amber attention tally;
        // «Alerty» → red expired/expiring-today tally; «Przekazania» →
        // `bg-warning-dark` pending-decision tally (D8: white on #c2410c is
        // 5.2:1, on #f97316 only 2.9:1); «Weryfikacja dokumentów» → red
        // pending-files tally. Both red pills are `bg-danger-dark` (docs/14
        // §19.0 D8 / §19.4 C.2: white on #dc2626 is 4.8:1, on #ef4444 only
        // 3.8:1). At most one applies.
        const pill =
          link.key === OPIEKA_NAV_KEY && attentionCount > 0
            ? { count: attentionCount, tone: 'bg-warning', label: t('nav.opiekaAttentionBadge', { count: attentionCount }) }
            : link.key === ALERTS_NAV_KEY && alertsCount > 0
              ? { count: alertsCount, tone: 'bg-danger-dark', label: t('nav.alertsBadge', { count: alertsCount }) }
              : link.key === TRANSFERS_NAV_KEY && transfersCount > 0
                ? { count: transfersCount, tone: 'bg-warning-dark', label: t('nav.transfersBadge', { count: transfersCount }) }
                : link.key === DOCUMENT_VERIFICATION_NAV_KEY && verificationCount > 0
                  ? { count: verificationCount, tone: 'bg-danger-dark', label: t('nav.documentVerificationBadge', { count: verificationCount }) }
                  : null;
        return (
          <li key={link.key}>
            <Link
              href={link.href}
              aria-current={active ? 'page' : undefined}
              title={active ? t('common.refreshHint') : undefined}
              aria-busy={spinning || undefined}
              onClick={(e) => {
                if (active) onActiveNavClick(e);
                onNavigate?.();
              }}
              className={cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-semibold',
                'transition-colors',
                'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
                active
                  ? 'bg-brand-50 text-brand dark:bg-brand/15 dark:text-brand-light'
                  : 'text-text-sub hover:bg-input hover:text-text',
              )}
            >
              <Icon
                size={16}
                aria-hidden
                className={cn(spinning && 'animate-spin')}
              />
              <span className="truncate">{t(link.labelKey)}</span>
              {pill && (
                <span
                  className={cn(
                    'ml-auto inline-flex min-w-[1.25rem] items-center justify-center',
                    'rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums',
                    pill.tone,
                    'text-white',
                  )}
                  aria-label={pill.label}
                  title={pill.label}
                >
                  {pill.count}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  if (items.length === 0) return null;

  return (
    <>
      {/* Desktop permanent sidebar */}
      <aside
        aria-label={t('nav.sectionLabel')}
        className={cn(
          'hidden md:block shrink-0 w-60 border-r border-border bg-card',
          'sticky top-16 self-start h-[calc(100vh-4rem)] overflow-y-auto',
        )}
      >
        <nav>{renderList()}</nav>
      </aside>

      {/* Mobile slide-over. The Phase 2 <Sheet> is right-anchored; a
          left-anchored variant is a follow-up — see report `## Deviations`. */}
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent className="md:hidden" id="employee-mobile-nav">
          <SheetHeader>
            <SheetTitle>{t('nav.sectionLabel')}</SheetTitle>
          </SheetHeader>
          <SheetBody className="px-0 py-2">
            <nav aria-label={t('nav.sectionLabel')}>
              {renderList(() => onMobileOpenChange(false))}
            </nav>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}
