'use client';

// Phase 3 — carrier delegations list. Status filter + cancel action on
// rows that are still `zgloszony`. Submit is on a separate page.
//
// docs/14 §22.1 (docs/33 stage 5a) — the status cell is <DelegationStatusCell>
// in the CARRIER audience: «Anulowany automatycznie», «< 48 h», «Bez GPS»,
// «Przywrócony» — never «Po terminie przerwy» or a GPS number (decision 17).
// `{hours}` comes from `GET /delegations/eligibility` (U14).
//
// docs/14 §22.7 (docs/33 stage 5b) — `?open={id}` opens that trip's card on
// load («Pokaż wyjazd» in the Porozumienie <LateDelegationDialog>). The trip is
// taken from the list when it is there, otherwise read alone
// (`GET /delegations/:id`, api-scoped to the carrier's own trips). Closing the
// card drops the param (`router.replace`), so reload / back does not reopen it;
// a malformed or unknown id is dropped too.
//
// docs/41 stage 5b (docs/14 §26.9) — the status filter is a <SearchSelect>:
// `ariaLabel` = the former `aria-label`, «Wszystkie statusy» a pinned row with
// `value=""` (SS3).
//
// docs/42 stage 3 (docs/14 §27.6, §27.15) — newest departures first (api);
// pages of 50 appended by «Pokaż więcej» (`useInfiniteDelegations`); the
// server search («Szukaj: ciągnik, nr boczny, kierowca», 300 ms, from 2
// characters), the status and «Okres wyjazdu» (`<PeriodFilter>`, the departure
// day by Europe/Warsaw) live in the address (`?q=&status=&from=&to=`, empty
// values dropped — `lib/carrier/listUrl.ts`), so back / a reload keeps them;
// «Wyczyść filtry» shows only while a filter is set. The «Wniosek» column
// (`<DelegationClaimCell>`) shows the claim, «Złóż wniosek», «Bez gwarancji»
// with its reason, or the data-wait line (`pendingFields` of
// `GET /carriers/me`). «Powrót opóźniony» comes from the explicit
// `audience="carrier"`.
//
// docs/42 stage 4 (docs/14 §27.3, §27.6): the portal frame <CarrierPage>; below
// `md` the trips are cards (<DelegationCard>), from `md` the table — the same
// rows, switched by CSS (<ResponsiveList>); loading, the error, the empty
// states, «Pokaż więcej» and its live line exist once.
//
// docs/42 stage 7 (docs/14 §27.13): the trip card hands <ContactOpiekunLink>
// to its auto-cancel note (`carrierContact`, opt-in — internal cards pass
// nothing).

import { Plus, Rocket, SearchX, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  DELEGATION_TIME_RULES_DEFAULTS,
  DelegationStatusSchema,
  formatVehicleLabel,
  type DelegationDto,
} from '@magguarantee/shared';

import { CarrierLegend } from '@/components/carrier/CarrierLegend';
import { CarrierPage } from '@/components/carrier/CarrierPage';
import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { DelegationCard } from '@/components/carrier/DelegationCard';
import { DelegationClaimCell } from '@/components/carrier/DelegationClaimCell';
import { ListLoadMore } from '@/components/carrier/ListLoadMore';
import { ListSearchInput } from '@/components/carrier/ListSearchInput';
import { PeriodFilter } from '@/components/carrier/PeriodFilter';
import { ResponsiveList } from '@/components/carrier/ResponsiveList';
import { DelegationDetailModal } from '@/components/delegations/DelegationDetailModal';
import { DelegationStatusCell } from '@/components/delegations/DelegationStatusCell';
import { Button } from '@/components/ui/Button';
import { type DataTableColumn } from '@/components/ui/DataTable';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { isCarrierBlocked } from '@/lib/carrier/delegationClaimCell';
import {
  CARRIER_DELEGATIONS_FILTER_PARAMS,
  CARRIER_LIST_SEARCH_DEBOUNCE_MS,
  CARRIER_LIST_SEARCH_MIN_CHARS,
  carrierDelegationsQuery,
  clearFiltersPatch,
  hasCarrierDelegationsFilters,
  parseCarrierDelegationsFilters,
} from '@/lib/carrier/listUrl';
import {
  useCancelDelegation,
  useDelegationEligibility,
  useInfiniteDelegations,
} from '@/lib/hooks/useDelegations';
import { useLoadMoreAnnouncement } from '@/lib/hooks/useLoadMoreAnnouncement';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';
import { useOpenDelegationParam } from '@/lib/hooks/useOpenDelegationParam';
import { useUrlSearchTerm } from '@/lib/hooks/useUrlSearchTerm';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { replaceUrlParams } from '@/lib/url/urlParams';

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

// `plannedReturnAt` is date-only (`@db.Date`) — the driver commits to a day,
// not an hour. Rendering it with a time formatter would surface a spurious
// "02:00" (UTC-midnight shifted into PL's UTC+2), so format the date alone.
function formatDate(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export default function CarrierDelegationsPage() {
  const t = useTranslations('carrier.delegations');
  const tColumns = useTranslations('carrier.delegations.columns');
  const tStatus = useTranslations('carrier.delegations.status');
  const tCommon = useTranslations('common');
  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('allStatuses'), pinned: true },
      ...DelegationStatusSchema.options.map((s) => ({ value: s, label: tStatus(s) })),
    ],
    [t, tStatus],
  );

  // ── Filters in the address (§27.15.2) ──
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseCarrierDelegationsFilters(searchParams), [searchParams]);
  const apiFilters = useMemo(() => carrierDelegationsQuery(filters), [filters]);
  const search = useUrlSearchTerm({
    param: 'q',
    minLength: CARRIER_LIST_SEARCH_MIN_CHARS,
    delay: CARRIER_LIST_SEARCH_DEBOUNCE_MS,
  });
  const hasActiveFilters = hasCarrierDelegationsFilters(filters);
  // The period filter's own «custom inputs open» state goes with «Wyczyść filtry».
  const [periodKey, setPeriodKey] = useState(0);
  const clearFilters = () => {
    search.clear();
    replaceUrlParams(clearFiltersPatch(CARRIER_DELEGATIONS_FILTER_PARAMS));
    setPeriodKey((k) => k + 1);
  };

  const delegationsQ = useInfiniteDelegations(apiFilters);
  const { data, isLoading } = delegationsQ;
  const items = useMemo(() => data?.pages.flatMap((page) => page.items), [data]);
  const { loadMore, announcement } = useLoadMoreAnnouncement(
    delegationsQ,
    JSON.stringify(apiFilters),
  );
  // «Złóż wniosek» is replaced by the data-wait line while the carrier's own
  // data waits for myfloat (docs/36); unknown (loading, admin preview) = not blocked.
  const carrierBlocked = isCarrierBlocked(useMyCarrier().data);
  // `{hours}` of the «< 48 h» chip — the carrier's current threshold (U14).
  const minNoticeHours =
    useDelegationEligibility().data?.minNoticeHours ??
    DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours;

  const cancelM = useCancelDelegation({
    onSuccess: () => toast.success(t('cancelledToast')),
    onError: () => toast.error(t('cancelErrorToast')),
  });

  const [confirmTarget, setConfirmTarget] = useState<DelegationDto | null>(null);

  // Read-only detail modal — a plain row click opens it. Carriers cannot edit
  // a submitted trip, so no `onEdit` is passed (footer shows only «Zamknij»,
  // §6.6). Mirrors the vehicles/trailers/drivers carrier-fleet pattern.
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailTarget, setDetailTarget] = useState<DelegationDto | null>(null);

  const openDetail = (row: DelegationDto) => {
    setDetailTarget(row);
    setDetailOpen(true);
  };

  // ── `?open={id}` (§22.7) ──
  // Not on the loaded pages (or hidden by a filter) → read alone, once the
  // list has answered (`useOpenDelegationParam`).
  const { hasOpenParam, clearOpenParam } = useOpenDelegationParam({
    items,
    listSettled: data !== undefined,
    onOpen: openDetail,
  });

  const onDetailOpenChange = (next: boolean) => {
    setDetailOpen(next);
    if (!next && hasOpenParam) clearOpenParam();
  };

  const columns = useMemo<DataTableColumn<DelegationDto>[]>(
    () => [
      {
        id: 'vehicle',
        header: tColumns('vehicle'),
        // The plate, the side number under it (carriers too, docs/32 D5).
        cell: (row) =>
          row.vehicle ? (
            <VehicleLabel
              plateNumber={row.vehicle.plateNumber}
              sideNumber={row.vehicle.sideNumber}
            />
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'driver',
        header: tColumns('driver'),
        cell: (row) =>
          row.driver
            ? `${row.driver.firstName} ${row.driver.lastName}`
            : (row.driverNameSnapshot ?? '—'),
      },
      {
        id: 'departure',
        header: tColumns('departure'),
        cell: (row) => formatDateTime(row.departureAt),
      },
      {
        id: 'plannedReturn',
        header: tColumns('plannedReturn'),
        cell: (row) => formatDate(row.plannedReturnAt),
      },
      {
        id: 'status',
        header: tColumns('status'),
        cell: (row) => (
          <DelegationStatusCell
            delegation={row}
            audience="carrier"
            minNoticeHours={minNoticeHours}
          />
        ),
      },
      {
        id: 'claim',
        header: tColumns('claim'),
        cell: (row) => (
          <DelegationClaimCell
            delegation={row}
            carrierBlocked={carrierBlocked}
            minNoticeHours={minNoticeHours}
          />
        ),
      },
      {
        id: 'actions',
        header: <span className="sr-only">{tColumns('actions')}</span>,
        align: 'right',
        cell: (row) => {
          if (row.status !== 'zgloszony') return null;
          return (
            <Button
              variant="outline"
              size="sm"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmTarget(row);
              }}
              // The row's own Enter / Space handler would swallow the key.
              onKeyDown={(e) => e.stopPropagation()}
              aria-label={t('cancelAriaLabel')}
            >
              <X size={14} />
              {t('cancel')}
            </Button>
          );
        },
      },
    ],
    [t, tColumns, minNoticeHours, carrierBlocked],
  );

  const rowAriaLabel = (row: DelegationDto) =>
    t('rowAria', {
      vehicle: row.vehicle ? formatVehicleLabel(row.vehicle) : '—',
      date: formatDateTime(row.departureAt),
    });

  return (
    <CarrierPage>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <Link href="/carrier/delegations/new">
          <Button size="sm">
            <Plus size={14} />
            {t('newDelegation')}
          </Button>
        </Link>
      </div>

      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 mb-4">
        <ListSearchInput
          id="carrier-delegations-search"
          value={search.term}
          onChange={search.setTerm}
          placeholder={t('searchPlaceholder')}
        />
        <SearchSelect
          id="carrier-delegations-status-filter"
          ariaLabel={t('filterByStatus')}
          className="sm:max-w-xs"
          value={filters.status}
          onChange={(next) => replaceUrlParams({ status: next || null })}
          options={statusOptions}
        />
        <PeriodFilter
          key={periodKey}
          id="carrier-delegations-period-filter"
          label={t('periodLabel')}
          from={filters.from}
          to={filters.to}
          onChange={(next) => replaceUrlParams({ from: next.from || null, to: next.to || null })}
        />
        {hasActiveFilters || search.term.trim() !== '' ? (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            <X size={14} aria-hidden="true" />
            {tCommon('clearFilters')}
          </Button>
        ) : null}
      </div>

      {/* docs/14 §27.14 (docs/42 stage 6) — what «Powrót opóźniony», «< 48 h»,
          «Bez GPS», «Przywrócony» mean; closed by default, the chips in the
          list stay inert (P11). */}
      <CarrierLegend kind="delegations" minNoticeHours={minNoticeHours} />

      {/* A table from `md`, cards below it (§27.6) — the states once. */}
      <ResponsiveList
        rows={items ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        onRowClick={openDetail}
        rowAriaLabel={rowAriaLabel}
        renderCard={(row) => (
          <DelegationCard
            delegation={row}
            ariaLabel={rowAriaLabel(row)}
            onOpen={() => openDetail(row)}
            onCancel={() => setConfirmTarget(row)}
            carrierBlocked={carrierBlocked}
            minNoticeHours={minNoticeHours}
          />
        )}
        isLoading={isLoading}
        skeletonRows={5}
        {...queryErrorProps(delegationsQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={Rocket}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
            action={
              <Link href="/carrier/delegations/new">
                <Button size="sm">
                  <Plus size={14} />
                  {t('newDelegation')}
                </Button>
              </Link>
            }
          />
        }
        emptyFiltered={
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
        }
      />

      <ListLoadMore
        hasNextPage={Boolean(delegationsQ.hasNextPage)}
        isFetchingNextPage={delegationsQ.isFetchingNextPage}
        onLoadMore={() => void loadMore()}
        announcement={announcement}
      />

      <DelegationDetailModal
        open={detailOpen}
        onOpenChange={onDetailOpenChange}
        delegation={detailTarget}
        audience="carrier"
        minNoticeHours={minNoticeHours}
        carrierContact={<ContactOpiekunLink />}
      />

      <Dialog
        open={confirmTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('cancelDialogTitle')}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-text-sub">
            {t('cancelDialogBody')}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmTarget(null)}
              disabled={cancelM.isPending}
            >
              {t('cancelBack')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (!confirmTarget) return;
                cancelM.mutate(
                  { id: confirmTarget.id },
                  { onSettled: () => setConfirmTarget(null) },
                );
              }}
              disabled={cancelM.isPending}
            >
              {cancelM.isPending ? t('cancelling') : t('cancelConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CarrierPage>
  );
}
