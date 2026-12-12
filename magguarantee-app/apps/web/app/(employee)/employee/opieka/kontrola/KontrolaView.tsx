'use client';

// docs/31 §4 / docs/14 §20.2.4 (2026-11-04) — «Kontrola floty», the opiekun's
// (and admin's) operational control of the portfolio: indicators with
// thresholds and the lists of vehicles to follow up. Client view of
// `/employee/opieka/kontrola`; `page.tsx` gates it with
// `requirePermission('panel.opiekun')`.
//
//   header   «Kontrola floty» + subtitle (opiekun: «Twoi przewoźnicy», admin:
//            «wszyscy przewoźnicy»)
//   tabs     <OpiekaTabsNav> (Przewoźnicy · Kontrola · Porozumienia)
//   filters  search (local) · Przewoźnik · Planista · admin: Opiekun
//   tiles    «Wskaźniki» A1–A3 · «Do wyjaśnienia» A6, A5, A4
//   sections A6 → A5 → A4 (the morning routine: who failed, penalty risk, who
//            to chase) → «Planiści — tydzień» → «Przewoźnicy — porównanie»
//
// State. The URL is the source of truth for the filters, the A6 week and the
// comparison sort (`lib/kontrola/url.ts`), changed with `router.replace` — a
// refinement of the view, not a new destination. The search box and the
// in-section sorts are local. ONE query (`useKontrola`) feeds every tile and
// section; with no filters and the current week its cache entry is the one of
// the landing strip and the tab dot.
//
// Role. The api scopes the data (opiekun → his carriers, admin → all); the
// only role branch here is the admin «Opiekun» filter + column (п. 15) and the
// subtitle. `?opiekun=` is sent for an admin only — for an opiekun it would be
// a 403 for the whole page.
//
// Unknown filter values. A `?carrier=` / `?planista=` / `?opiekun=` that is not
// among the scope's options (another opiekun's carrier — a 403 for the whole
// page —, a deleted one, a hand-edited link) is never sent and never shown;
// once the option lists are current it is dropped from the URL with a toast.

import { HeartHandshake } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ComparisonSection } from '@/components/opieka/kontrola/ComparisonSection';
import { KontrolaFilters } from '@/components/opieka/kontrola/KontrolaFilters';
import {
  KontrolaPageProvider,
  type KontrolaPageState,
} from '@/components/opieka/kontrola/KontrolaPageContext';
import { KontrolaTiles } from '@/components/opieka/kontrola/KontrolaTiles';
import { PlannersSection } from '@/components/opieka/kontrola/PlannersSection';
import { PonizejSection } from '@/components/opieka/kontrola/PonizejSection';
import { PorPostojSection } from '@/components/opieka/kontrola/PorPostojSection';
import { PostojSection } from '@/components/opieka/kontrola/PostojSection';
import { OpiekaTabsNav } from '@/components/opieka/OpiekaTabsNav';
import { EmptyState } from '@/components/ui/EmptyState';
import type { DataTableSort } from '@/components/ui/dataTableSort';
import { isoWeekParam, todayIso } from '@/lib/format/week';
import { useAuth } from '@/lib/hooks/useAuth';
import { useKontrola } from '@/lib/hooks/useKontrola';
import {
  KONTROLA_ANCHOR,
  dropUnknownKontrolaFilters,
  hasKontrolaUrlFilters,
  kontrolaApiQuery,
  kontrolaSearch,
  parseKontrolaUrl,
  resolveWeekStart,
  type KontrolaAnchor,
  type KontrolaFilterKey,
  type KontrolaUrlState,
} from '@/lib/kontrola/url';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

/** Scroll a section into view and move focus to its heading (comparison cells). */
function goToSection(anchor: KontrolaAnchor): void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document
    .getElementById(anchor)
    ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  document.getElementById(`${anchor}-title`)?.focus({ preventScroll: true });
}

export default function KontrolaView() {
  const t = useTranslations('opieka.kontrola');
  const tOpieka = useTranslations('opieka');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const currentWeek = isoWeekParam(todayIso());
  const { user, isLoading: authLoading } = useAuth();
  const isAdmin = user?.role === 'admin';

  // An opiekun's stale `?opiekun=` is ignored (never sent, never written back).
  const parsedUrl = useMemo<KontrolaUrlState>(() => {
    const parsed = parseKontrolaUrl(searchParams, currentWeek);
    return isAdmin ? parsed : { ...parsed, opiekun: null };
  }, [searchParams, currentWeek, isAdmin]);

  // The option lists of the whole scope (week-independent) come with the tab
  // dot's query — the same cache entry, no extra request. They vet the URL
  // filters before the filtered query fires (see the header).
  const scopeQ = useKontrola();
  const scopeOptions = scopeQ.data?.filterOptions;
  const vetted = useMemo<{ state: KontrolaUrlState; dropped: KontrolaFilterKey[] }>(
    () =>
      scopeOptions
        ? dropUnknownKontrolaFilters(parsedUrl, scopeOptions)
        : { state: parsedUrl, dropped: [] },
    [parsedUrl, scopeOptions],
  );
  const url = vetted.state;

  const kontrolaQ = useKontrola(kontrolaApiQuery(url, { isAdmin }), {
    // Wait for the role, or an admin's `?opiekun=` would fire a first,
    // unfiltered request — and, with filters in the URL, for the option lists
    // that vet them (a failed scope query lets the request go as is).
    enabled:
      !authLoading &&
      (!hasKontrolaUrlFilters(parsedUrl) || scopeOptions !== undefined || scopeQ.isError),
  });
  const { data } = kontrolaQ;

  const [search, setSearch] = useState('');

  const replaceUrl = useCallback(
    (patch: Partial<KontrolaUrlState>) => {
      const qs = kontrolaSearch({ ...url, ...patch });
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [url, router, pathname],
  );

  // A cached option list may predate a new carrier: until the scope answer is
  // current an unknown value is only held back (not sent); a current answer
  // that still lacks it drops it from the URL. `replaceUrl` writes the vetted
  // state, so `{}` is the whole patch.
  const droppedKey = vetted.dropped.join(',');
  useEffect(() => {
    if (authLoading || droppedKey === '' || scopeQ.isFetching) return;
    replaceUrl({});
    const labels = droppedKey
      .split(',')
      .map((key) => t(`filters.${key as KontrolaFilterKey}`));
    toast.info(
      t('filters.unknownCleared', { count: labels.length, filters: labels.join(', ') }),
      { id: 'kontrola-unknown-filter' },
    );
  }, [authLoading, droppedKey, scopeQ.isFetching, replaceUrl, t]);

  const clearFilters = useCallback(() => {
    setSearch('');
    // One navigation for every filter param (week and sort are kept).
    replaceUrl({ carrier: null, planista: null, opiekun: null });
  }, [replaceUrl]);

  const setPlanista = useCallback(
    (value: string | null) => replaceUrl({ planista: value }),
    [replaceUrl],
  );

  // The URL is the source of truth for the week, but `router.replace` lands
  // asynchronously: two quick clicks on «‹» would both compute from the same
  // rendered week and the second one would be lost. The navigator therefore
  // renders a local mirror that moves at once and is re-synced from the URL
  // (`resolvedWeekStart` below) whenever that changes — back button included.
  const resolvedWeekStart = resolveWeekStart({
    urlWeek: url.week,
    // A placeholder (`keepPreviousData`) carries the PREVIOUS key's week.
    dataWeekStart: kontrolaQ.isPlaceholderData ? null : data?.week.start,
    today: todayIso(),
  });
  const [weekStart, setWeekStartLocal] = useState(resolvedWeekStart);
  useEffect(() => {
    setWeekStartLocal(resolvedWeekStart);
  }, [resolvedWeekStart]);

  const setWeekStart = useCallback(
    (monday: string) => {
      setWeekStartLocal(monday);
      const key = isoWeekParam(monday);
      replaceUrl({ week: key === currentWeek ? null : key });
    },
    [replaceUrl, currentWeek],
  );

  const focusCarrierSection = useCallback(
    (carrierId: string, anchor: KontrolaAnchor) => {
      replaceUrl({ carrier: carrierId });
      // After the paint: the section is already on the page (the previous
      // rows stay while the filtered ones load — keepPreviousData).
      window.requestAnimationFrame(() => goToSection(anchor));
    },
    [replaceUrl],
  );

  const setSort = useCallback(
    (next: DataTableSort) => replaceUrl({ sort: next }),
    [replaceUrl],
  );

  // A deep link with a section anchor (the landing strip, a bookmark) on a
  // COLD cache: the sections render as skeletons first and grow when the data
  // arrives, so the browser's initial jump lands off target. Re-align once,
  // after the first data. (A warm cache — the usual way in from the strip,
  // same query key — renders the real layout at once; this is then a no-op.)
  const alignedToHashRef = useRef(false);
  useEffect(() => {
    if (!data || alignedToHashRef.current) return;
    alignedToHashRef.current = true;
    const hash = window.location.hash.slice(1);
    if ((Object.values(KONTROLA_ANCHOR) as string[]).includes(hash)) {
      window.requestAnimationFrame(() =>
        document.getElementById(hash)?.scrollIntoView({ block: 'start' }),
      );
    }
  }, [data]);

  const hasFilters = hasKontrolaUrlFilters(url) || search.trim() !== '';

  const pageState = useMemo<KontrolaPageState>(
    () => ({
      data,
      isLoading: !data && !kontrolaQ.isError,
      error: { ...queryErrorProps(kontrolaQ), hasData: data !== undefined },
      search,
      hasFilters,
      clearFilters,
      planista: url.planista,
      setPlanista,
      weekStart,
      setWeekStart,
      focusCarrierSection,
      isAdmin,
    }),
    [
      data,
      kontrolaQ,
      search,
      hasFilters,
      clearFilters,
      url.planista,
      setPlanista,
      weekStart,
      setWeekStart,
      focusCarrierSection,
      isAdmin,
    ],
  );

  const noCarriers = data !== undefined && data.filterOptions.carriers.length === 0;

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="mb-6 flex flex-col gap-1">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">{t('title')}</h1>
        <p className="text-sm text-text-sub">
          {isAdmin ? t('subtitle.admin') : t('subtitle.opiekun')}
        </p>
      </div>

      <OpiekaTabsNav />

      {noCarriers ? (
        // §20.4 «Нет перевозчиков» — the landing's empty state; no tiles, no sections.
        <EmptyState
          icon={HeartHandshake}
          title={tOpieka('emptyTitle')}
          message={tOpieka('emptyMessage')}
        />
      ) : (
        <KontrolaPageProvider value={pageState}>
          <KontrolaFilters
            search={search}
            onSearchChange={setSearch}
            carrier={url.carrier}
            onCarrierChange={(value) => replaceUrl({ carrier: value })}
            planista={url.planista}
            onPlanistaChange={setPlanista}
            opiekun={url.opiekun}
            onOpiekunChange={(value) => replaceUrl({ opiekun: value })}
            options={data?.filterOptions ?? scopeOptions}
            optionsLoading={
              !data && scopeOptions === undefined && !kontrolaQ.isError && !scopeQ.isError
            }
            showOpiekun={isAdmin}
            hasFilters={hasFilters}
            onClear={clearFilters}
          />

          <KontrolaTiles url={url} />

          <div className="space-y-4">
            <PonizejSection />
            <PorPostojSection />
            <PostojSection />
            <PlannersSection />
            <ComparisonSection sort={url.sort} onSortChange={setSort} />
          </div>
        </KontrolaPageProvider>
      )}
    </section>
  );
}
