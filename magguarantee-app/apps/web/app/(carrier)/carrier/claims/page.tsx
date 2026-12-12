'use client';

// Phase 3 — carrier `/claims` list. Server scopes results to the
// authenticated carrier; the UI only adds in-list filters (status,
// vehicle, search by nrZgl).
//
// docs/41 stage 5b (docs/14 §26.9 «Фильтры над таблицами») — the status and
// «Ciągnik» filters are <SearchSelect>s: no visible label (`ariaLabel` = the
// former `aria-label`), «Wszystkie …» a pinned row with `value=""` (SS3), the
// state local as before. A tractor reads as everywhere (§21, found by the
// plate / side number without spaces); a deactivated one keeps its place with
// the muted «Nieaktywny» badge in the open list (instead of the
// « (nieaktywny)» suffix — the «Zespół» rule of §26.7).
//
// docs/42 stage 3 (docs/14 §27.7.2, §27.15) — the search says what the api
// searches («Szukaj: numer, ciągnik, zlecenie», 300 ms, from 2 characters);
// Status, Ciągnik, «Okres wniosku» (`<PeriodFilter>`, the claim period as
// `YYYY-MM-DD`) and «Sortuj» (Najnowsze / Najstarsze, no pinned row) live in
// the address (`?q=&status=&vehicle=&from=&to=&sort=`, empty / default values
// dropped — `lib/carrier/listUrl.ts`); pages of 50 appended by «Pokaż więcej»
// (`useInfiniteClaims`). The card links carry the address, so «Wstecz» of the
// detail returns to the same filters (§25.12).
//
// docs/42 stage 5 (docs/14 §27.7.1) — the two money tiles
// (`<ClaimMoneySummary layout="row">`) between the title and the filters:
// company-wide, not narrowed by the filters below them; their own loading and
// error, apart from the list's.
//
// docs/42 stage 7 (docs/14 §27.7.2, §7.3): «Pobierz CSV» (<ClaimsCsvButton>)
// closes the filter row — right of it from `sm`, its own full-width line on
// the phone; it exports the address filters across every page, and is
// disabled while the list of those filters is empty (decision 2, §27.26).

import { FileText, Plus, SearchX, X } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { ClaimStatusSchema, type ClaimListSort } from '@magguarantee/shared';

import { CarrierPage } from '@/components/carrier/CarrierPage';
import { ClaimCard } from '@/components/carrier/ClaimCard';
import { ClaimsCsvButton } from '@/components/carrier/ClaimsCsvButton';
import { ClaimMoneySummary } from '@/components/carrier/ClaimMoneySummary';
import { ListLoadMore } from '@/components/carrier/ListLoadMore';
import { ListSearchInput } from '@/components/carrier/ListSearchInput';
import { PeriodFilter } from '@/components/carrier/PeriodFilter';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Skeleton } from '@/components/ui/Skeleton';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  CARRIER_CLAIMS_FILTER_PARAMS,
  CARRIER_LIST_SEARCH_DEBOUNCE_MS,
  CARRIER_LIST_SEARCH_MIN_CHARS,
  carrierClaimsQuery,
  claimsSortParam,
  clearFiltersPatch,
  hasCarrierClaimsFilters,
  parseCarrierClaimsFilters,
} from '@/lib/carrier/listUrl';
import { useInfiniteClaims } from '@/lib/hooks/useClaims';
import { useLoadMoreAnnouncement } from '@/lib/hooks/useLoadMoreAnnouncement';
import { useMyFleet } from '@/lib/hooks/useMyFleet';
import { useUrlSearchTerm } from '@/lib/hooks/useUrlSearchTerm';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { vehicleOption } from '@/lib/search/options/vehicleOption';
import { replaceUrlParams } from '@/lib/url/urlParams';

export default function CarrierClaimsListPage() {
  const t = useTranslations('carrier.claims');
  const tStatus = useTranslations('carrier.claims.status');
  const tCommon = useTranslations('common');
  const tSearch = useTranslations('searchSelect');

  // ── Filters in the address (§27.15.2) ──
  const searchParams = useSearchParams();
  const listSearch = searchParams.toString();
  const filters = useMemo(() => parseCarrierClaimsFilters(searchParams), [searchParams]);
  const apiFilters = useMemo(() => carrierClaimsQuery(filters), [filters]);
  const search = useUrlSearchTerm({
    param: 'q',
    minLength: CARRIER_LIST_SEARCH_MIN_CHARS,
    delay: CARRIER_LIST_SEARCH_DEBOUNCE_MS,
  });

  const claimsQ = useInfiniteClaims(apiFilters);
  const { data, isLoading } = claimsQ;
  const { loadMore, announcement } = useLoadMoreAnnouncement(claimsQ, JSON.stringify(apiFilters));
  // Load failure is its own state — never the "no claims yet" empty.
  const showError = !isLoading && claimsQ.isError && !data;

  // Include deactivated vehicles in the filter dropdown — old claims may
  // still reference a vehicle that was sold / deactivated afterwards.
  const fleetQ = useMyFleet({ includeInactive: true });

  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('allStatuses'), pinned: true },
      ...ClaimStatusSchema.options.map((s) => ({ value: s, label: tStatus(s) })),
    ],
    [t, tStatus],
  );
  const sortOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: 'newest', label: t('sort.newest') },
      { value: 'oldest', label: t('sort.oldest') },
    ],
    [t],
  );
  const vehicleOptions = useMemo<SearchSelectOption[]>(() => {
    const inactiveBadge = <Badge variant="muted">{tCommon('inactive')}</Badge>;
    return [
      { value: '', label: t('allVehicles'), pinned: true },
      ...(fleetQ.data?.vehicles ?? []).map((v) =>
        vehicleOption(v, {
          render: (
            <VehicleLabel layout="inline" plateNumber={v.plateNumber} sideNumber={v.sideNumber} />
          ),
          badge: v.active ? undefined : inactiveBadge,
        }),
      ),
    ];
  }, [fleetQ.data, t, tCommon]);

  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const hasActiveFilters = hasCarrierClaimsFilters(filters);
  // The period filter's own «custom inputs open» state goes with «Wyczyść filtry».
  const [periodKey, setPeriodKey] = useState(0);
  // «Wyczyść filtry» narrows nothing back — the chosen order stays.
  const clearFilters = () => {
    search.clear();
    replaceUrlParams(clearFiltersPatch(CARRIER_CLAIMS_FILTER_PARAMS));
    setPeriodKey((k) => k + 1);
  };

  // docs/42 stage 4 (§27.3): the portal frame, the list in the reading column
  // on the common left edge.
  return (
    <CarrierPage>
      <div className="max-w-5xl">
        {/* docs/42 stage 6 (§27.7, P6): the porozumienie reminder strip left
            «Wnioski» — «Start» («Wymaga uwagi») and «Porozumienie» carry it. */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
          <h1 className="text-2xl font-extrabold tracking-tight text-text">
            {t('title')}
          </h1>
          <Link href="/carrier/claims/new">
            <Button size="sm">
              <Plus size={14} />
              {t('newClaim')}
            </Button>
          </Link>
        </div>

        <ClaimMoneySummary layout="row" />

        {/* Phone: the search full width, then Status / Ciągnik / Okres / Sortuj
            two by two (§27.7.2); from `sm` one wrapping row. */}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center mb-4">
          <ListSearchInput
            id="carrier-claims-search"
            value={search.term}
            onChange={search.setTerm}
            placeholder={t('searchPlaceholder')}
          />
          <div className="grid grid-cols-2 gap-2 sm:contents">
            <SearchSelect
              id="carrier-claims-status-filter"
              ariaLabel={t('filterByStatus')}
              className="sm:w-52"
              value={filters.status}
              onChange={(next) => replaceUrlParams({ status: next || null })}
              options={statusOptions}
            />
            <SearchSelect
              id="carrier-claims-vehicle-filter"
              ariaLabel={t('filterByVehicle')}
              className="sm:w-52"
              value={filters.vehicle}
              onChange={(next) => replaceUrlParams({ vehicle: next || null })}
              options={vehicleOptions}
              searchPlaceholder={tSearch('vehicleSearch')}
              loading={fleetQ.isLoading}
              error={fleetQ.isError && !fleetQ.data}
              onRetry={() => void fleetQ.refetch()}
            />
            <PeriodFilter
              key={periodKey}
              id="carrier-claims-period-filter"
              label={t('periodLabel')}
              from={filters.from}
              to={filters.to}
              onChange={(next) => replaceUrlParams({ from: next.from || null, to: next.to || null })}
            />
            <SearchSelect
              id="carrier-claims-sort"
              ariaLabel={t('sort.label')}
              className="sm:w-40"
              value={filters.sort}
              onChange={(next) => replaceUrlParams({ sort: claimsSortParam(next as ClaimListSort) })}
              options={sortOptions}
            />
          </div>
          {hasActiveFilters || search.term.trim() !== '' ? (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              <X size={14} aria-hidden="true" />
              {tCommon('clearFilters')}
            </Button>
          ) : null}
          <ClaimsCsvButton
            filters={filters}
            empty={items.length === 0}
            className="sm:ml-auto"
          />
        </div>

        {isLoading && (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-32 w-full rounded-lg" />
            ))}
          </div>
        )}

        {showError && (
          <div className="bg-card rounded-lg border border-border">
            <ErrorState {...queryErrorProps(claimsQ)} />
          </div>
        )}

        {!isLoading && !showError && items.length === 0 && hasActiveFilters && (
          <div className="bg-card rounded-lg border border-border">
            <EmptyState
              icon={SearchX}
              title={t('emptyFiltered.title')}
              message={t('emptyFiltered.message')}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={clearFilters}
                >
                  {tCommon('clearFilters')}
                </Button>
              }
            />
          </div>
        )}

        {!isLoading && !showError && items.length === 0 && !hasActiveFilters && (
          <div className="bg-card rounded-lg border border-border">
            <EmptyState
              icon={FileText}
              title={t('emptyTitle')}
              message={t('emptyMessage')}
              action={
                <Link href="/carrier/claims/new">
                  <Button size="sm">
                    <Plus size={14} />
                    {t('submit')}
                  </Button>
                </Link>
              }
            />
          </div>
        )}

        {!isLoading && items.length > 0 && (
          <div>
            {claimsQ.isError && (
              <ErrorState
                variant="banner"
                className="mb-3"
                {...queryErrorProps(claimsQ)}
              />
            )}
            {items.map((claim) => (
              <ClaimCard key={claim.id} claim={claim} listSearch={listSearch} />
            ))}
          </div>
        )}

        <ListLoadMore
          hasNextPage={Boolean(claimsQ.hasNextPage)}
          isFetchingNextPage={claimsQ.isFetchingNextPage}
          onLoadMore={() => void loadMore()}
          announcement={announcement}
        />
      </div>
    </CarrierPage>
  );
}
