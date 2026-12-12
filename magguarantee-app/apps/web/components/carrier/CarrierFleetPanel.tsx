'use client';

// 2026-06-26 — `<CarrierFleetPanel>`. The unified, planista-style carrier fleet
// surface (docs/14-design-system.md «Carrier fleet panel (unified,
// planista-style)»). Replaces the three cramped route-based pages
// (`/carrier/fleet/{vehicles,drivers,trailers}`) + the retired `<FleetSubTabs>`
// with ONE full-width page: a KPI strip + an optional «Długo stojące»
// highlight + in-page `<Tabs>` (Auta / Kierowcy / Naczepy) over read-only
// `<DataTable>`s, mirroring the planista panel (§6.3) as its visual reference.
//
// READ-ONLY throughout: a row click opens a VIEW modal (vehicles → the full
// `<VehicleDetailModal>` with `hideCarrier`; drivers / trailers → their detail
// modals), never an edit surface — carriers are backend-locked out of fleet
// mutations, so no create/edit/delete affordance appears here.
//
// The carrier already holds its FULL `VehicleDto` / `DriverDto` / `TrailerDto`
// payload (the existing carrier-scoped hooks), so the KPI counts are
// computed CLIENT-SIDE — no API change, no new endpoint.
//
// docs/14 §19.13.3 (docs/37 decision 7, 2026-11-20) — an ACTIVE record with
// `departureBlocked` gets `<RecordUnavailableBadge>` in all three tabs: next
// to the tractor's other badges (before «Czeka na przypisanie» — both show,
// BR1), after the driver's name and the trailer's plate. Never which data.
//
// ONE exception to read-only (docs/38, docs/14 §19.14.3): trailer MATS are the
// carrier's field. With `fleet.carrier_fields.write` an active trailer never
// answered shows «Uzupełnij maty» on its row (info, not a block), the
// «Naczepy» tab counts them, and the trailer card's «Maty» row opens
// `<TrailerMatsDialog>`. Every other trailer field stays view-only.
//
// docs/42 stage 3 (docs/14 §27.10, §27.15.2) — the page lives in the address:
// `?tab=` (the tab; «Ciągniki» = no parameter), `?q=` (the new «Ciągniki»
// search, §25.3 over the plate and the side number, on the client — the list
// is whole) and `?vehicle={id}` (the tractor card: opening writes it, closing
// removes it, a direct link opens it, an unknown id is dropped silently —
// `useOpenVehicleParam`). Writes are `history.replaceState` (no history
// entry, no scroll, no round trip); empty values leave the address.
//
// docs/42 stage 4 (docs/14 §27.3, §27.10): the page frame is <CarrierPage>
// (the route's `page.tsx`), the panel has none. Each tab is a table from `md`
// and cards below it (`CarrierFleetCards.tsx`), the same rows switched by CSS
// (<ResponsiveList>); loading, errors and empty states exist once. The cell
// pieces a row and its card share live in `CarrierFleetCards.tsx`.
//
// docs/42 stage 6 (docs/14 §27.10, §27.14; owner decisions §6.1 пп. 6, 8;
// P7, P9) — the carrier's words:
//   - FOUR tiles: Ciągniki · Z wyjazdem · Stojące · Długo stojące, where
//     «Długo stojące» counts and filters `nieaktywna ∪ do_usuniecia`
//     (`lib/carrier/fleetBuckets.ts`); no «Do usunięcia» tile;
//   - the red «Do usunięcia» banner is gone; ONE yellow «Długo stojące
//     ciągniki (15 dni i dłużej)» list, its 29+ entries with «Stoi od 29+ dni»;
//   - the status badge everywhere here (table, card, filter bar, list, the
//     `?vehicle=` card) is `audience="carrier"`;
//   - the watchdog column is «Porozumienie» (`carrier.fleet.porozumienie.*`);
//   - the label legend (<CarrierLegend kind="fleet">) under the «Ciągniki»
//     search.
//
// docs/42 stage 7 (docs/14 §27.13, decision Y6): «Skontaktuj się z opiekunem»
// is <ContactOpiekunLink> — the carrier's REAL opiekun — in the header and
// under the empty «Ciągniki» / «Kierowcy» / «Naczepy»; the shared
// `opiekun@example.com` box is gone. Without an opiekun there is no link (the
// empty texts stay as they are).

import {
  CircleParking,
  Container,
  PauseCircle,
  SearchX,
  Truck,
  UserRound,
  Users,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatVehicleLabel,
  type DriverDto,
  type GuaranteeComplianceItem,
  type TrailerDto,
  type VehicleDto,
} from '@magguarantee/shared';

import {
  ActiveStatusBadge,
  CarrierDriverCard,
  CarrierFuelCardBadge,
  CarrierPorozumienieCell,
  CarrierTrailerCard,
  CarrierTrailerMarks,
  CarrierVehicleCard,
  CarrierVehicleMarks,
  CarrierVehicleStatus,
  trailerTypeText,
} from '@/components/carrier/CarrierFleetCards';
import { CarrierLegend } from '@/components/carrier/CarrierLegend';
import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { ResponsiveList } from '@/components/carrier/ResponsiveList';
import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { DriverDetailModal } from '@/components/drivers/DriverDetailModal';
import { PermitCell } from '@/components/fleet/PermitCell';
import { RecordUnavailableBadge } from '@/components/fleet/RecordUnavailableBadge';
import { showsRecordUnavailable } from '@/components/fleet/recordUnavailableModel';
import { VehicleStatusFilterBar } from '@/components/fleet/VehicleStatusFilterBar';
import { TrailerDetailModal } from '@/components/trailers/TrailerDetailModal';
import { TrailerMatsDialog } from '@/components/trailers/TrailerMatsDialog';
import { KpiCard } from '@/components/dashboard/KpiCard';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { VehicleDetailModal } from '@/components/vehicles/VehicleDetailModal';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  CARRIER_FLEET_BUCKET_STATUSES,
  carrierFleetCounts,
  carrierLongIdleList,
  filterCarrierFleetByBucket,
  type CarrierFleetBucket,
} from '@/lib/carrier/fleetBuckets';
import {
  FLEET_SEARCH_PARAM,
  FLEET_TAB_PARAM,
  filterFleetVehicles,
  fleetTabParam,
  parseFleetTab,
  type FleetTab,
} from '@/lib/carrier/fleetUrl';
import { formatWallClockDate } from '@/lib/format/numbers';
import { useDrivers } from '@/lib/hooks/useDrivers';
import { useMyGuaranteeCompliance } from '@/lib/hooks/useGuarantee';
import { useCan } from '@/lib/hooks/useCan';
import { useTrailers } from '@/lib/hooks/useTrailers';
import { useTrailerTypes } from '@/lib/hooks/useTrailerTypes';
import { matsHintCount } from '@/lib/trailers/carrierMatsDialog';
import { useOpenVehicleParam } from '@/lib/hooks/useOpenVehicleParam';
import { useUrlSearchTerm } from '@/lib/hooks/useUrlSearchTerm';
import { useVehicles } from '@/lib/hooks/useVehicles';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { replaceUrlParams } from '@/lib/url/urlParams';

/** The «Ciągniki» search reaches the address 300 ms after the last keystroke. */
const VEHICLE_SEARCH_DEBOUNCE_MS = 300;

export function CarrierFleetPanel() {
  const t = useTranslations('carrier.fleet');
  const tKpi = useTranslations('carrier.fleet.kpi');
  const tVehStatus = useTranslations('vehicleStatus');
  const tTabs = useTranslations('carrier.fleetTabs');
  const tVehicles = useTranslations('carrier.fleet.vehicles');
  const tVehCols = useTranslations('carrier.fleet.vehicles.columns');
  const tDrivers = useTranslations('carrier.fleet.drivers');
  const tDrvCols = useTranslations('carrier.fleet.drivers.columns');
  const tTrailers = useTranslations('carrier.fleet.trailers');
  const tTrlCols = useTranslations('carrier.fleet.trailers.columns');
  const tMats = useTranslations('trailers.carrierMats');
  const tCommon = useTranslations('common');
  const tA11y = useTranslations('fleet.a11y');
  // docs/38 — the carrier fills in his trailers' mats (§19.14.3).
  const canWriteMats = useCan('fleet.carrier_fields.write');
  const tPorozumienie = useTranslations('carrier.fleet.porozumienie');
  const tVeh = useTranslations('vehicles');

  const tFilter = useTranslations('fleet.statusFilter');

  // `?tab=drivers|trailers` (also set by the redirecting old sub-routes), else
  // «Auta». A KPI-tile filter (§15) pulls the user back onto «Auta» so the
  // click always has a visible effect. The tab is local state written to the
  // address on every change (§27.15.2); an outside change of `?tab=` (back /
  // forward, a link to the same page) is taken over.
  const searchParams = useSearchParams();
  const urlTab = parseFleetTab(searchParams.get(FLEET_TAB_PARAM));
  const [tab, setTabState] = useState<FleetTab>(urlTab);
  const writtenTabRef = useRef<FleetTab>(urlTab);
  useEffect(() => {
    if (urlTab === writtenTabRef.current) return;
    writtenTabRef.current = urlTab;
    setTabState(urlTab);
  }, [urlTab]);
  const setTab = (next: FleetTab) => {
    setTabState(next);
    if (writtenTabRef.current === next) return;
    writtenTabRef.current = next;
    replaceUrlParams({ [FLEET_TAB_PARAM]: fleetTabParam(next) });
  };

  // ── KPI-tile drill-down (§15) — in-page filter over the «Auta» table. The
  //    carrier has no admin vehicles route to link out to, so the tile toggles;
  //    pressing the applied tile again clears it. A tile is a BUCKET (§27.10):
  //    «Długo stojące» is two statuses. ──────────────────────────────────────
  const [statusFilter, setStatusFilter] = useState<CarrierFleetBucket | null>(null);
  const toggleStatus = (bucket: CarrierFleetBucket) => {
    setStatusFilter((prev) => (prev === bucket ? null : bucket));
    setTab('vehicles');
  };

  // ── Fleet payloads — carrier-scoped server-side. High limit so the KPI
  //    counts + tables are complete (the KPI strip cannot paginate). ────────
  const vehiclesQ = useVehicles({ limit: 200 });
  const driversAllQ = useDrivers({ limit: 200 });
  const trailersAllQ = useTrailers({ limit: 200 });

  // ── Phase 12 — guarantee-watchdog compliance for the carrier's own fleet.
  //    Keyed by vehicleId, joined onto the «Auta» rows for the GWARANCJA
  //    column (§12.3). A vehicle absent from `/me` is not guaranteed → dash.
  const complianceQ = useMyGuaranteeCompliance();
  const guaranteeByVehicle = useMemo(() => {
    const map = new Map<string, GuaranteeComplianceItem>();
    for (const item of complianceQ.data?.items ?? []) {
      map.set(item.vehicleId, item);
    }
    return map;
  }, [complianceQ.data]);

  const vehicles = useMemo(
    () => vehiclesQ.data?.items ?? [],
    [vehiclesQ.data],
  );
  const drivers = useMemo(
    () => driversAllQ.data?.items ?? [],
    [driversAllQ.data],
  );
  const trailers = useMemo(
    () => trailersAllQ.data?.items ?? [],
    [trailersAllQ.data],
  );

  // ── KPI buckets (client-computed) — the delegation-driven status ramp
  //    (§6.3.6) in the carrier's four tiles (§27.10): each vehicle carries a
  //    server-computed `lifecycleStatus` + `daysSinceReturn`. «Ciągniki» = the
  //    ENABLED fleet (tiles + `bez_wyjazdu`, which has no tile); «Długo
  //    stojące» = `nieaktywna ∪ do_usuniecia`, its list longest idle first
  //    (`lib/carrier/fleetBuckets.ts`). ───────────────────────────────────────
  const kpi = useMemo(() => carrierFleetCounts(vehicles), [vehicles]);
  const longIdleList = useMemo(() => carrierLongIdleList(vehicles), [vehicles]);

  // «Ciągniki» search (§27.10) — the table follows every keystroke; `?q=`
  // follows after the debounce.
  const vehicleSearch = useUrlSearchTerm({
    param: FLEET_SEARCH_PARAM,
    minLength: 1,
    delay: VEHICLE_SEARCH_DEBOUNCE_MS,
  });
  const vehicleSearchActive = vehicleSearch.term.trim() !== '';

  const shownVehicles = useMemo(
    () =>
      filterFleetVehicles(filterCarrierFleetByBucket(vehicles, statusFilter), vehicleSearch.term),
    [vehicles, statusFilter, vehicleSearch.term],
  );

  // ── Per-tab filter controls (preserve the legacy per-entity search/filter) ─
  const [driverSearch, setDriverSearch] = useState('');
  const [trailerSearch, setTrailerSearch] = useState('');
  const [trailerTypeId, setTrailerTypeId] = useState('');
  const typesQ = useTrailerTypes({ active: true });
  // docs/41 stage 5b (docs/14 §26.9) — the «Typ» filter of «Naczepy» is a
  // <SearchSelect>: «Wszystkie typy» a pinned row with `value=""` (SS3), the
  // types «[SC] name» as in the trailer form, the state local as before.
  const trailerTypeOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: tTrailers('allTypes'), pinned: true },
      ...(typesQ.data ?? []).map((tt) => ({
        value: tt.id,
        label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,
      })),
    ],
    [typesQ.data, tTrailers],
  );

  const driverQ = driverSearch.trim().toLowerCase();
  const filteredDrivers = useMemo(() => {
    if (driverQ.length < 2) return drivers;
    return drivers.filter((d) =>
      `${d.firstName} ${d.lastName}`.toLowerCase().includes(driverQ),
    );
  }, [drivers, driverQ]);

  const trailerQ = trailerSearch.trim().toLowerCase();
  const filteredTrailers = useMemo(() => {
    return trailers.filter((tr) => {
      if (trailerTypeId && tr.trailerType?.id !== trailerTypeId) return false;
      if (trailerQ.length >= 2 && !tr.plateNumber.toLowerCase().includes(trailerQ))
        return false;
      return true;
    });
  }, [trailers, trailerQ, trailerTypeId]);

  // ── Read-only detail modals (vehicles / drivers / trailers) ──────────────
  // The tractor card is `?vehicle={id}` (§27.10) — the current row of the fleet.
  const vehicleCard = useOpenVehicleParam<VehicleDto>(vehiclesQ.data?.items);
  const vehicleTarget = vehicleCard.target;
  const [driverTarget, setDriverTarget] = useState<DriverDto | null>(null);
  const [trailerTarget, setTrailerTarget] = useState<TrailerDto | null>(null);
  // §19.14.4 — the mats dialog on top of the trailer card.
  const [matsTarget, setMatsTarget] = useState<TrailerDto | null>(null);
  // §19.14 D8 — the «Naczepy» tab counts the active trailers never answered.
  const matsHints = matsHintCount(trailers, canWriteMats);

  // ── «Auta» columns — enriched, the carrier holds the full VehicleDto ─────
  const vehicleColumns = useMemo<DataTableColumn<VehicleDto>[]>(
    () => [
      {
        // «Ciągnik»: the plate, the side number under it (carriers see the
        // side number too, docs/32 D5).
        id: 'plate',
        header: tVehCols('vehicle'),
        // The marks (scan, «czeka na uzupełnienie…» — §19.13.3, first of the
        // two waits, BR1 — and «Czeka na przypisanie», §7.9.22 C): which data
        // / why is not the carrier's business. Shared with the phone card.
        cell: (row) => (
          <span className="flex flex-wrap items-center gap-2">
            <VehicleLabel plateNumber={row.plateNumber} sideNumber={row.sideNumber} />
            <CarrierVehicleMarks vehicle={row} />
          </span>
        ),
      },
      {
        id: 'fuelCard',
        header: tVeh('fields.fuelCard'),
        align: 'center',
        cell: (row) =>
          row.fuelCard ? (
            <CarrierFuelCardBadge vehicle={row} />
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      // «Numer boczny» column removed (§12.8) — the internal myfloat
      // designation must never surface to a carrier (same gating as the
      // §12.3.2 status rows / §12.7 episode history / vehicle detail modal).
      {
        id: 'type',
        header: tVehCols('type'),
        cell: (row) => row.type ?? '—',
      },
      {
        id: 'euro',
        header: tVehCols('euro'),
        align: 'center',
        cell: (row) =>
          row.euro ? <Badge variant="muted">{row.euro}</Badge> : '—',
      },
      {
        id: 'adr',
        header: tVehCols('adr'),
        align: 'center',
        cell: (row) =>
          row.adr ? <Badge variant="warning">ADR</Badge> : <span className="text-text-sub">—</span>,
      },
      {
        id: 'gb',
        header: tVehCols('gb'),
        align: 'center',
        cell: (row) => <PermitCell value={row.gb} label={tVehCols('gb')} />,
      },
      {
        id: 'it',
        header: tVehCols('it'),
        align: 'center',
        cell: (row) => <PermitCell value={row.it} label={tVehCols('it')} />,
      },
      {
        id: 'fr',
        header: tVehCols('fr'),
        align: 'center',
        cell: (row) => <PermitCell value={row.fr} label={tVehCols('fr')} />,
      },
      {
        id: 'lastDroveAt',
        header: tVehCols('lastDroveAt'),
        // `lastDroveAt` is a copied wall-clock-labelled-UTC `actualReturnAt` or a
        // UTC-midnight km day — UTC-pinned date helper (docs/19 #16).
        cell: (row) => (
          <span className="tabular-nums">{formatWallClockDate(row.lastDroveAt)}</span>
        ),
      },
      {
        // Vehicle-status rework §6.3.6 — delegation-driven lifecycle badge
        // (the old active/inactive flag is retired; `active=false` surfaces as
        // «Wyłączona»), in the carrier's words (§27.10 — shared with the card).
        id: 'status',
        header: tVehCols('status'),
        cell: (row) => <CarrierVehicleStatus vehicle={row} />,
      },
      {
        // Phase 12 — the porozumienie watchdog cell (§12.3), «Porozumienie»
        // since §27.10 (was «Gwarancja»). Right-most, grouped with STATUS as an
        // oversight signal. Information-only: the row click still opens the
        // read-only detail modal. Vehicles outside the porozumienie (absent
        // from `/me`) show a dash.
        id: 'guarantee',
        header: tPorozumienie('column'),
        cell: (row) => <CarrierPorozumienieCell item={guaranteeByVehicle.get(row.id)} />,
      },
    ],
    [tVehCols, tVeh, tPorozumienie, guaranteeByVehicle],
  );

  const driverColumns = useMemo<DataTableColumn<DriverDto>[]>(
    () => [
      {
        id: 'name',
        header: tDrvCols('name'),
        cell: (row) => (
          // §19.13.3 — the name + the badge; one 20 px line on `≥ sm`.
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">
              {row.firstName} {row.lastName}
            </span>
            {showsRecordUnavailable(row) && <RecordUnavailableBadge kind="driver" />}
          </span>
        ),
      },
      {
        id: 'phone',
        header: tDrvCols('phone'),
        cell: (row) => row.phone ?? '—',
      },
      {
        id: 'idDocument',
        header: tDrvCols('idDocument'),
        cell: (row) => row.idDocumentNumber ?? '—',
      },
      {
        id: 'active',
        header: tDrvCols('status'),
        cell: (row) => <ActiveStatusBadge active={row.active} />,
      },
    ],
    [tDrvCols],
  );

  const trailerColumns = useMemo<DataTableColumn<TrailerDto>[]>(
    () => [
      {
        id: 'plate',
        header: tTrlCols('plate'),
        // §19.13.3 — the plate + the «unavailable» badge; §13.4.1 — the red
        // shortfall (the carrier sees its own too, docs/37 §5.3 decision 2);
        // §19.14.3 (D6, D7) — «Uzupełnij maty»: info, not a block; the row
        // click still opens the card.
        cell: (row) => (
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold">{row.plateNumber}</span>
            {showsRecordUnavailable(row) && <RecordUnavailableBadge kind="trailer" />}
            <CarrierTrailerMarks trailer={row} canWriteMats={canWriteMats} />
          </span>
        ),
      },
      {
        id: 'type',
        header: tTrlCols('type'),
        cell: (row) => trailerTypeText(row),
      },
      {
        id: 'active',
        header: tTrlCols('status'),
        cell: (row) => <ActiveStatusBadge active={row.active} />,
      },
    ],
    [tTrlCols, canWriteMats],
  );

  // No frame of its own — <CarrierPage> of the route frames it (§27.3).
  return (
    <section>
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-extrabold tracking-tight text-text">
            {t('title')}
          </h1>
          <p className="text-sm text-text-sub">{t('subtitle')}</p>
        </div>
        <ContactOpiekunLink className="self-start" />
      </div>

      {/* Inert resource sub-line — kierowcy / naczepy moved OUT of the hero KPI
          strip (§6.3.6); the strip is now a focused vehicle-status ramp. */}
      <p className="mb-4 flex items-center gap-1.5 text-xs text-text-sub">
        <Users size={13} aria-hidden />
        {t('resources', { drivers: drivers.length, trailers: trailers.length })}
      </p>

      {/* KPI strip — the delegation-driven vehicle ramp (§6.3.6) in four tiles
          (§27.10), 100% client-computed from the full VehicleDto payload the
          carrier holds. Two neutral tiles (CIĄGNIKI total + STOJĄCE calm);
          Z WYJAZDEM green, DŁUGO STOJĄCE amber (15–28 AND 29+ days, P7). No
          tile for `bez_wyjazdu` (2026-11-12, rollout-only state) — those
          trucks show their badge in the table and count in CIĄGNIKI. Phone:
          2 × 2. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        {/* AUTA doubles as the reset tile (§15). */}
        <KpiCard
          label={tKpi('vehicles')}
          value={kpi.total}
          tone="neutral"
          icon={Truck}
          loading={vehiclesQ.isLoading}
          onClick={() => {
            setStatusFilter(null);
            setTab('vehicles');
          }}
          selected={statusFilter === null}
          ariaLabel={tFilter('showAllAria', { count: kpi.total })}
        />
        <KpiCard
          label={t('withTrip.label')}
          value={kpi.aktywna}
          tone="green"
          icon={Truck}
          loading={vehiclesQ.isLoading}
          onClick={() => toggleStatus('aktywna')}
          selected={statusFilter === 'aktywna'}
          ariaLabel={tFilter('toggleAria', {
            label: t('withTrip.label'),
            count: kpi.aktywna,
          })}
        />
        <KpiCard
          label={tVehStatus('stojaca.tile')}
          value={kpi.stojaca}
          tone="neutral"
          icon={CircleParking}
          loading={vehiclesQ.isLoading}
          onClick={() => toggleStatus('stojaca')}
          selected={statusFilter === 'stojaca'}
          ariaLabel={tFilter('toggleAria', {
            label: tVehStatus('stojaca.tile'),
            count: kpi.stojaca,
          })}
        />
        <KpiCard
          label={tVehStatus('nieaktywna.tile')}
          value={kpi.longIdle}
          tone="orange"
          icon={PauseCircle}
          loading={vehiclesQ.isLoading}
          onClick={() => toggleStatus('longIdle')}
          selected={statusFilter === 'longIdle'}
          ariaLabel={tFilter('toggleAria', {
            label: tVehStatus('nieaktywna.tile'),
            count: kpi.longIdle,
          })}
        />
      </div>

      {/* «Długo stojące» watchlist (§6.3.6, §27.10) — 15 days and more, ONE
          warning list (the red «Do usunięcia» banner is gone, §6.1 п. 6);
          inert chips, meaning carried by icon + «X dni» text; a 29+ entry
          carries «Stoi od 29+ dni». */}
      {longIdleList.length > 0 && (
        <div className="mb-6 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-warning">
            <PauseCircle size={15} aria-hidden />
            {t('needsAttention.longIdleTitleCarrier')}
          </p>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {longIdleList.map((v) => (
              <li key={v.plateNumber} className="inline-flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 rounded-sm border border-warning/40 bg-card px-2 py-0.5 text-xs font-medium text-text">
                  <VehicleLabel
                    layout="inline"
                    plateNumber={v.plateNumber}
                    sideNumber={v.sideNumber}
                  />
                  <span className="text-text-sub">
                    · {t('needsAttention.days', { days: v.days })}
                  </span>
                </span>
                {v.idle29 ? (
                  <VehicleStatusBadge
                    status="do_usuniecia"
                    daysSinceReturn={v.days}
                    audience="carrier"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as FleetTab)}
        className="w-full"
      >
        <TabsList aria-label={tTabs('ariaLabel')} className="mb-4">
          <TabsTrigger value="vehicles">{tTabs('vehicles')}</TabsTrigger>
          <TabsTrigger value="drivers">{tTabs('drivers')}</TabsTrigger>
          <TabsTrigger value="trailers">
            {tTabs('trailers')}
            {matsHints > 0 && (
              <Badge
                variant="info"
                className="ml-1.5 rounded-full px-1.5 py-0 text-[11px] tabular-nums"
                aria-label={tMats('tabCount', { count: matsHints })}
              >
                {matsHints}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* ── Auta ──────────────────────────────────────────────────────── */}
        <TabsContent value="vehicles">
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <Input
              type="search"
              className="h-10 sm:max-w-xs"
              placeholder={tVehicles('searchPlaceholder')}
              aria-label={tVehicles('searchPlaceholder')}
              value={vehicleSearch.term}
              onChange={(e) => vehicleSearch.setTerm(e.target.value)}
            />
          </div>
          {/* §27.14 — what the badges and the GB / IT / FR / ADR / EURO marks
              mean; closed by default. */}
          <CarrierLegend kind="fleet" />
          {statusFilter && (
            <VehicleStatusFilterBar
              status={CARRIER_FLEET_BUCKET_STATUSES[statusFilter]}
              count={shownVehicles.length}
              onClear={() => setStatusFilter(null)}
              audience="carrier"
            />
          )}
          <ResponsiveList
            rows={shownVehicles}
            columns={vehicleColumns}
            rowKey={(r) => r.id}
            onRowClick={vehicleCard.open}
            rowAriaLabel={(r) => tA11y('showDetails', { name: formatVehicleLabel(r) })}
            renderCard={(row) => (
              <CarrierVehicleCard
                vehicle={row}
                guarantee={guaranteeByVehicle.get(row.id)}
                onOpen={() => vehicleCard.open(row)}
              />
            )}
            isLoading={vehiclesQ.isLoading}
            {...queryErrorProps(vehiclesQ)}
            hasActiveFilters={statusFilter !== null || vehicleSearchActive}
            empty={
              <EmptyState
                icon={Truck}
                title={tVehicles('emptyTitle')}
                message={tVehicles('emptyMessage')}
                action={<ContactOpiekunLink />}
              />
            }
            emptyFiltered={
              vehicleSearchActive ? (
                <EmptyState
                  icon={SearchX}
                  title={tVehicles('emptyFiltered.title')}
                  message={tVehicles('emptyFiltered.message')}
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        vehicleSearch.clear();
                        setStatusFilter(null);
                      }}
                    >
                      {tCommon('clearFilters')}
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={SearchX}
                  title={tFilter('emptyTitle')}
                  message={tFilter('emptyMessage')}
                />
              )
            }
          />
        </TabsContent>

        {/* ── Kierowcy ──────────────────────────────────────────────────── */}
        <TabsContent value="drivers">
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <Input
              type="search"
              className="h-10 sm:max-w-xs"
              placeholder={tDrivers('searchPlaceholder')}
              value={driverSearch}
              onChange={(e) => setDriverSearch(e.target.value)}
            />
          </div>
          <ResponsiveList
            rows={filteredDrivers}
            columns={driverColumns}
            rowKey={(r) => r.id}
            onRowClick={setDriverTarget}
            rowAriaLabel={(r) =>
              tA11y('showDetails', { name: `${r.firstName} ${r.lastName}` })
            }
            renderCard={(row) => (
              <CarrierDriverCard driver={row} onOpen={() => setDriverTarget(row)} />
            )}
            isLoading={driversAllQ.isLoading}
            {...queryErrorProps(driversAllQ)}
            hasActiveFilters={driverQ.length >= 2}
            empty={
              <EmptyState
                icon={UserRound}
                title={tDrivers('emptyTitle')}
                message={tDrivers('emptyMessage')}
                action={<ContactOpiekunLink />}
              />
            }
            emptyFiltered={
              <EmptyState
                icon={SearchX}
                title={tDrivers('emptyFiltered.title')}
                message={tDrivers('emptyFiltered.message')}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setDriverSearch('')}
                  >
                    {tCommon('clearFilters')}
                  </Button>
                }
              />
            }
          />
        </TabsContent>

        {/* ── Naczepy ───────────────────────────────────────────────────── */}
        <TabsContent value="trailers">
          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <Input
              type="search"
              className="h-10 sm:max-w-xs"
              placeholder={tTrailers('searchPlaceholder')}
              value={trailerSearch}
              onChange={(e) => setTrailerSearch(e.target.value)}
            />
            <SearchSelect
              id="carrier-fleet-trailer-type-filter"
              ariaLabel={tTrailers('filterByType')}
              className="sm:max-w-xs"
              value={trailerTypeId}
              onChange={setTrailerTypeId}
              options={trailerTypeOptions}
              loading={typesQ.isLoading}
              error={typesQ.isError && !typesQ.data}
              onRetry={() => void typesQ.refetch()}
            />
          </div>
          <ResponsiveList
            rows={filteredTrailers}
            columns={trailerColumns}
            rowKey={(r) => r.id}
            onRowClick={setTrailerTarget}
            rowAriaLabel={(r) => tA11y('showDetails', { name: r.plateNumber })}
            renderCard={(row) => (
              <CarrierTrailerCard
                trailer={row}
                canWriteMats={canWriteMats}
                onOpen={() => setTrailerTarget(row)}
              />
            )}
            isLoading={trailersAllQ.isLoading}
            {...queryErrorProps(trailersAllQ)}
            hasActiveFilters={Boolean(trailerQ.length >= 2 || trailerTypeId)}
            empty={
              <EmptyState
                icon={Container}
                title={tTrailers('emptyTitle')}
                message={tTrailers('emptyMessage')}
                action={<ContactOpiekunLink />}
              />
            }
            emptyFiltered={
              <EmptyState
                icon={SearchX}
                title={tTrailers('emptyFiltered.title')}
                message={tTrailers('emptyFiltered.message')}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setTrailerSearch('');
                      setTrailerTypeId('');
                    }}
                  >
                    {tCommon('clearFilters')}
                  </Button>
                }
              />
            }
          />
        </TabsContent>
      </Tabs>

      {/* ── Read-only detail modals ─────────────────────────────────────── */}
      <VehicleDetailModal
        open={vehicleTarget !== null}
        onOpenChange={(o) => {
          if (!o) vehicleCard.close();
        }}
        vehicle={vehicleTarget}
        hideCarrier
        audience="carrier"
      />
      <DriverDetailModal
        open={driverTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDriverTarget(null);
        }}
        driver={driverTarget}
      />
      <TrailerDetailModal
        open={trailerTarget !== null}
        onOpenChange={(o) => {
          if (!o) setTrailerTarget(null);
        }}
        trailer={trailerTarget}
        onEditMats={
          canWriteMats && trailerTarget ? () => setMatsTarget(trailerTarget) : undefined
        }
      />
      <TrailerMatsDialog
        open={matsTarget !== null}
        onOpenChange={(o) => {
          if (!o) setMatsTarget(null);
        }}
        trailer={matsTarget}
        onSaved={(saved) => setTrailerTarget(saved)}
        onGone={() => setTrailerTarget(null)}
      />
    </section>
  );
}
