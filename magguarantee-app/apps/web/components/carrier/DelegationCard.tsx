'use client';

// «Wyjazdy» on a phone (docs/14 §27.6, docs/42 stage 4 — decision 13): one card
// per trip, from the same rows as the table (<ResponsiveList>):
//
//   ┌──────────────────────────────────────┐
//   │ WGM1234 · 117             [W trasie] │  title (opens the trip) + status badge
//   │ Jan Kowalski                         │  driver
//   │ Wyjazd 02.12.2026, 08:00 →           │
//   │ Planowany powrót 06.12.2026          │  departure → planned return
//   │ [Powrót opóźniony] [Bez GPS]         │  the carrier's chips, wrapping
//   │ ──────────────────────────────────── │  only with an action row
//   │ Wniosek GWA/012/12/26      [Anuluj]  │  «Wniosek» cell + «Anuluj»
//   └──────────────────────────────────────┘
//
// The title is the card's one opening control (<ListCardOpenButton>, stretched
// over the card, `aria-label` = the table row's); the «Wniosek» cell and
// «Anuluj» sit above it (`relative z-10`, 44 px tall). The pieces are the
// table's own: <VehicleLabel>, <DelegationStatusBadge> and the chips of
// <DelegationFlags audience="carrier"> (the status cell, split over two
// lines), <DelegationClaimCell layout="card">.

import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DelegationDto } from '@magguarantee/shared';

import { DelegationStatusBadge } from '@/components/delegations/DelegationStatusCell';
import { useDelegationFlagChips } from '@/components/delegations/DelegationFlags';
import { Button } from '@/components/ui/Button';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { delegationClaimCellState } from '@/lib/carrier/delegationClaimCell';
import { formatDateTime, formatWallClockDate } from '@/lib/format/numbers';

import { DelegationClaimCell } from './DelegationClaimCell';
import { ListCard, ListCardActions, ListCardOpenButton } from './ListCard';

export interface DelegationCardProps {
  delegation: DelegationDto;
  /** The table row's accessible name — «Szczegóły wyjazdu: {ciągnik}, {data}». */
  ariaLabel: string;
  /** Opens the trip card (the row click of the table). */
  onOpen: () => void;
  /** «Anuluj» — offered for a `zgloszony` trip only. */
  onCancel: () => void;
  /** The carrier's own data waits for myfloat (the «Wniosek» cell). */
  carrierBlocked: boolean;
  /** `{hours}` of «< 48 h». */
  minNoticeHours: number;
}

export function DelegationCard({
  delegation,
  ariaLabel,
  onOpen,
  onCancel,
  carrierBlocked,
  minNoticeHours,
}: DelegationCardProps) {
  const t = useTranslations('carrier.delegations');
  const tColumns = useTranslations('carrier.delegations.columns');
  const chips = useDelegationFlagChips({ delegation, audience: 'carrier', minNoticeHours });

  const driver = delegation.driver
    ? `${delegation.driver.firstName} ${delegation.driver.lastName}`
    : (delegation.driverNameSnapshot ?? '—');
  const hasClaimCell = delegationClaimCellState(delegation, carrierBlocked).kind !== 'none';
  const canCancel = delegation.status === 'zgloszony';

  return (
    <ListCard>
      <div className="flex items-start justify-between gap-3">
        <ListCardOpenButton onClick={onOpen} ariaLabel={ariaLabel}>
          {delegation.vehicle ? (
            <VehicleLabel
              layout="inline"
              plateNumber={delegation.vehicle.plateNumber}
              sideNumber={delegation.vehicle.sideNumber}
            />
          ) : (
            <span className="text-text-sub">—</span>
          )}
        </ListCardOpenButton>
        <DelegationStatusBadge delegation={delegation} />
      </div>

      <p className="mt-1 text-sm text-text-sub">{driver}</p>
      <p className="mt-1 text-sm tabular-nums text-text">
        {tColumns('departure')} {formatDateTime(delegation.departureAt)} →{' '}
        {tColumns('plannedReturn')} {formatWallClockDate(delegation.plannedReturnAt)}
      </p>

      {chips.length > 0 ? <div className="mt-2 flex flex-wrap gap-1">{chips}</div> : null}

      {hasClaimCell || canCancel ? (
        <ListCardActions divided className="justify-between">
          {hasClaimCell ? (
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-xs text-text-sub">{tColumns('claim')}</span>
              <DelegationClaimCell
                delegation={delegation}
                carrierBlocked={carrierBlocked}
                minNoticeHours={minNoticeHours}
                layout="card"
              />
            </div>
          ) : null}
          {canCancel ? (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto min-h-11"
              onClick={onCancel}
              aria-label={t('cancelAriaLabel')}
            >
              <X size={14} aria-hidden />
              {t('cancel')}
            </Button>
          ) : null}
        </ListCardActions>
      ) : null}
    </ListCard>
  );
}
