'use client';

// Phase 5 — opiekun dashboard.
//
// Lists every carrier under the caller's supervision (or every carrier when
// the caller is admin) together with the four-bucket vehicle classification
// (jezdzące / stojące / nieaktywne / potencjalne) and a pre-aggregated totals
// strip up top. Backed by `GET /fleet/opiekun` — see
// `packages/shared/src/schemas/fleet.ts` for the full DTO shape.
//
// This is the client view of the route; the route's own `page.tsx` (same
// directory) gates it server-side with `requirePermission('panel.opiekun',
// { onDenied: 'forbidden' })` — the permission of the nav entry — and the
// edge mirrors the rule (`PATH_PERMISSIONS` in `lib/roles.ts`). A pracownik,
// or an opiekun whose `panel.opiekun` was revoked, gets the «Brak dostępu»
// page instead of this view (UWAGI #17); the API's 403 stays the last layer.
//
// Phase 5.2 redesign — carriers are now rendered as a responsive card grid
// (see `<OpiekunCarrierCard>`) instead of an 8-column DataTable. The KPI
// strip above is unchanged. Whole-card click navigates to the drill-down at
// `/employee/opieka/carriers/[login]` for a per-entity (vehicles / drivers /
// trailers) read-only inspection view.
//
// docs/31 (2026-11-04, docs/14 §20.1 / §20.2.1) — between the tabs and the six
// lifecycle tiles sits `<KontrolaStrip>` (A1–A6 of the whole scope, each cell a
// link into `/employee/opieka/kontrola`). It is not rendered for a scope
// without carriers (the page shows its «Przewoźnicy» empty state instead);
// while the fleet loads it is rendered so the landing does not jump. The
// lifecycle tile of the `aktywna` bucket reads «Z wyjazdem» now (i18n only —
// the api key `aktywna` is unchanged, §6.3.6).
//
// docs/14 §25 (2026-11-23) — a search row (`<OpiekaCarrierSearch>`) between
// the tiles and the grid filters ONLY the card grid, on the client, over the
// loaded `carriers` (firma / nazwa / login / NIP — `opiekaSearchModel.ts`);
// `<KontrolaStrip>` and the six tiles stay totals of the whole scope. The term
// is local state seeded from `?q=` on mount and mirrored into the URL on every
// change with `window.history.replaceState` (Next syncs `useSearchParams`; a
// `router.replace` would fetch the RSC payload per letter): blank → the
// parameter is dropped, the other parameters are kept, no history entry — so
// Back from a carrier card and F5 bring the filtered grid back. An outside
// navigation to this same route with another (or no) `?q=` — the page is not
// remounted then — is taken over into the field. The field is hidden over an
// error without data and over an empty scope; «nothing matches» replaces the
// grid with a `SearchX` state + «Wyczyść filtry». `aria-controls` points at
// the results wrapper, which holds the skeletons, the grid or that state — so
// it exists in every state the field is in. §25.12: the cards get the term
// (`listTerm`) for their drill-down links, so the carrier page's «Wróć do
// listy» returns to this filtered grid, not only the browser's Back.

import {
  Building2,
  CircleParking,
  HeartHandshake,
  PauseCircle,
  SearchX,
  Trash2,
  Truck,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { OpiekunCarrierStats } from '@magguarantee/shared';

import { KpiCard } from '@/components/dashboard/KpiCard';
import { KontrolaStrip } from '@/components/opieka/KontrolaStrip';
import { OpiekaCarrierSearch } from '@/components/opieka/OpiekaCarrierSearch';
import { OpiekaTabsNav } from '@/components/opieka/OpiekaTabsNav';
import OpiekunCarrierCard, {
  OpiekunCarrierCardSkeleton,
} from '@/components/opieka/OpiekunCarrierCard';
import {
  OPIEKA_SEARCH_PARAM,
  filterOpiekaCarriers,
  opiekaLandingState,
  opiekaSearchCount,
  opiekaSearchParamValue,
  opiekaSearchVisible,
  withOpiekaSearchParam,
} from '@/components/opieka/opiekaSearchModel';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { useOpiekunFleet } from '@/lib/hooks/useOpiekunFleet';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { vehiclesListHref } from '@/lib/vehicles-filter';

const NO_CARRIERS: readonly OpiekunCarrierStats[] = [];

/** The `?q=` of the address bar right now (`''` without one). */
function liveSearchParam(): string {
  return new URLSearchParams(window.location.search).get(OPIEKA_SEARCH_PARAM) ?? '';
}

export default function OpiekaView() {
  const t = useTranslations('opieka');
  const tCommon = useTranslations('common');
  const tVehStatus = useTranslations('vehicleStatus');
  const fleetQ = useOpiekunFleet();
  const { data, isLoading } = fleetQ;

  const carriers = data?.carriers ?? NO_CARRIERS;
  const totals = data?.totals;

  // ── §25 search: local term ↔ `?q=` ─────────────────────────────────
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get(OPIEKA_SEARCH_PARAM) ?? '';
  const [query, setQuery] = useState(urlQuery);
  // What our last write left in `?q=` — tells the echo of our own
  // `replaceState` (it reaches `useSearchParams` in a transition, possibly
  // letters behind) from an outside navigation to this same route.
  const writtenRef = useRef(urlQuery);
  const searchRef = useRef<HTMLInputElement>(null);
  const resultsId = useId();

  const updateQuery = useCallback((value: string) => {
    setQuery(value);
    writtenRef.current = opiekaSearchParamValue(value) ?? '';
    const { pathname, search, hash } = window.location;
    const next = `${pathname}${withOpiekaSearchParam(search, value)}${hash}`;
    if (next !== `${pathname}${search}${hash}`) {
      window.history.replaceState(null, '', next);
    }
  }, []);

  useEffect(() => {
    const live = liveSearchParam();
    if (live === writtenRef.current) return;
    writtenRef.current = live;
    setQuery(live);
  }, [urlQuery]);

  const clearSearch = () => {
    updateQuery('');
    searchRef.current?.focus();
  };

  // The grid follows a deferred term (an admin sees every carrier); the field
  // itself stays immediate. Counter, live region and states read the same
  // deferred result, so they never disagree with the cards on screen.
  const deferredQuery = useDeferredValue(query);
  const visibleCarriers = useMemo(
    () => filterOpiekaCarriers(carriers, deferredQuery),
    [carriers, deferredQuery],
  );
  const landing = opiekaLandingState({
    isLoading,
    isError: fleetQ.isError,
    hasData: data !== undefined,
    total: carriers.length,
    shown: visibleCarriers.length,
  });
  const searchCount = opiekaSearchCount(
    landing,
    deferredQuery,
    visibleCarriers.length,
    carriers.length,
  );

  // §6.3.6 — the AUTA tile is the ENABLED fleet: the four idle-clock buckets
  // plus `bezWyjazdu` (no completed wyjazd yet — counted, but deliberately
  // without a tile of its own: a rollout-only state, 2026-11-12). `wylaczone`
  // is excluded, matching the dyspozytor/carrier strips.
  const v = totals?.vehicles;
  const autaEnabled = v
    ? v.aktywne + v.bezWyjazdu + v.stojace + v.nieaktywne + v.doUsuniecia
    : 0;

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="flex flex-col gap-1 mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <p className="text-sm text-text-sub">{t('subtitle')}</p>
      </div>

      {/* Phase 12 — secondary nav: Przewoźnicy (this grid) / Kontrola
          (docs/31) / Porozumienia (watchdog board). Route-backed so every tab
          is deep-linkable. */}
      <OpiekaTabsNav />

      {/* docs/14 §20.2.1 — «Kontrola» strip; hidden only once we KNOW the
          scope has no carriers (§20.4 «Нет перевозчиков»). */}
      {data && carriers.length === 0 ? null : <KontrolaStrip />}

      {/* Totals strip — Przewoźnicy + the delegation-driven 5-state vehicle ramp
          (§6.3.6): AUTA (enabled) · Z WYJAZDEM (was «AKTYWNE», docs/31) · STOJĄCE · DŁUGO STOJĄCE · DO
          USUNIĘCIA. `potencjalne` is dropped; `wylaczone` is omitted here to
          keep the 6-tile grid (the Przewoźnicy tile occupies the 6th slot).
          Always rendered so the layout doesn't jump between loading states.

          §15 — every tile is a DRILL-DOWN link. The two totals open the plain
          lists (the counts are totals, not a filter the list can express); each
          status tile opens the vehicles list pre-filtered to that bucket via
          `?status=`, where the API applies the SAME classification that produced
          the count here — tile and list can't disagree. Both targets are
          ownership-scoped server-side, so an opiekun lands on their own set. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
        <KpiCard
          label={t('totals.carriers')}
          value={totals?.liczbaPrzewoznikow ?? 0}
          tone="purple"
          icon={Building2}
          loading={isLoading}
          href="/employee/carriers"
          ariaLabel={t('totals.openCarriersAria', {
            count: totals?.liczbaPrzewoznikow ?? 0,
          })}
        />
        <KpiCard
          label={t('totals.vehicles')}
          value={autaEnabled}
          tone="neutral"
          icon={Truck}
          loading={isLoading}
          href={vehiclesListHref({})}
          ariaLabel={t('totals.openVehiclesAria', { count: autaEnabled })}
        />
        <KpiCard
          label={tVehStatus('aktywna.tile')}
          value={v?.aktywne ?? 0}
          tone="green"
          icon={Truck}
          loading={isLoading}
          href={vehiclesListHref({ status: 'aktywna' })}
          ariaLabel={t('totals.openStatusAria', {
            label: tVehStatus('aktywna.tile'),
            count: v?.aktywne ?? 0,
          })}
        />
        <KpiCard
          label={tVehStatus('stojaca.tile')}
          value={v?.stojace ?? 0}
          tone="neutral"
          icon={CircleParking}
          loading={isLoading}
          href={vehiclesListHref({ status: 'stojaca' })}
          ariaLabel={t('totals.openStatusAria', {
            label: tVehStatus('stojaca.tile'),
            count: v?.stojace ?? 0,
          })}
        />
        <KpiCard
          label={tVehStatus('nieaktywna.tile')}
          value={v?.nieaktywne ?? 0}
          tone="orange"
          icon={PauseCircle}
          loading={isLoading}
          href={vehiclesListHref({ status: 'nieaktywna' })}
          ariaLabel={t('totals.openStatusAria', {
            label: tVehStatus('nieaktywna.tile'),
            count: v?.nieaktywne ?? 0,
          })}
        />
        <KpiCard
          label={tVehStatus('do_usuniecia.tile')}
          value={v?.doUsuniecia ?? 0}
          tone="red"
          icon={Trash2}
          loading={isLoading}
          href={vehiclesListHref({ status: 'do_usuniecia' })}
          ariaLabel={t('totals.openStatusAria', {
            label: tVehStatus('do_usuniecia.tile'),
            count: v?.doUsuniecia ?? 0,
          })}
        />
      </div>

      {/* Carrier list — Phase 5.2 card grid. Loading renders 6 skeleton
          cards in the same grid layout; empty state replaces the grid
          entirely (per docs/14 § 5.2.7). §25 — the search row sits right
          above it (under the tiles: it filters the grid only), and a term
          that matches nothing replaces the grid with the `SearchX` state. */}
      {opiekaSearchVisible(landing) ? (
        <>
          <OpiekaCarrierSearch
            query={query}
            onQueryChange={updateQuery}
            inputRef={searchRef}
            controlsId={resultsId}
            count={searchCount}
          />
          <div id={resultsId}>
            {landing === 'loading' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <OpiekunCarrierCardSkeleton key={i} />
                ))}
              </div>
            ) : landing === 'noResults' ? (
              <EmptyState
                icon={SearchX}
                title={t('search.noResultsTitle')}
                message={t('search.noResultsMessage')}
                action={
                  <Button type="button" variant="outline" size="sm" onClick={clearSearch}>
                    {tCommon('clearFilters')}
                  </Button>
                }
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
                {visibleCarriers.map((carrier) => (
                  <OpiekunCarrierCard
                    key={carrier.carrierId}
                    carrier={carrier}
                    listTerm={deferredQuery}
                  />
                ))}
              </div>
            )}
          </div>
        </>
      ) : landing === 'error' ? (
        <div className="rounded-xl border border-border bg-card shadow-card">
          <ErrorState {...queryErrorProps(fleetQ)} />
        </div>
      ) : (
        <EmptyState
          icon={HeartHandshake}
          title={t('emptyTitle')}
          message={t('emptyMessage')}
        />
      )}
    </section>
  );
}
