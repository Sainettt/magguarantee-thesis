'use client';

// Admin CRUD — trailers.
//
// Client view of `/employee/trailers`; the route's own `page.tsx` (same
// directory) gates it server-side with `requirePermission('trailers.read',
// { onDenied: 'forbidden' })`, mirrored at the edge by `PATH_PERMISSIONS` in
// `lib/roles.ts` (UWAGI #17). The opiekun reaches it too (Phase 5.1) — rows
// are ownership-scoped by the API.
//
// docs/14 §19.11.4 / §19.11.5 (stage 4 of §19.11.13, 2026-11-19) — «Do
// uzupełnienia»: with `fleet.write` the row badge in the «Nr rejestracyjny»
// cell opens the edit form at the first marked field (no card) and returns to
// the table, focus on the row; the card's badges open it at their field and
// return to the refreshed card. The card's «Edytuj» returns to the table, as
// before. The card / form state is `useFleetEditRelay`.
//
// docs/41 stage 5c (docs/14 §26.9) — the two filters are <SearchSelect>s, the
// local state unchanged: «Przewoźnik» is `<CarrierSelect>` over every carrier
// of the caller's scope (`/lookups/carriers`; `/carriers?limit=200` cut the
// list at 200), «Typ» the active trailer types «[SC] name» (as the portal's
// «Flota → Naczepy»); «Wszyscy / Wszystkie …» a pinned row with `value=""`.

import { Container, Pencil, Plus, SearchX, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { TrailerDto } from '@magguarantee/shared';

import { CarrierSelect } from '@/components/carriers/CarrierSelect';
import { TrailerDetailModal } from '@/components/trailers/TrailerDetailModal';
import { Badge } from '@/components/ui/Badge';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { SecuringShortfallBadge } from '@/components/trailers/SecuringShortfall';
import { pendingFillAction, pendingHeaderBadgeProps } from '@/components/fleet/pendingFill';
import { Button } from '@/components/ui/Button';
import { ConfirmDeleteWithReasonDialog } from '@/components/ui/ConfirmDeleteWithReasonDialog';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { ApiResponseError } from '@/lib/api/client';
import { getTrailer } from '@/lib/api/trailers';
import { rowAnchorProps, withPendingRowHint } from '@/lib/forms/fleetEditRelay';
import { useFleetEditRelay } from '@/lib/forms/useFleetEditRelay';
import { useCan } from '@/lib/hooks/useCan';
import { useTrailerTypes } from '@/lib/hooks/useTrailerTypes';
import {
  TRAILERS_KEY,
  useDeleteTrailer,
  useHardDeleteTrailer,
  useTrailers,
} from '@/lib/hooks/useTrailers';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { TrailerFormDialog } from './TrailerFormDialog';

export default function TrailersView() {
  const t = useTranslations('trailers');
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const tA11y = useTranslations('fleet.a11y');
  const tPending = useTranslations('pendingData');
  // The delete row-action renders for every holder of `fleet.write` (admin and
  // opiekun), but they hit DIFFERENT endpoints (docs/13-api-design.md): a
  // holder of `fleet.hard_delete` (admin) runs a physical hard-delete with a
  // mandatory powód (`DELETE /trailers/:id/hard`); everyone else runs a SOFT
  // delete of their own trailer (`DELETE /trailers/:id`, sets `deletedAt`,
  // restorable server-side). Carriers are the exception — there opiekun gets
  // no delete at all (see carriers/CarriersView.tsx). The same right makes the
  // row badge a button (§19.11.9; the card gates its own badges).
  const canWriteFleet = useCan('fleet.write');
  const canDelete = canWriteFleet;
  const canHardDelete = useCan('fleet.hard_delete');
  const [search, setSearch] = useState('');
  const [carrierId, setCarrierId] = useState<string>('');
  const [trailerTypeId, setTrailerTypeId] = useState<string>('');

  const listQ = useTrailers({
    q: search.length >= 2 ? search : undefined,
    carrierId: carrierId || undefined,
    trailerTypeId: trailerTypeId || undefined,
    limit: 50,
  });
  const { data, isLoading } = listQ;

  const typesQ = useTrailerTypes({ active: true });
  const trailerTypeOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allTypes'), pinned: true },
      ...(typesQ.data ?? []).map((tt) => ({
        value: tt.id,
        label: tt.shortCode ? `[${tt.shortCode}] ${tt.name}` : tt.name,
      })),
    ],
    [typesQ.data, t],
  );

  // Phase 6 — a plain row click opens the read-only detail card; its «Edytuj»
  // closes it and opens the edit form (docs/14 §6.11) — never both at once.
  // The card reads the trailer BY ID from the live list. §19.11.4 — where the
  // form returns.
  const relay = useFleetEditRelay<TrailerDto>({
    rows: data?.items,
    resourceKey: TRAILERS_KEY,
    fetchOne: getTrailer,
  });
  const { cancelPendingReturn, fillFromRow, openEdit } = relay;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TrailerDto | null>(null);
  const hardDeleteM = useHardDeleteTrailer({ meta: SUPPRESS_GLOBAL_ERROR });
  const softDeleteM = useDeleteTrailer({ meta: SUPPRESS_GLOBAL_ERROR });

  const hasActiveFilters = Boolean(
    search.length >= 2 || carrierId || trailerTypeId,
  );
  const clearFilters = () => {
    setSearch('');
    setCarrierId('');
    setTrailerTypeId('');
  };

  // Opens whichever delete dialog matches the caller (reason dialog for a hard
  // delete, bare confirm for a soft one) — both share this target/open pair.
  const openDelete = useCallback(
    (row: TrailerDto) => {
      cancelPendingReturn();
      setDeleteTarget(row);
      setDeleteOpen(true);
    },
    [cancelPendingReturn],
  );

  const columns = useMemo<DataTableColumn<TrailerDto>[]>(
    () => [
      {
        // The row anchor lets the page focus this row's <tr> (§19.11.4).
        id: 'plate',
        header: t('fields.plateNumber'),
        cell: (row) => (
          <span {...rowAnchorProps(row.id)} className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold">{row.plateNumber}</span>
            {/* §19.10.1 — import placeholders still to fill (staff only).
                §19.11.5 — with `fleet.write` a button: the edit form at the
                first marked field, back to the table (no card). */}
            <PendingDataBadge
              entity="trailer"
              pendingFields={row.pendingFields}
              context="tableRow"
              {...pendingHeaderBadgeProps(
                pendingFillAction(canWriteFleet, (key) => fillFromRow(row, key)),
                'trailer',
                row.pendingFields,
              )}
            />
            {/* docs/14 §13.4.1 — pasy / maty / belki below 3 (display only). */}
            <SecuringShortfallBadge trailer={row} />
          </span>
        ),
      },
      {
        id: 'carrier',
        header: t('fields.carrier'),
        cell: (row) => row.carrier?.name ?? row.carrier?.login ?? '—',
      },
      {
        id: 'type',
        header: t('fields.trailerType'),
        cell: (row) =>
          // §19.10.1 — a marked type is the import placeholder, not an answer.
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
                label={`${tCommon('actions')} — ${row.plateNumber}`}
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
          {t('newTrailer')}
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
          id="trailers-carrier-filter"
          ariaLabel={t('filters.carrierLabel')}
          allLabel={t('filters.allCarriers')}
          className="sm:max-w-xs"
          value={carrierId}
          onChange={setCarrierId}
        />
        <SearchSelect
          id="trailers-type-filter"
          ariaLabel={t('filters.typeLabel')}
          className="sm:max-w-xs"
          value={trailerTypeId}
          onChange={setTrailerTypeId}
          options={trailerTypeOptions}
          loading={typesQ.isLoading}
          error={typesQ.isError && !typesQ.data}
          onRetry={() => void typesQ.refetch()}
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
            tA11y('showDetails', { name: r.plateNumber }),
            'trailer',
            r.pendingFields,
            tPending('rowHint'),
          )
        }
        isLoading={isLoading}
        {...queryErrorProps(listQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={Container}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
            action={
              <Button size="sm" onClick={relay.openCreate}>
                <Plus size={14} />
                {t('newTrailer')}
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

      <TrailerDetailModal
        open={relay.detail.open}
        onOpenChange={relay.detail.onOpenChange}
        trailer={relay.detail.record}
        onEdit={relay.detail.onEdit}
        onFillPending={relay.detail.onFillPending}
      />

      <TrailerFormDialog
        open={relay.form.open}
        trailer={relay.form.record}
        focusPendingField={relay.form.focusPendingField}
        onClose={relay.form.onClose}
      />

      {/* `fleet.hard_delete` (admin) — physical hard-delete with a mandatory powód. */}
      {canHardDelete && (
        <ConfirmDeleteWithReasonDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          entityLabel={tConfirm('entityLabel.trailer')}
          entityName={deleteTarget?.plateNumber ?? ''}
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
            entityLabel: tConfirm('entityLabel.trailer'),
          })}
          body={tConfirm('softBody', {
            entityName: deleteTarget?.plateNumber ?? '',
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
