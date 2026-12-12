'use client';

// Phase 5 — opiekun drill-down for a single carrier.
//
// Client view of the route; the route's own `page.tsx` (same directory) gates
// it server-side with `requirePermission('panel.opiekun', { onDenied:
// 'forbidden' })`, mirrored at the edge by the `/employee/opieka` rule
// (`PATH_PERMISSIONS` in `lib/roles.ts`) — UWAGI #17.
//
// Route: `/employee/opieka/carriers/[login]`. We use the login (not the UUID)
// in the URL so the path is human-readable for opiekuni who know their
// carriers by login. The carrier UUID is then resolved client-side from the
// cached `/fleet/opiekun` response (the opiekun came from the list page, so
// the data is hot in the TanStack Query cache; refetch falls back gracefully
// if the user landed here directly).
//
// Why we don't add a `GET /carriers/by-login/:login` endpoint: it would
// duplicate the ownership scoping logic that `OpiekunService.listMyCarriers`
// already encodes, and the resolve-then-`getCarrier(id)` flow is one round
// trip in the warm-cache case (zero, actually — the list is cached) and two
// in the cold case. Acceptable for a navigation drill-down.
//
// The three sub-tables (Auta / Kierowcy / Naczepy) reuse the existing
// vehicles / drivers / trailers list endpoints scoped via `?carrierId=...`.
// Each renders the same `<DataTable>` columns as the admin tables, minus the
// edit / delete actions — opieka is a read-only oversight surface (carriers
// are edited from `/employee/carriers` if at all).
//
// docs/31 (2026-11-04, docs/14 §20.3 A4): `?tab=vehicles&vehicleId=<id>` (the
// Kontrola «Postój» rows) opens that vehicle's read-only detail modal once the
// carrier's vehicles are loaded — or, when it is not on the loaded page (the
// list is capped at 100), once it is fetched by id; closing it drops
// `vehicleId` from the URL (`router.replace`) so a refresh does not reopen it,
// and a NEW `vehicleId` (another A4 row, Back) opens again. `?tab=porozumienia&
// vehicleId=` keeps its own meaning (the watchdog tab pre-filters).
//
// docs/14 §19.13.4 (2026-11-20): `?tab=pending` (the card's «Braki we flocie»
// chip) opens the first fleet tab with marks — Ciągniki → Naczepy → Kierowcy
// by `carrier.pendingFleet`; «Auta» until the carrier DTO arrives, then ONE
// switch (none with marks → «Auta»). A tab the user picks first wins.
//
// «Do uzupełnienia» (2026-11-23, docs/14 §19.11.5 revision) — the three fleet
// tabs join the edit relay of the list pages (`useFleetEditRelay`, one per
// type): with `fleet.write` the row badge opens the record's edit form at the
// first marked field and returns to the table (focus on the row); a badge of
// the card opens the form at that field and returns to the refreshed card.
// The cards still get no «Edytuj» (no `onEdit`) — opieka stays an oversight
// surface otherwise; the carrier's own header / NIP badges stay static.
//
// docs/14 §25.12 (2026-11-23): `?q=` is the landing's search term, put there
// by the landing card's links; «Wróć do listy» goes back to
// `/employee/opieka?q=…` (the same filtered grid). Entries from elsewhere
// (Kontrola, Porozumienia, alerts) carry none → the plain landing.
//
// docs/39 (docs/14 §19.17.5, 2026-11-25) — `?id={carrierId}` (the rows of
// «Przewoźnicy → Archiwum»): the card is read BY ID (`GET /carriers/:id` —
// `/fleet/opiekun` holds no archived carriers); an archived one renders the
// read-only <ArchivedCarrierDetailView>, a working one this card as before,
// a 403 / 404 the «not found» state. Without `?id=` nothing changes. The
// «Aktywny / Nieaktywny» header badge is gone (a carrier is working or
// archived).

import { ArrowLeft } from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import {
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
} from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  formatVehicleLabel,
  type CarrierDto,
  type DriverDto,
  type TrailerDto,
  type VehicleDto,
} from '@magguarantee/shared';

import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { CarrierDocumentsTab } from '@/components/documents/CarrierDocumentsTab';
import { DelegationsTable } from '@/components/delegations/DelegationsTable';
import { DriverDetailModal } from '@/components/drivers/DriverDetailModal';
import {
  OPIEKA_SEARCH_PARAM,
  opiekaLandingHref,
} from '@/components/opieka/opiekaSearchModel';
import {
  PENDING_TAB_PARAM,
  pendingFleetTab,
} from '@/components/opieka/opiekunAttentionModel';
import { PendingCount } from '@/components/fleet/PendingCount';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { pendingHeaderBadgeProps } from '@/components/fleet/pendingFill';
import { PermitCell } from '@/components/fleet/PermitCell';
import { TrailerDetailModal } from '@/components/trailers/TrailerDetailModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { VehicleDetailModal } from '@/components/vehicles/VehicleDetailModal';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  CARRIERS_ARCHIVE_HREF,
  carrierCardMode,
} from '@/components/carriers/carrierArchiveModel';
import { ArchivedCarrierDetailView } from './ArchivedCarrierDetailView';
import { CarrierPorozumieniaTab } from './CarrierPorozumieniaTab';
import { DriverFormDialog } from '@/app/(employee)/employee/drivers/DriverFormDialog';
import { TrailerFormDialog } from '@/app/(employee)/employee/trailers/TrailerFormDialog';
import { VehicleFormDialog } from '@/app/(employee)/employee/vehicles/VehicleFormDialog';
import { getDriver } from '@/lib/api/drivers';
import { getTrailer } from '@/lib/api/trailers';
import { getVehicle } from '@/lib/api/vehicles';
import { ApiResponseError } from '@/lib/api/client';
import { formatWallClockDate } from '@/lib/format/numbers';
import { rowAnchorProps, withPendingRowHint } from '@/lib/forms/fleetEditRelay';
import type { PendingJumpRequest } from '@/lib/forms/pendingJump';
import { useFleetEditRelay } from '@/lib/forms/useFleetEditRelay';
import { useCan } from '@/lib/hooks/useCan';
import { useCarrierFleet } from '@/lib/hooks/useCarrierFleet';
import { useCarrierCard } from '@/lib/hooks/useCarrierArchive';
import { useCarrier } from '@/lib/hooks/useCarriers';
import { useDelegations } from '@/lib/hooks/useDelegations';
import { DRIVERS_KEY } from '@/lib/hooks/useDrivers';
import { useOpiekunFleet } from '@/lib/hooks/useOpiekunFleet';
import { TRAILERS_KEY } from '@/lib/hooks/useTrailers';
import { VEHICLES_KEY, useVehicle } from '@/lib/hooks/useVehicles';
import {
  queryErrorProps,
  type QueryErrorProps,
} from '@/lib/query/queryErrorProps';

/**
 * The `?id=` read gave up for good: a 403 / 404 (even over a cached copy —
 * e.g. «back» to a carrier deleted since), or any error with nothing cached.
 */
function cardReadFailed(q: Pick<UseQueryResult, 'isError' | 'error' | 'data'>): boolean {
  if (!q.isError) return false;
  if (q.data === undefined) return true;
  return q.error instanceof ApiResponseError && (q.error.status === 403 || q.error.status === 404);
}

export default function OpiekunCarrierDetailView() {
  const t = useTranslations('opieka');
  const searchParams = useSearchParams();
  const idParam = searchParams.get('id');
  const cardQ = useCarrierCard(idParam);
  const mode = carrierCardMode({
    idParam,
    carrier: cardQ.data,
    failed: cardReadFailed(cardQ),
  });

  if (mode === 'archived' && cardQ.data) {
    return <ArchivedCarrierDetailView carrier={cardQ.data} />;
  }
  if (mode === 'loading' || mode === 'notFound') {
    // Reached from the archive list — «Wróć do archiwum» while it loads / fails.
    return (
      <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
        <div className="mb-4">
          <Link
            href={CARRIERS_ARCHIVE_HREF}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:text-brand-dark"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            {t('archived.backToArchive')}
          </Link>
        </div>
        {mode === 'loading' ? (
          <Skeleton className="h-9 w-72" />
        ) : (
          <EmptyState
            title={t('detail.notFoundTitle')}
            message={t('detail.notFoundMessage')}
          />
        )}
      </section>
    );
  }
  return <WorkingCarrierDetail />;
}

function WorkingCarrierDetail() {
  const params = useParams<{ login: string }>();
  const login = decodeURIComponent(params.login ?? '');
  const t = useTranslations('opieka');
  const tHistory = useTranslations('guarantee.history');
  const tA11y = useTranslations('fleet.a11y');

  // Honour `?tab=porozumienia` (set by the board deep-link) as the initial
  // tab; else default to «Auta». `?tab=pending` (§19.13.4) is resolved below,
  // once the carrier DTO says where the marks are.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get('tab');
  const VALID_TABS = [
    'vehicles',
    'drivers',
    'trailers',
    'delegations',
    'documents',
    'porozumienia',
  ];
  const defaultTab = VALID_TABS.includes(tabParam ?? '')
    ? (tabParam as string)
    : 'vehicles';
  const [tab, setTab] = useState(defaultTab);
  // `?tab=pending` still waits for its one switch (cleared by it or by a pick).
  const [pendingTabOpen, setPendingTabOpen] = useState(tabParam === PENDING_TAB_PARAM);

  // Resolve login → carrierId from the cached opiekun fleet response. This is
  // already populated when the user clicked through from the list page; on a
  // cold load it fetches once and we wait for it.
  const fleetQ = useOpiekunFleet();
  const carrierStub = useMemo(
    () => fleetQ.data?.carriers.find((c) => c.login === login) ?? null,
    [fleetQ.data, login],
  );

  // Full carrier DTO (opiekun + identity headings, payment terms, etc.). Only
  // enabled once we have the id from the fleet response — `useCarrier`
  // already guards on a missing id, but being explicit keeps the wait state
  // single-source-of-truth.
  const carrierQ = useCarrier(carrierStub?.carrierId);

  // Sub-table data — filtered by carrierId server-side. Each list endpoint
  // already enforces opiekun ownership when the caller is an opiekun; admin
  // sees everything (also acceptable on this page).
  //
  // We don't reuse the `useVehicles/useDrivers/useTrailers` hooks directly:
  // they always fire, and an undefined `carrierId` would silently widen the
  // scope to "every vehicle the caller can see" — wrong for a per-carrier
  // drill-down. `useCarrierFleet` (docs/14 §19.11.2) runs each list only once
  // we've resolved the id from the fleet stub, under the keys this page has
  // always used (`[...VEHICLES_KEY, 'list', { carrierId, limit: 100 }]` …) —
  // shared with the carrier card's «Flota» strip and the fleet dialog.
  const carrierId = carrierStub?.carrierId;
  const enabled = Boolean(carrierId);

  const fleet = useCarrierFleet(carrierId);
  const vehiclesQ = fleet.vehicles.query;
  // «Wyjazdy» — same `enabled` gate as above: firing before `carrierId`
  // resolves would return every delegation the opiekun can see, not this
  // carrier's. Read-only — the shared <DelegationsTable> owns the row-click →
  // <DelegationDetailModal> (§6.4.1) and has no mutation controls.
  const delegationsQ = useDelegations({ carrierId, limit: 100 }, { enabled });

  const carrier: CarrierDto | undefined = carrierQ.data;

  // §19.13.4 — `?tab=pending` lands on the first fleet tab with marks, once
  // (React's «adjust state while rendering», as for the deep link below).
  if (pendingTabOpen && carrier) {
    setPendingTabOpen(false);
    setTab(pendingFleetTab(carrier.pendingFleet));
  }

  // The cards and the edit forms — the list pages' relay, one per type
  // (2026-11-23): a row opens the card (by id from the live list); a badge
  // opens the form at its field (`fleet.write`, gated by the cards / the row
  // cells). No `onEdit` anywhere — the cards' footer stays «Zamknij»-only (§6.6).
  const vehicleRelay = useFleetEditRelay<VehicleDto>({
    rows: fleet.vehicles.query.data?.items,
    resourceKey: VEHICLES_KEY,
    fetchOne: getVehicle,
  });
  const trailerRelay = useFleetEditRelay<TrailerDto>({
    rows: fleet.trailers.query.data?.items,
    resourceKey: TRAILERS_KEY,
    fetchOne: getTrailer,
  });
  const driverRelay = useFleetEditRelay<DriverDto>({
    rows: fleet.drivers.query.data?.items,
    resourceKey: DRIVERS_KEY,
    fetchOne: getDriver,
  });
  const canWriteFleet = useCan('fleet.write');

  // docs/31 — the Kontrola A4 deep link opens one vehicle's card, once per
  // `vehicleId`: when it is on the loaded page, or — the list is capped at
  // 100 — once fetched by id. Closing the card drops `vehicleId` from the URL
  // (`router.replace`) so a refresh does not reopen it; a NEW `vehicleId`
  // (another A4 row, Back) opens again.
  const router = useRouter();
  const pathname = usePathname();
  const deepLinkVehicleId =
    tabParam === 'vehicles' ? searchParams.get('vehicleId') : null;
  const [openedDeepLinkId, setOpenedDeepLinkId] = useState<string | null>(null);
  // The param is gone → the next one opens again (React's «adjust state while
  // rendering», as for `?tab=pending` above).
  if (deepLinkVehicleId === null && openedDeepLinkId !== null) {
    setOpenedDeepLinkId(null);
  }
  const deepLinkActive =
    deepLinkVehicleId !== null && openedDeepLinkId !== deepLinkVehicleId;
  const listedDeepLinkVehicle = deepLinkActive
    ? (vehiclesQ.data?.items.find((v) => v.id === deepLinkVehicleId) ?? null)
    : null;
  // Not on the loaded page → fetch it by id (the api scopes the read).
  const deepLinkVehicleQ = useVehicle(
    deepLinkActive && vehiclesQ.data !== undefined && listedDeepLinkVehicle === null
      ? deepLinkVehicleId
      : null,
  );
  const deepLinkedVehicle =
    listedDeepLinkVehicle ??
    (deepLinkActive && deepLinkVehicleQ.data?.id === deepLinkVehicleId
      ? deepLinkVehicleQ.data
      : null);
  const openVehicleCard = vehicleRelay.openDetail;
  useEffect(() => {
    if (deepLinkedVehicle === null) return;
    setOpenedDeepLinkId(deepLinkedVehicle.id);
    openVehicleCard(deepLinkedVehicle);
  }, [deepLinkedVehicle, openVehicleCard]);
  const dropDeepLinkParam = () => {
    if (searchParams.get('vehicleId') === null) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete('vehicleId');
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      {/* Back link — kept visible while the page loads so the user is never
          stranded in a half-rendered detail view. */}
      <div className="mb-4">
        <Link
          href={opiekaLandingHref(searchParams.get(OPIEKA_SEARCH_PARAM))}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:text-brand-dark"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {t('detail.backToList')}
        </Link>
      </div>

      {/* Header — identity. Falls back through a defined hierarchy until the
          full carrier DTO arrives, so the heading isn't blank for the brief
          moment we only have the fleet-stub row. */}
      <header className="mb-6">
        {fleetQ.isLoading ? (
          <Skeleton className="h-9 w-72" />
        ) : fleetQ.isError && !fleetQ.data ? (
          <div className="rounded-xl border border-border bg-card shadow-card">
            <ErrorState {...queryErrorProps(fleetQ)} />
          </div>
        ) : !carrierStub ? (
          <EmptyState
            title={t('detail.notFoundTitle')}
            message={t('detail.notFoundMessage')}
          />
        ) : (
          <div className="rounded-xl border border-border border-l-2 border-l-brand bg-card shadow-card px-5 py-4">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-extrabold tracking-tight text-text leading-tight">
                {carrier?.company ??
                  carrierStub.firma ??
                  carrierStub.nazwa ??
                  carrierStub.login}
              </h1>
              {/* docs/14 §19.10.1 — the carrier's OWN marks (its fleet's are
                  counted on the tabs below). */}
              {carrier && (
                <PendingDataBadge entity="carrier" pendingFields={carrier.pendingFields} />
              )}
            </div>
            <div className="mt-3 border-t border-border pt-3">
              <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-8 gap-y-3">
                <div className="flex flex-col gap-0.5">
                  <dt className="text-[11px] font-bold uppercase tracking-wider text-text-sub">
                    {t('detail.loginLabel')}
                  </dt>
                  <dd className="font-mono text-sm text-text">
                    {carrierStub.login}
                  </dd>
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="text-[11px] font-bold uppercase tracking-wider text-text-sub">
                    {t('detail.nipLabel')}
                  </dt>
                  <dd className="font-mono tabular-nums text-sm text-text">
                    {/* §19.10.1 — a marked NIP is the blank import placeholder. */}
                    {carrier?.pendingFields.includes('nip') ? (
                      <PendingDataBadge />
                    ) : (
                      carrierStub.nip || '—'
                    )}
                  </dd>
                </div>
                <div className="flex flex-col gap-0.5">
                  <dt className="text-[11px] font-bold uppercase tracking-wider text-text-sub">
                    {t('detail.opiekunLabel')}
                  </dt>
                  <dd className="text-sm text-text">
                    {carrier?.opiekun?.name ?? carrier?.opiekun?.login ?? '—'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </header>

      {carrierStub && (
        <Tabs
          value={tab}
          onValueChange={(next) => {
            setTab(next);
            setPendingTabOpen(false);
          }}
          className="w-full"
        >
          <TabsList aria-label={t('tabs.ariaLabel')} className="mb-4">
            {/* §19.10.1 / §19.11.2 — how many active records of the tab have marks. */}
            <TabsTrigger value="vehicles">
              {t('tabs.vehicles')}
              <PendingCount count={carrier?.pendingFleet.vehicles ?? 0} />
            </TabsTrigger>
            <TabsTrigger value="drivers">
              {t('tabs.drivers')}
              <PendingCount count={carrier?.pendingFleet.drivers ?? 0} />
            </TabsTrigger>
            <TabsTrigger value="trailers">
              {t('tabs.trailers')}
              <PendingCount count={carrier?.pendingFleet.trailers ?? 0} />
            </TabsTrigger>
            <TabsTrigger value="delegations">
              {t('tabs.delegations')}
            </TabsTrigger>
            <TabsTrigger value="documents">{t('tabs.documents')}</TabsTrigger>
            <TabsTrigger value="porozumienia">{tHistory('tab')}</TabsTrigger>
          </TabsList>

          <TabsContent value="vehicles">
            <VehiclesTable
              rows={fleet.vehicles.items}
              isLoading={fleet.vehicles.isLoading}
              {...queryErrorProps(fleet.vehicles.query)}
              onRowClick={vehicleRelay.openDetail}
              onFillRow={canWriteFleet ? vehicleRelay.fillFromRow : undefined}
            />
          </TabsContent>

          <TabsContent value="drivers">
            <DriversTable
              rows={fleet.drivers.items}
              isLoading={fleet.drivers.isLoading}
              {...queryErrorProps(fleet.drivers.query)}
              onRowClick={driverRelay.openDetail}
              onFillRow={canWriteFleet ? driverRelay.fillFromRow : undefined}
            />
          </TabsContent>

          <TabsContent value="trailers">
            <TrailersTable
              rows={fleet.trailers.items}
              isLoading={fleet.trailers.isLoading}
              {...queryErrorProps(fleet.trailers.query)}
              onRowClick={trailerRelay.openDetail}
              onFillRow={canWriteFleet ? trailerRelay.fillFromRow : undefined}
            />
          </TabsContent>

          <TabsContent value="delegations">
            <DelegationsTable
              rows={delegationsQ.data?.items ?? []}
              isLoading={delegationsQ.isLoading}
              {...queryErrorProps(delegationsQ)}
              namespace="opieka.delegations"
              // docs/14 §22.1 U6 — internal role: «Po terminie przerwy» + GPS number.
              audience="internal"
              rowAriaLabel={(r) =>
                tA11y('showDelegationDetails', {
                  name: r.vehicle ? formatVehicleLabel(r.vehicle) : '—',
                })
              }
            />
          </TabsContent>

          {carrierId && (
            <TabsContent value="documents">
              <CarrierDocumentsTab carrierId={carrierId} />
            </TabsContent>
          )}

          {carrierId && (
            <TabsContent value="porozumienia">
              <CarrierPorozumieniaTab carrierId={carrierId} />
            </TabsContent>
          )}
        </Tabs>
      )}

      {carrierQ.isError && carrierStub && (
        <div className="mt-4">
          <EmptyState
            title={t('detail.errorTitle')}
            message={t('detail.errorMessage')}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => carrierQ.refetch()}
              >
                {t('detail.retry')}
              </Button>
            }
          />
        </div>
      )}

      {/* The cards (no `onEdit` → footer «Zamknij»-only) and the edit forms a
          «Do uzupełnienia» badge opens (2026-11-23). Closing the vehicle card
          also drops the Kontrola deep link's `vehicleId`. */}
      <VehicleDetailModal
        open={vehicleRelay.detail.open}
        onOpenChange={(open) => {
          vehicleRelay.detail.onOpenChange(open);
          if (open === false) dropDeepLinkParam();
        }}
        vehicle={vehicleRelay.detail.record}
        onFillPending={vehicleRelay.detail.onFillPending}
      />
      <DriverDetailModal
        open={driverRelay.detail.open}
        onOpenChange={driverRelay.detail.onOpenChange}
        driver={driverRelay.detail.record}
        onFillPending={driverRelay.detail.onFillPending}
      />
      <TrailerDetailModal
        open={trailerRelay.detail.open}
        onOpenChange={trailerRelay.detail.onOpenChange}
        trailer={trailerRelay.detail.record}
        onFillPending={trailerRelay.detail.onFillPending}
      />
      <VehicleFormDialog
        open={vehicleRelay.form.open}
        vehicle={vehicleRelay.form.record}
        focusPendingField={vehicleRelay.form.focusPendingField}
        onClose={vehicleRelay.form.onClose}
      />
      <TrailerFormDialog
        open={trailerRelay.form.open}
        trailer={trailerRelay.form.record}
        focusPendingField={trailerRelay.form.focusPendingField}
        onClose={trailerRelay.form.onClose}
      />
      <DriverFormDialog
        open={driverRelay.form.open}
        driver={driverRelay.form.record}
        focusPendingField={driverRelay.form.focusPendingField}
        onClose={driverRelay.form.onClose}
      />
    </section>
  );
}

// ─── Sub-tables (read-only) ─────────────────────────────────
//
// We do NOT pull in the admin VehiclesView / DriversView / TrailersView
// components because those are interactive (edit Sheet, hard-delete dialog,
// filters tied to admin-only carrier dropdowns). Instead, we render the same
// DataTable primitive with a curated column set — same row height, same hover
// state, same a11y guarantees. The only write path is the row badge
// «Do uzupełnienia» (`onFillRow`, passed only with `fleet.write`).

interface VehiclesTableProps extends Partial<QueryErrorProps> {
  rows: VehicleDto[];
  isLoading: boolean;
  onRowClick?: (row: VehicleDto) => void;
  /** The row badge — the edit form at `key` (passed only with `fleet.write`). */
  onFillRow?: (row: VehicleDto, key: PendingJumpRequest) => void;
}

function VehiclesTable({
  rows,
  isLoading,
  onRowClick,
  onFillRow,
  ...errorProps
}: VehiclesTableProps) {
  const t = useTranslations('opieka.vehicles');
  const tPending = useTranslations('pendingData');

  const columns = useMemo<DataTableColumn<VehicleDto>[]>(
    () => [
      {
        // docs/32 — ONE «Ciągnik» column: the plate, the side number under it
        // (was two columns «Numer rejestracyjny» + «Numer boczny»).
        id: 'plate',
        header: t('columns.vehicle'),
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <VehicleLabel plateNumber={row.plateNumber} sideNumber={row.sideNumber} />
            {/* 2026-11-23 — with `onFillRow` a button: the edit form at the
                first marked field, back to the table and this row. */}
            <PendingDataBadge
              entity="vehicle"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                onFillRow && ((key) => onFillRow(row, key)),
                'vehicle',
                row.pendingFields,
              )}
            />
          </span>
        ),
      },
      {
        id: 'type',
        header: t('columns.type'),
        // §19.10.1 — a marked type is the import placeholder (`STD`).
        cell: (row) =>
          row.pendingFields.includes('type') ? <PendingDataBadge /> : (row.type ?? '—'),
      },
      {
        id: 'euro',
        header: t('columns.euro'),
        align: 'center',
        cell: (row) =>
          row.euro ? <Badge variant="muted">{row.euro}</Badge> : '—',
      },
      {
        id: 'adr',
        header: t('columns.adr'),
        align: 'center',
        cell: (row) =>
          row.adr ? (
            <Badge variant="warning">ADR</Badge>
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'gb',
        header: t('columns.gb'),
        align: 'center',
        cell: (row) => <PermitCell value={row.gb} label={t('columns.gb')} />,
      },
      {
        id: 'it',
        header: t('columns.it'),
        align: 'center',
        cell: (row) => <PermitCell value={row.it} label={t('columns.it')} />,
      },
      {
        id: 'fr',
        header: t('columns.fr'),
        align: 'center',
        cell: (row) => <PermitCell value={row.fr} label={t('columns.fr')} />,
      },
      {
        id: 'lastDroveAt',
        header: t('columns.lastDroveAt'),
        // `lastDroveAt` is a copied wall-clock-labelled-UTC `actualReturnAt` or a
        // UTC-midnight km day — UTC-pinned date helper (docs/19 #16).
        cell: (row) => (
          <span className="tabular-nums">{formatWallClockDate(row.lastDroveAt)}</span>
        ),
      },
      {
        // Vehicle-status rework §6.3.6 — delegation-driven lifecycle badge
        // (retires the active/inactive flag; `active=false` → «Wyłączona»).
        id: 'status',
        header: t('columns.active'),
        width: 'tight',
        cell: (row) => (
          <VehicleStatusBadge
            status={row.lifecycleStatus}
            daysSinceReturn={row.daysSinceReturn}
          />
        ),
      },
    ],
    [t, onFillRow],
  );

  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      onRowClick={onRowClick}
      // §19.11.6 A — a marked row says so (the badge inside a `role="button"`
      // row is not read with it).
      rowAriaLabel={(r) =>
        withPendingRowHint(formatVehicleLabel(r), 'vehicle', r.pendingFields, tPending('rowHint'))
      }
      isLoading={isLoading}
      {...errorProps}
      empty={
        <EmptyState title={t('emptyTitle')} message={t('emptyMessage')} />
      }
    />
  );
}

interface DriversTableProps extends Partial<QueryErrorProps> {
  rows: DriverDto[];
  isLoading: boolean;
  onRowClick?: (row: DriverDto) => void;
  /** The row badge — the edit form at `key` (passed only with `fleet.write`). */
  onFillRow?: (row: DriverDto, key: PendingJumpRequest) => void;
}

function DriversTable({
  rows,
  isLoading,
  onRowClick,
  onFillRow,
  ...errorProps
}: DriversTableProps) {
  const t = useTranslations('opieka.drivers');
  const tCommon = useTranslations('common');
  const tPending = useTranslations('pendingData');

  const columns = useMemo<DataTableColumn<DriverDto>[]>(
    () => [
      {
        id: 'name',
        header: t('columns.name'),
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">
              {row.firstName} {row.lastName}
            </span>
            {/* 2026-11-23 — with `onFillRow` a button: the edit form at the
                first marked field, back to the table and this row. */}
            <PendingDataBadge
              entity="driver"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                onFillRow && ((key) => onFillRow(row, key)),
                'driver',
                row.pendingFields,
              )}
            />
          </span>
        ),
      },
      {
        id: 'phone',
        header: t('columns.phone'),
        cell: (row) =>
          row.pendingFields.includes('phone') ? <PendingDataBadge /> : row.phone || '—',
      },
      {
        id: 'idDocument',
        header: t('columns.idDocument'),
        cell: (row) =>
          row.pendingFields.includes('idDocumentNumber') ? (
            <PendingDataBadge />
          ) : (
            row.idDocumentNumber || '—'
          ),
      },
      {
        id: 'active',
        header: t('columns.active'),
        width: 'tight',
        cell: (row) =>
          row.active ? (
            <Badge variant="success">{tCommon('active')}</Badge>
          ) : (
            <Badge variant="muted">{tCommon('inactive')}</Badge>
          ),
      },
    ],
    [t, tCommon, onFillRow],
  );

  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      onRowClick={onRowClick}
      // §19.11.6 A — a marked row says so (the badge inside a `role="button"`
      // row is not read with it).
      rowAriaLabel={(r) =>
        withPendingRowHint(`${r.firstName} ${r.lastName}`, 'driver', r.pendingFields, tPending('rowHint'))
      }
      isLoading={isLoading}
      {...errorProps}
      empty={
        <EmptyState title={t('emptyTitle')} message={t('emptyMessage')} />
      }
    />
  );
}

interface TrailersTableProps extends Partial<QueryErrorProps> {
  rows: TrailerDto[];
  isLoading: boolean;
  onRowClick?: (row: TrailerDto) => void;
  /** The row badge — the edit form at `key` (passed only with `fleet.write`). */
  onFillRow?: (row: TrailerDto, key: PendingJumpRequest) => void;
}

function TrailersTable({
  rows,
  isLoading,
  onRowClick,
  onFillRow,
  ...errorProps
}: TrailersTableProps) {
  const t = useTranslations('opieka.trailers');
  const tCommon = useTranslations('common');
  const tPending = useTranslations('pendingData');

  const columns = useMemo<DataTableColumn<TrailerDto>[]>(
    () => [
      {
        id: 'plate',
        header: t('columns.plate'),
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold">{row.plateNumber}</span>
            {/* 2026-11-23 — with `onFillRow` a button: the edit form at the
                first marked field, back to the table and this row. */}
            <PendingDataBadge
              entity="trailer"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                onFillRow && ((key) => onFillRow(row, key)),
                'trailer',
                row.pendingFields,
              )}
            />
          </span>
        ),
      },
      {
        id: 'type',
        header: t('columns.type'),
        // §19.10.1 — a marked type is the import placeholder.
        cell: (row) =>
          row.pendingFields.includes('trailerTypeId') ? (
            <PendingDataBadge />
          ) : row.trailerType?.shortCode ? (
            `[${row.trailerType.shortCode}] ${row.trailerType.name}`
          ) : (
            (row.trailerType?.name ?? '—')
          ),
      },
      {
        id: 'active',
        header: t('columns.active'),
        width: 'tight',
        cell: (row) =>
          row.active ? (
            <Badge variant="success">{tCommon('active')}</Badge>
          ) : (
            <Badge variant="muted">{tCommon('inactive')}</Badge>
          ),
      },
    ],
    [t, tCommon, onFillRow],
  );

  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      onRowClick={onRowClick}
      // §19.11.6 A — a marked row says so (the badge inside a `role="button"`
      // row is not read with it).
      rowAriaLabel={(r) =>
        withPendingRowHint(r.plateNumber, 'trailer', r.pendingFields, tPending('rowHint'))
      }
      isLoading={isLoading}
      {...errorProps}
      empty={
        <EmptyState title={t('emptyTitle')} message={t('emptyMessage')} />
      }
    />
  );
}
