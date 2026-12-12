'use client';

// Admin CRUD — drivers.
//
// Client view of `/employee/drivers`; the route's own `page.tsx` (same
// directory) gates it server-side with `requirePermission('drivers.read',
// { onDenied: 'forbidden' })`, mirrored at the edge by `PATH_PERMISSIONS` in
// `lib/roles.ts` (UWAGI #17). The opiekun reaches it too (Phase 5.1) — rows
// are ownership-scoped by the API.
//
// docs/14 §19.11.4 / §19.11.5 (stage 4 of §19.11.13, 2026-11-19) — «Do
// uzupełnienia»: with `fleet.write` the row badge in the «Imię Nazwisko» cell
// opens the edit form at the first marked field (no card) and returns to the
// table, focus on the row; the card's badges open it at their field and return
// to the refreshed card. The card's «Edytuj» returns to the table, as before.
// The bare badges of «Telefon» / «Dokument» stay static (§19.11.5). The card /
// form state is `useFleetEditRelay`.
//
// docs/41 stage 5c (docs/14 §26.9) — the «Przewoźnik» filter is
// `<CarrierSelect>` over every carrier of the caller's scope
// (`/lookups/carriers`; `/carriers?limit=200` cut the list at 200), «Wszyscy
// przewoźnicy» a pinned row with `value=""`; the local state unchanged.

import { Pencil, Plus, SearchX, Trash2, UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { DriverDto } from '@magguarantee/shared';

import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { DriverDetailModal } from '@/components/drivers/DriverDetailModal';
import { Badge } from '@/components/ui/Badge';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { pendingFillAction, pendingHeaderBadgeProps } from '@/components/fleet/pendingFill';
import { Button } from '@/components/ui/Button';
import { ConfirmDeleteWithReasonDialog } from '@/components/ui/ConfirmDeleteWithReasonDialog';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { ApiResponseError } from '@/lib/api/client';
import { getDriver } from '@/lib/api/drivers';
import { rowAnchorProps, withPendingRowHint } from '@/lib/forms/fleetEditRelay';
import { useFleetEditRelay } from '@/lib/forms/useFleetEditRelay';
import { useCan } from '@/lib/hooks/useCan';
import {
  DRIVERS_KEY,
  useDeleteDriver,
  useDrivers,
  useHardDeleteDriver,
} from '@/lib/hooks/useDrivers';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { DriverFormDialog } from './DriverFormDialog';

export default function DriversView() {
  const t = useTranslations('drivers');
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const tA11y = useTranslations('fleet.a11y');
  const tPending = useTranslations('pendingData');
  // The delete row-action renders for every holder of `fleet.write` (admin and
  // opiekun), but they hit DIFFERENT endpoints (docs/13-api-design.md): a
  // holder of `fleet.hard_delete` (admin) runs a physical hard-delete with a
  // mandatory powód (`DELETE /drivers/:id/hard`); everyone else runs a SOFT
  // delete of their own driver (`DELETE /drivers/:id`, sets `deletedAt`,
  // restorable server-side). Carriers are the exception — there opiekun gets
  // no delete at all (see carriers/CarriersView.tsx). The same right makes the
  // row badge a button (§19.11.9; the card gates its own badges).
  const canWriteFleet = useCan('fleet.write');
  const canDelete = canWriteFleet;
  const canHardDelete = useCan('fleet.hard_delete');
  const [search, setSearch] = useState('');
  const [carrierId, setCarrierId] = useState<string>('');

  const listQ = useDrivers({
    q: search.length >= 2 ? search : undefined,
    carrierId: carrierId || undefined,
    limit: 50,
  });
  const { data, isLoading } = listQ;

  // Phase 6 — a plain row click opens the read-only detail card; its «Edytuj»
  // closes it and opens the edit form (docs/14 §6.11) — never both at once.
  // The card reads the driver BY ID from the live list. §19.11.4 — where the
  // form returns.
  const relay = useFleetEditRelay<DriverDto>({
    rows: data?.items,
    resourceKey: DRIVERS_KEY,
    fetchOne: getDriver,
  });
  const { cancelPendingReturn, fillFromRow, openEdit } = relay;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DriverDto | null>(null);
  const hardDeleteM = useHardDeleteDriver({ meta: SUPPRESS_GLOBAL_ERROR });
  const softDeleteM = useDeleteDriver({ meta: SUPPRESS_GLOBAL_ERROR });

  const hasActiveFilters = Boolean(search.length >= 2 || carrierId);
  const clearFilters = () => {
    setSearch('');
    setCarrierId('');
  };

  // Opens whichever delete dialog matches the caller (reason dialog for a hard
  // delete, bare confirm for a soft one) — both share this target/open pair.
  const openDelete = useCallback(
    (row: DriverDto) => {
      cancelPendingReturn();
      setDeleteTarget(row);
      setDeleteOpen(true);
    },
    [cancelPendingReturn],
  );

  const columns = useMemo<DataTableColumn<DriverDto>[]>(
    () => [
      {
        // The row anchor lets the page focus this row's <tr> (§19.11.4).
        id: 'name',
        header: `${t('fields.firstName')} ${t('fields.lastName')}`,
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">
              {row.firstName} {row.lastName}
            </span>
            {/* §19.10.1 — import placeholders still to fill (staff only).
                §19.11.5 — with `fleet.write` a button: the edit form at the
                first marked field, back to the table (no card). */}
            <PendingDataBadge
              entity="driver"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                pendingFillAction(canWriteFleet, (key) => fillFromRow(row, key)),
                'driver',
                row.pendingFields,
              )}
            />
          </span>
        ),
      },
      {
        id: 'carrier',
        header: t('fields.carrier'),
        cell: (row) => row.carrier?.name ?? row.carrier?.login ?? '—',
      },
      {
        id: 'phone',
        header: t('fields.phone'),
        cell: (row) =>
          row.pendingFields.includes('phone') ? <PendingDataBadge /> : row.phone || '—',
      },
      {
        id: 'idDocument',
        header: t('fields.idDocumentNumber'),
        cell: (row) =>
          row.pendingFields.includes('idDocumentNumber') ? (
            <PendingDataBadge />
          ) : (
            row.idDocumentNumber || '—'
          ),
      },
      {
        id: 'active',
        header: t('fields.active'),
        cell: (row) =>
          row.active ? (
            <Badge variant="success">{tCommon('active')}</Badge>
          ) : (
            <Badge variant="muted">{tCommon('inactive')}</Badge>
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
              label: canHardDelete ? tConfirm('confirm') : tConfirm('softConfirm'),
              icon: Trash2,
              destructive: true,
              onSelect: () => openDelete(row),
            });
          }
          return (
            <div className="flex items-center justify-end">
              <RowActionsMenu
                label={`${tCommon('actions')} — ${row.firstName} ${row.lastName}`}
                actions={actions}
              />
            </div>
          );
        },
      },
    ],
    [t, tCommon, tConfirm, canDelete, canHardDelete, canWriteFleet, openDelete, openEdit, fillFromRow],
  );

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <Button size="sm" onClick={relay.openCreate}>
          <Plus size={14} />
          {t('newDriver')}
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
          id="drivers-carrier-filter"
          ariaLabel={t('filters.carrierLabel')}
          allLabel={t('filters.allCarriers')}
          className="sm:max-w-xs"
          value={carrierId}
          onChange={setCarrierId}
        />
      </div>

      <DataTable
        rows={data?.items ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        onRowClick={relay.openDetail}
        // §6.4.3 + §19.11.6 A — a marked row says so: the badge inside a
        // `role="button"` row is not read with it.
        rowAriaLabel={(r) =>
          withPendingRowHint(
            tA11y('showDetails', { name: `${r.firstName} ${r.lastName}` }),
            'driver',
            r.pendingFields,
            tPending('rowHint'),
          )
        }
        isLoading={isLoading}
        {...queryErrorProps(listQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={UserRound}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
            action={
              <Button size="sm" onClick={relay.openCreate}>
                <Plus size={14} />
                {t('newDriver')}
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

      <DriverDetailModal
        open={relay.detail.open}
        onOpenChange={relay.detail.onOpenChange}
        driver={relay.detail.record}
        onEdit={relay.detail.onEdit}
        onFillPending={relay.detail.onFillPending}
      />

      <DriverFormDialog
        open={relay.form.open}
        driver={relay.form.record}
        focusPendingField={relay.form.focusPendingField}
        onClose={relay.form.onClose}
      />

      {/* `fleet.hard_delete` (admin) — physical hard-delete with a mandatory powód. */}
      {canHardDelete && (
        <ConfirmDeleteWithReasonDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          entityLabel={tConfirm('entityLabel.driver')}
          entityName={
            deleteTarget
              ? `${deleteTarget.firstName} ${deleteTarget.lastName}`
              : ''
          }
          isLoading={hardDeleteM.isPending}
          onConfirm={async (reason) => {
            if (!deleteTarget) return;
            try {
              await hardDeleteM.mutateAsync({
                id: deleteTarget.id,
                body: { reason },
              });
              toast.success(tConfirm('deletedToast'));
            } catch (err) {
              // 409 = record still has referencing rows; the backend sends a
              // human-readable Polish «Nie można trwale usunąć…». Show it verbatim.
              if (err instanceof ApiResponseError && err.status === 409) {
                toast.error(err.message);
              } else {
                toast.error(tConfirm('errorToast'));
              }
              throw err;
            }
          }}
        />
      )}

      {/* `fleet.write` without hard delete (opiekun) — soft delete (restorable), no powód. */}
      {canDelete && !canHardDelete && (
        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title={tConfirm('softTitle', {
            entityLabel: tConfirm('entityLabel.driver'),
          })}
          body={tConfirm('softBody', {
            entityName: deleteTarget
              ? `${deleteTarget.firstName} ${deleteTarget.lastName}`
              : '',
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
