'use client';

// §7.10 operational delegations board — the eksport / weryfikator variant of
// the read-only <DelegationsTable>. Same column set + row-click →
// <DelegationDetailModal>, PLUS a trailing `actions` cell driven by a caller
// render-prop. The state machine is "at most one primary action per row"
// (§7.10.2 board placement) — the caller decides which (advance / rollback /
// in-transit / returned) based on `row.status` and its own role.
//
// Action controls live in their own cell and stop click-propagation so hitting
// a button never also triggers the row's detail-modal open.
//
// The detail modal is uncontrolled by default (row click → open). A caller
// that also opens it from elsewhere — the boards' `?open={id}`, the Web Push
// click target (docs/35 stage 6) — passes `detail` + `onDetailChange` and owns
// the state; row clicks then go through `onDetailChange` too.

import { MapPin, SearchX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState, type ReactNode } from 'react';
import type { DelegationDto } from '@magguarantee/shared';

import { CarrierArchivedBadge } from '@/components/carriers/CarrierArchivedBadge';
import { DelegationDetailModal } from '@/components/delegations/DelegationDetailModal';
import { DelegationStatusCell } from '@/components/delegations/DelegationStatusCell';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import type { DelegationFlagsAudience } from '@/lib/delegations/delegationFlags';
import { formatDateShort } from '@/lib/format/numbers';
import type { QueryErrorProps } from '@/lib/query/queryErrorProps';

interface Props extends Partial<QueryErrorProps> {
  rows: DelegationDto[];
  isLoading: boolean;
  /**
   * i18n namespace exposing `columns.{vehicle,carrier,route,period,status,
   * actions}` + `emptyTitle` + `emptyMessage` + `emptyFiltered.{title,message}`.
   */
  namespace: string;
  rowAriaLabel?: (row: DelegationDto) => string;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  /**
   * docs/14 §22.1 U6 — who reads the list. Default — the carrier rules (no «Po
   * terminie przerwy», no GPS number in the card); every internal screen passes
   * `'internal'` explicitly. Passed through as given: an omitted audience never
   * shows the carrier-only «Powrót opóźniony» (docs/42 stage 3, §27.6).
   */
  audience?: DelegationFlagsAudience;
  /**
   * Per-row action renderer. Return the single primary action for the row
   * (or `null` for terminal `zjechal`/`anulowany`). Rendered in a click-isolated
   * cell so it never triggers the row's detail open.
   */
  renderActions: (row: DelegationDto) => ReactNode;
  /**
   * Controlled detail modal: the trip shown (`null` — closed). Used only
   * together with `onDetailChange`; omit both for the built-in row-click state.
   */
  detail?: DelegationDto | null;
  /** Row click → the row; the modal closing → `null`. Its presence makes the modal controlled. */
  onDetailChange?: (delegation: DelegationDto | null) => void;
}

export function OperationalDelegationsTable({
  rows,
  isLoading,
  namespace,
  rowAriaLabel,
  hasActiveFilters,
  onClearFilters,
  audience,
  renderActions,
  detail,
  onDetailChange,
  ...errorProps
}: Props) {
  const t = useTranslations(namespace);
  const tCommon = useTranslations('common');

  const [ownTarget, setOwnTarget] = useState<DelegationDto | null>(null);
  const target = onDetailChange ? (detail ?? null) : ownTarget;
  const setTarget = onDetailChange ?? setOwnTarget;

  const columns = useMemo<DataTableColumn<DelegationDto>[]>(
    () => [
      {
        id: 'vehicle',
        header: t('columns.vehicle'),
        // The plate, the side number under it (<VehicleLabel>).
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
        id: 'carrier',
        header: t('columns.carrier'),
        // docs/14 §19.17.6 — «Archiwum» right after the name (docs/39).
        cell: (row) => (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">
              {row.carrier?.name ?? row.carrier?.login ?? '—'}
            </span>
            {row.carrierArchived ? <CarrierArchivedBadge /> : null}
          </span>
        ),
      },
      {
        id: 'route',
        header: t('columns.route'),
        width: 'flex',
        truncate: 'ellipsis',
        cell: (row) => (
          <span title={`${row.departureCountry} → ${row.returnCountry}`}>
            {row.departureCountry} → {row.returnCountry}
          </span>
        ),
      },
      {
        id: 'period',
        header: t('columns.period'),
        width: 'tight',
        cell: (row) => (
          <span className="tabular-nums">
            {formatDateShort(row.departureAt)} –{' '}
            {formatDateShort(row.plannedReturnAt)}
          </span>
        ),
      },
      {
        id: 'status',
        header: t('columns.status'),
        width: 'tight',
        cell: (row) => (
          <DelegationStatusCell delegation={row} audience={audience} />
        ),
      },
      {
        id: 'actions',
        header: t('columns.actions'),
        width: 'tight',
        align: 'right',
        cell: (row) => {
          const node = renderActions(row);
          if (!node) {
            return <span className="text-text-sub" aria-hidden>—</span>;
          }
          // Isolate the action cell from the row's click/keyboard activation —
          // pressing a button must not also open the detail modal.
          return (
            <div
              className="flex items-center justify-end gap-2"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {node}
            </div>
          );
        },
      },
    ],
    [t, renderActions, audience],
  );

  return (
    <>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        onRowClick={setTarget}
        rowAriaLabel={rowAriaLabel}
        isLoading={isLoading}
        {...errorProps}
        hasActiveFilters={hasActiveFilters}
        empty={
          <EmptyState
            icon={MapPin}
            title={t('emptyTitle')}
            message={t('emptyMessage')}
          />
        }
        emptyFiltered={
          <EmptyState
            icon={SearchX}
            title={t('emptyFiltered.title')}
            message={t('emptyFiltered.message')}
            action={
              onClearFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onClearFilters}
                >
                  {tCommon('clearFilters')}
                </Button>
              ) : undefined
            }
          />
        }
      />

      <DelegationDetailModal
        open={target !== null}
        onOpenChange={(o) => {
          if (!o) setTarget(null);
        }}
        delegation={target}
        audience={audience}
      />
    </>
  );
}
