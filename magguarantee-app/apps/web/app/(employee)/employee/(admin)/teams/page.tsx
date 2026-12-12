'use client';

// Phase 11 — Admin CRUD «Zespoły». Since 2026-11-12 (T1, docs/14 §7.9.13) a
// team (one identifier, `name`, e.g. `1.23`) is company-wide with two rosters:
// dyspozytorzy (they see the vehicles assigned to the team) and planiści (one
// team per planista; membership does not widen what he sees). Admin-only
// (lives under the `(admin)` route group) — an explicit replacement for the
// external "raport DAF" Excel.
//
// `Team` uses an `active` flag (NOT a soft-delete). Hard-delete is guarded
// server-side (409 if referenced by dispatchers/planiści/vehicles) —
// deactivate via the `active=false` toggle instead. Each roster column renders
// the shared <TeamMembers showIdentity={false} collapseAfter={5}>: the row
// prints the name and the status in their own columns, so the cells carry the
// people only (one «Nieaktywny» badge per row — §7.9.14).
//
// T2 (2026-11-13, §7.9.20 G) — reactivating a team moves its planiści'
// vehicles into it. «Aktywować zespół?» asks `POST /teams/planner-impact`
// (`{ teamId, active: true }`) on every open and prints the total under the
// body; «Aktywuj» stays disabled until the number is known (skeleton while
// it loads, an inline alert when it failed — reopen to ask again).

import {
  CheckCircle2,
  Pencil,
  Plus,
  SearchX,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { TeamDto } from '@magguarantee/shared';

import { TeamMembers } from '@/components/teams/TeamMembers';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ConfirmDeleteWithReasonDialog } from '@/components/ui/ConfirmDeleteWithReasonDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  useDeactivateTeam,
  useHardDeleteTeam,
  useReactivateTeam,
  useReactivationImpact,
  useTeams,
} from '@/lib/hooks/useTeams';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  reactivationConfirmDisabled,
  reactivationImpactRequest,
  reactivationPreview,
  type ReactivationPreview,
} from '@/lib/teams/teamVehicleMoves';

import { TeamSheet } from './TeamSheet';

/** Roster cells show 5 people and «+N więcej» from 7 on (6 show in full). */
const ROSTER_COLLAPSE_AFTER = 5;

export default function TeamsPage() {
  const t = useTranslations('teams');
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const [search, setSearch] = useState('');

  const listQ = useTeams({
    q: search.length >= 2 ? search : undefined,
  });
  const { data, isLoading } = listQ;

  const [sheetOpen, setSheetOpen] = useState(false);
  const [target, setTarget] = useState<TeamDto | null>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TeamDto | null>(null);
  const hardDeleteM = useHardDeleteTeam({ meta: SUPPRESS_GLOBAL_ERROR });

  const [toggleOpen, setToggleOpen] = useState(false);
  const [toggleTarget, setToggleTarget] = useState<TeamDto | null>(null);
  // Bumped on every open of the toggle dialog — a fresh reactivation preview.
  const [toggleAskId, setToggleAskId] = useState(0);
  const deactivateM = useDeactivateTeam({ meta: SUPPRESS_GLOBAL_ERROR });
  const reactivateM = useReactivateTeam({ meta: SUPPRESS_GLOBAL_ERROR });

  const hasActiveFilters = search.length >= 2;
  const clearFilters = () => setSearch('');

  const openCreate = () => {
    setTarget(null);
    setSheetOpen(true);
  };
  const openEdit = (row: TeamDto) => {
    setTarget(row);
    setSheetOpen(true);
  };
  const openHardDelete = useCallback((row: TeamDto) => {
    setDeleteTarget(row);
    setDeleteOpen(true);
  }, []);
  const openToggle = useCallback((row: TeamDto) => {
    setToggleTarget(row);
    setToggleAskId((n) => n + 1);
    setToggleOpen(true);
  }, []);

  const columns = useMemo<DataTableColumn<TeamDto>[]>(
    () => [
      {
        id: 'name',
        header: t('fields.name'),
        cell: (row) => (
          <span className="font-semibold text-text">{row.name}</span>
        ),
      },
      {
        id: 'dispatchers',
        header: t('fields.dispatchers'),
        cell: (row) => (
          <TeamMembers
            team={row}
            roster="dispatchers"
            variant="list"
            size="md"
            showIdentity={false}
            collapseAfter={ROSTER_COLLAPSE_AFTER}
          />
        ),
      },
      {
        id: 'planners',
        header: t('fields.planners'),
        cell: (row) => (
          <TeamMembers
            team={row}
            roster="planners"
            variant="list"
            size="md"
            showIdentity={false}
            collapseAfter={ROSTER_COLLAPSE_AFTER}
          />
        ),
      },
      {
        id: 'vehicleCount',
        header: t('fields.vehicleCount'),
        align: 'right',
        cell: (row) => (
          <span className="tabular-nums">{row.vehicleCount}</span>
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
            row.active
              ? {
                  key: 'deactivate',
                  label: t('actions.deactivate'),
                  icon: XCircle,
                  destructive: true,
                  onSelect: () => openToggle(row),
                }
              : {
                  key: 'reactivate',
                  label: t('actions.reactivate'),
                  icon: CheckCircle2,
                  onSelect: () => openToggle(row),
                },
            {
              key: 'delete',
              label: tConfirm('confirm'),
              icon: Trash2,
              destructive: true,
              onSelect: () => openHardDelete(row),
            },
          ];
          return (
            <div className="flex items-center justify-end">
              <RowActionsMenu
                label={`${tCommon('actions')} — ${row.name}`}
                actions={actions}
              />
            </div>
          );
        },
      },
    ],
    [t, tCommon, tConfirm, openHardDelete, openToggle],
  );

  const isToggleActive = toggleTarget?.active === true;

  // §7.9.20 G — only a reactivation moves vehicles; deactivation asks nothing.
  const reactivating = toggleOpen && toggleTarget !== null && !toggleTarget.active;
  const reactivationQ = useReactivationImpact(
    toggleTarget && !toggleTarget.active ? reactivationImpactRequest(toggleTarget.id) : null,
    { enabled: reactivating, askId: toggleAskId },
  );
  const preview: ReactivationPreview | null = reactivating
    ? reactivationPreview(reactivationQ)
    : null;

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-text">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-text-sub">{t('subtitle')}</p>
        </div>
        <Button size="sm" onClick={openCreate}>
          <Plus size={14} />
          {t('newTeam')}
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
      </div>

      <DataTable
        rows={data ?? []}
        columns={columns}
        rowKey={(r) => r.id}
        onRowClick={openEdit}
        isLoading={isLoading}
        {...queryErrorProps(listQ)}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={Users}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
            action={
              <Button size="sm" onClick={openCreate}>
                <Plus size={14} />
                {t('newTeam')}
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

      <TeamSheet
        open={sheetOpen}
        team={target}
        onClose={() => setSheetOpen(false)}
      />

      <ConfirmDialog
        open={toggleOpen}
        onOpenChange={setToggleOpen}
        title={
          isToggleActive
            ? t('confirmToggle.deactivateTitle')
            : t('confirmToggle.reactivateTitle')
        }
        body={
          isToggleActive
            ? t('confirmToggle.deactivateBody', { name: toggleTarget?.name ?? '' })
            : t('confirmToggle.reactivateBody', { name: toggleTarget?.name ?? '' })
        }
        details={
          preview?.kind === 'loading' ? (
            <Skeleton className="h-4 w-56" />
          ) : preview?.kind === 'error' ? (
            <p role="alert" className="text-sm text-danger">
              {t('moveVehicles.previewError')}
            </p>
          ) : preview?.kind === 'count' ? (
            <p className="text-sm text-text">
              {t('confirmToggle.reactivateVehicles', {
                count: preview.count,
                name: toggleTarget?.name ?? '',
              })}
            </p>
          ) : null
        }
        confirmLabel={
          isToggleActive
            ? t('actions.deactivate')
            : t('actions.reactivate')
        }
        confirmDisabled={preview !== null && reactivationConfirmDisabled(preview)}
        cancelLabel={tCommon('cancel')}
        onConfirm={async () => {
          if (!toggleTarget) return;
          try {
            if (isToggleActive) {
              await deactivateM.mutateAsync(toggleTarget.id);
            } else {
              await reactivateM.mutateAsync(toggleTarget.id);
            }
            toast.success(tCommon('saved'));
          } catch (err) {
            toast.error(tCommon('errorGeneric'));
            throw err;
          }
        }}
      />

      <ConfirmDeleteWithReasonDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        entityLabel={tConfirm('entityLabel.team')}
        entityName={deleteTarget?.name ?? ''}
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
            // The API 409s when the team still has dispatchers, planiści or
            // vehicles — the admin has to move them (or deactivate) first.
            toast.error(tConfirm('errorToast'));
            throw err;
          }
        }}
      />
    </section>
  );
}
