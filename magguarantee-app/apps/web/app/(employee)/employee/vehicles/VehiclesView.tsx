'use client';

// Admin CRUD — vehicles. The list table only shows the most useful 6 columns
// (per the Phase 2 spec — don't gold-plate). The full 36-field edit happens
// in the sheet.
//
// Client view of `/employee/vehicles`; the route's own `page.tsx` (same
// directory) gates it server-side with `requirePermission('vehicles.read',
// { onDenied: 'forbidden' })`, mirrored at the edge by `PATH_PERMISSIONS` in
// `lib/roles.ts` (UWAGI #17). The opiekun reaches it too (Phase 5.1) — rows
// are ownership-scoped by the API.
//
// docs/14 §15 — this list is the drill-down target of the «Moja opieka» KPI
// tiles, so its two deep-linkable filters (lifecycle status + carrier) live in
// the URL (`?status=` / `?carrier=`), not in component state: a tile link, the
// two filter pickers and the back button then all describe the same view. `search`
// stays local — keystrokes must not write history. Both URL filters are applied
// SERVER-side (`GET /vehicles?lifecycleStatus=&carrierId=`), so the row set
// matches the tile count instead of being a slice of the first page.
//
// docs/31 (2026-11-04, docs/14 §20.1) — the Kontrola comparison cells link here
// with `?inRoute=0` / `?gps=0` / `?agreement=0` (also `=1`). They have no
// picker: an active one is a removable chip above the table («Bez GPS ×»),
// applied server-side like the other two, and «Wyczyść filtry» drops it too.
//
// docs/41 stage 5c (docs/14 §26.9) — the two filters are <SearchSelect>s, the
// URL wiring unchanged: «Przewoźnik» is `<CarrierSelect>` over every carrier of
// the caller's scope (`/lookups/carriers`; `/carriers?limit=200` cut the list
// at 200), «Status» the six buckets; «Wszyscy / Wszystkie …» a pinned row with
// `value=""` (SS3), `ariaLabel` the former `aria-label`.
//
// docs/14 §19.11.4 / §19.11.5 (stage 4 of §19.11.13, 2026-11-19) — «Do
// uzupełnienia»: with `fleet.write` the row badge in the «Pojazd» cell opens
// the edit form at the first marked field (no card) and returns to the table,
// focus on the row; the card's badges open it at their field and return to the
// refreshed card. The card's «Edytuj» returns to the table, as before. The
// card / form state is `useFleetEditRelay` (shared with Naczepy / Kierowcy).

import { Pencil, Plus, SearchX, Truck, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { formatVehicleLabel, type VehicleDto } from '@magguarantee/shared';

import { VehicleStatusBadge } from '@/components/carrier/VehicleStatusBadge';
import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { VehicleDetailModal } from '@/components/vehicles/VehicleDetailModal';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { pendingFillAction, pendingHeaderBadgeProps } from '@/components/fleet/pendingFill';
import { getVehicle } from '@/lib/api/vehicles';
import { rowAnchorProps, withPendingRowHint } from '@/lib/forms/fleetEditRelay';
import { useFleetEditRelay } from '@/lib/forms/useFleetEditRelay';
import { useCan } from '@/lib/hooks/useCan';
import { VEHICLES_KEY, useDeleteVehicle, useVehicles } from '@/lib/hooks/useVehicles';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { staffAssignmentBadges } from '@/lib/vehicles/vehicleAssignmentBadges';
import {
  VEHICLE_CARRIER_PARAM,
  VEHICLE_FLAG_PARAMS,
  VEHICLE_STATUS_OPTIONS,
  VEHICLE_STATUS_PARAM,
  parseVehicleFlagFilters,
  parseVehicleStatusParam,
} from '@/lib/vehicles-filter';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { VehicleFormDialog } from './VehicleFormDialog';

// TODO: GpsStatus column when Phase 5 fleet UI lands
// (locked spec in docs/14-design-system.md § GPS status indicator).

export default function VehiclesView() {
  const t = useTranslations('vehicles');
  const tTeam = useTranslations('team');
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const tVehStatus = useTranslations('vehicleStatus');
  const tA11y = useTranslations('fleet.a11y');
  const tPending = useTranslations('pendingData');
  // The delete row-action renders for every holder of `fleet.write` (admin and
  // opiekun), and since the vehicle hard-delete endpoint was RETIRED
  // (Vehicle-status rework), they all run the same SOFT delete
  // (`DELETE /vehicles/:id`, sets `deletedAt`, restorable server-side).
  // Carriers are the exception — they get no delete at all (backend-locked out
  // of fleet mutations). The same right makes the row badge a button
  // (§19.11.9; the card gates its own badges).
  const canWriteFleet = useCan('fleet.write');
  const canDelete = canWriteFleet;
  const [search, setSearch] = useState('');

  // ── URL-backed filters (§15) ────────────────────────────────────────────
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const status = parseVehicleStatusParam(searchParams.get(VEHICLE_STATUS_PARAM));
  const carrierId = searchParams.get(VEHICLE_CARRIER_PARAM) ?? '';
  // docs/31 — the Kontrola drill-down flags (`null` = not filtered).
  const flags = parseVehicleFlagFilters(searchParams);
  const activeFlags = VEHICLE_FLAG_PARAMS.flatMap((param) => {
    const value = flags[param];
    return value === null ? [] : [{ param, value }];
  });

  /** Writes one filter param (empty → removed). `replace`, not `push`: flipping
   *  a filter is a refinement of the current view, not a new destination — the
   *  back button should leave the list, not walk back through every filter. */
  const setFilterParam = useCallback(
    (key: string, value: string) => {
      const next = new URLSearchParams(searchParams.toString());
      if (value) next.set(key, value);
      else next.delete(key);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const listQ = useVehicles({
    q: search.length >= 2 ? search : undefined,
    carrierId: carrierId || undefined,
    lifecycleStatus: status ?? undefined,
    inRoute: flags.inRoute ?? undefined,
    gps: flags.gps ?? undefined,
    agreement: flags.agreement ?? undefined,
    // 200 (the schema max), not 50: a status-filtered view has to hold every
    // vehicle the KPI tile counted, and the table has no pagination control.
    limit: 200,
  });
  const { data, isLoading } = listQ;

  // §15 — lifecycle-status filter. Lists all SIX buckets (incl. «Bez
  // wyjazdu», 2026-11-12), and «Wyłączone», which has no KPI tile but is a
  // legitimate thing to look up once the filter exists.
  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allStatuses'), pinned: true },
      ...VEHICLE_STATUS_OPTIONS.map((s) => ({ value: s, label: tVehStatus(`${s}.tile`) })),
    ],
    [t, tVehStatus],
  );

  // Phase 6 — a plain row click opens the read-only detail card; its «Edytuj»
  // closes it and opens the edit form (docs/14 §6.11) — never both at once.
  // The card reads the vehicle BY ID from the live list, so «Zdejmij planistę»
  // (§7.9.23) and a save are in it, and the edit form opens on that copy (A6,
  // not with the removed planista locked). §19.11.4 — where the form returns.
  const relay = useFleetEditRelay<VehicleDto>({
    rows: data?.items,
    resourceKey: VEHICLES_KEY,
    fetchOne: getVehicle,
  });
  const { cancelPendingReturn, fillFromRow, openEdit } = relay;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<VehicleDto | null>(null);
  const softDeleteM = useDeleteVehicle({ meta: SUPPRESS_GLOBAL_ERROR });

  const hasActiveFilters = Boolean(
    search.length >= 2 || carrierId || status || activeFlags.length > 0,
  );
  const clearFilters = useCallback(() => {
    setSearch('');
    // One navigation for every URL param (status, carrier and the Kontrola
    // flags) — several `setFilterParam` calls in a row would race on the same
    // (stale) `searchParams` snapshot.
    router.replace(pathname, { scroll: false });
  }, [pathname, router]);

  // Opens whichever delete dialog matches the current role (reason dialog for
  // admin, bare confirm for opiekun) — both share this target/open pair.
  const openDelete = useCallback(
    (row: VehicleDto) => {
      cancelPendingReturn();
      setDeleteTarget(row);
      setDeleteOpen(true);
    },
    [cancelPendingReturn],
  );

  const columns = useMemo<DataTableColumn<VehicleDto>[]>(
    () => [
      {
        // The plate first, the side number under it (<VehicleLabel>).
        // The row anchor lets the page focus this row's <tr> (§19.11.4).
        id: 'plate',
        header: t('columns.vehicle'),
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <VehicleLabel plateNumber={row.plateNumber} sideNumber={row.sideNumber} />
            {/* Amber «Brak skanu porozumienia» — non-blocking (§13.2.3). */}
            {row.agreementScanMissing && (
              <Badge variant="warning">{t('agreementScanMissing')}</Badge>
            )}
            {/* §19.10.1 — import placeholders still to fill (staff only).
                §19.11.5 — with `fleet.write` a button: the edit form at the
                first marked field, back to the table (no card). */}
            <PendingDataBadge
              entity="vehicle"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                pendingFillAction(canWriteFleet, (key) => fillFromRow(row, key)),
                'vehicle',
                row.pendingFields,
              )}
            />
          </span>
        ),
      },
      {
        id: 'fuelCard',
        header: t('fields.fuelCard'),
        align: 'center',
        cell: (row) =>
          row.fuelCard ? (
            row.fuelCardBlocked ? (
              <Badge variant="danger">{t('fuelCardStatus.blocked')}</Badge>
            ) : (
              <Badge variant="success">{t('fuelCardStatus.active')}</Badge>
            )
          ) : (
            <span className="text-text-sub">—</span>
          ),
      },
      {
        id: 'carrier',
        header: t('fields.carrier'),
        cell: (row) => row.carrier?.name ?? row.carrier?.login ?? '—',
      },
      {
        // §7.9.22 B — no planista: «Brak planisty» in place of «—» (the
        // native title says why it matters).
        id: 'planner',
        header: t('fields.planner'),
        cell: (row) =>
          staffAssignmentBadges(row).noPlanner ? (
            <Badge variant="warning" title={t('unassigned.warning')}>
              {t('unassigned.noPlanner')}
            </Badge>
          ) : (
            row.planner?.name ?? row.planner?.login ?? '—'
          ),
      },
      {
        // §7.9.22 B — no team: «Brak zespołu». An inactive team is a team.
        id: 'dispatchTeam',
        header: t('fields.dispatchTeam'),
        cell: (row) =>
          staffAssignmentBadges(row).noTeam ? (
            <Badge variant="warning" title={t('unassigned.warning')}>
              {tTeam('noTeam')}
            </Badge>
          ) : (
            row.dispatchTeam?.name ?? '—'
          ),
      },
      {
        id: 'type',
        header: t('fields.type'),
        // docs/14 §19.10.1 — a marked type is the import placeholder (`STD`).
        cell: (row) =>
          row.pendingFields.includes('type') ? <PendingDataBadge /> : (row.type ?? '—'),
      },
      {
        // Vehicle-status rework §6.3.6 — delegation-driven lifecycle badge
        // (retires the active/inactive flag; `active=false` → «Wyłączona»).
        id: 'status',
        header: t('fields.active'),
        cell: (row) => (
          <VehicleStatusBadge
            status={row.lifecycleStatus}
            daysSinceReturn={row.daysSinceReturn}
          />
        ),
      },
      {
        id: 'actions',
        header: <span className="sr-only">{tCommon('actions')}</span>,
        align: 'right',
        width: 'tight',
        cell: (row) => {
          const actions: RowAction[] = [
            {
              key: 'edit',
              label: tCommon('edit'),
              icon: Pencil,
              onSelect: () => openEdit(row),
            },
          ];
          if (canDelete) {
            actions.push({
              key: 'delete',
              label: tConfirm('softConfirm'),
              icon: Trash2,
              destructive: true,
              onSelect: () => openDelete(row),
            });
          }
          return (
            <div className="flex items-center justify-end">
              <RowActionsMenu
                label={`${tCommon('actions')} — ${formatVehicleLabel(row)}`}
                actions={actions}
              />
            </div>
          );
        },
      },
    ],
    [t, tTeam, tCommon, tConfirm, canDelete, canWriteFleet, openDelete, openEdit, fillFromRow],
  );

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <Button size="sm" onClick={relay.openCreate}>
          <Plus size={14} />
          {t('newVehicle')}
        </Button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mb-4">
        <Input
          type="search"
          className="sm:max-w-xs"
          placeholder={t('filters.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <CarrierSelect
          id="vehicles-carrier-filter"
          ariaLabel={t('filters.carrierLabel')}
          allLabel={t('filters.allCarriers')}
          className="sm:max-w-xs"
          value={carrierId}
          onChange={(next) => setFilterParam(VEHICLE_CARRIER_PARAM, next)}
        />
        <SearchSelect
          id="vehicles-status-filter"
          ariaLabel={t('filters.statusLabel')}
          className="sm:max-w-xs"
          value={status ?? ''}
          onChange={(next) => setFilterParam(VEHICLE_STATUS_PARAM, next)}
          options={statusOptions}
        />
      </div>

      {/* docs/14 §20.1 — the Kontrola flags have no picker; each active one
          is a chip (a button named «Usuń filtr: …») that removes itself. */}
      {activeFlags.length > 0 ? (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label={t('filters.activeFlagsLabel')}>
          {activeFlags.map(({ param, value }) => {
            const label = t(`filters.${param}.${value ? '1' : '0'}`);
            return (
              <li key={param}>
                <button
                  type="button"
                  onClick={() => setFilterParam(param, '')}
                  aria-label={t('filters.removeChipAria', { label })}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-brand/60 bg-brand-50/40 px-2.5 py-1 text-xs font-medium text-text hover:bg-brand-50 dark:bg-brand/10 dark:hover:bg-brand/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  {label}
                  <X size={12} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <DataTable
        rows={data?.items ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        onRowClick={relay.openDetail}
        // §6.4.3 + §19.11.6 A — a marked row says so: the badge inside a
        // `role="button"` row is not read with it.
        rowAriaLabel={(r) =>
          withPendingRowHint(
            tA11y('showDetails', { name: formatVehicleLabel(r) }),
            'vehicle',
            r.pendingFields,
            tPending('rowHint'),
          )
        }
        isLoading={isLoading}
        {...queryErrorProps(listQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={Truck}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
            action={
              <Button size="sm" onClick={relay.openCreate}>
                <Plus size={14} />
                {t('newVehicle')}
              </Button>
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

      <VehicleDetailModal
        open={relay.detail.open}
        onOpenChange={relay.detail.onOpenChange}
        vehicle={relay.detail.record}
        onEdit={relay.detail.onEdit}
        onFillPending={relay.detail.onFillPending}
      />

      <VehicleFormDialog
        open={relay.form.open}
        vehicle={relay.form.record}
        focusPendingField={relay.form.focusPendingField}
        onClose={relay.form.onClose}
      />

      {/* Admin + opiekun — soft delete, no powód. The vehicle hard-delete
          endpoint was retired (Vehicle-status rework); admin no longer runs a
          physical delete. The copy does NOT promise re-adding: a soft-deleted
          plate is blocked from recreation (409 VEHICLE_PLATE_SOFT_DELETED), so
          the same registration number cannot be added to the system again —
          hence the vehicle-specific `vehicleSoftBody` (not the shared
          `softBody`, which drivers/trailers/carriers keep). */}
      {canDelete && (
        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title={tConfirm('softTitle', {
            entityLabel: tConfirm('entityLabel.vehicle'),
          })}
          body={tConfirm('vehicleSoftBody', {
            entityName: deleteTarget ? formatVehicleLabel(deleteTarget) : '',
          })}
          confirmLabel={tConfirm('softConfirm')}
          cancelLabel={tConfirm('cancel')}
          onConfirm={async () => {
            if (!deleteTarget) return;
            try {
              await softDeleteM.mutateAsync(deleteTarget.id);
              toast.success(tConfirm('deletedToast'));
            } catch (err) {
              toast.error(tConfirm('errorToast'));
              throw err;
            }
          }}
        />
      )}
    </section>
  );
}
