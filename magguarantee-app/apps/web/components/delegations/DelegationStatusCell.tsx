'use client';

// docs/14 §22.1 (docs/33 stage 5a) — the «Status» cell of every wyjazd list:
// the status badge (with the U1 «Anulowany automatycznie» variant) followed by
// the outline chips of <DelegationFlags>. `flex flex-wrap items-center gap-1`;
// the badge and the FIRST chip are held on one line, so a row only grows to
// two lines when it has two chips or more, and the badge never breaks.
//
// `audience` defaults to `'carrier'` (U6) — internal lists pass `'internal'`.

import { useTranslations } from 'next-intl';
import type { DelegationDto } from '@magguarantee/shared';

import { StatusBadge } from '@/components/carrier/StatusBadge';
import {
  useDelegationFlagChips,
  type DelegationFlagsProps,
} from '@/components/delegations/DelegationFlags';
import { isAutoCancelled } from '@/lib/delegations/delegationFlags';
import { formatDateFull } from '@/lib/format/numbers';

/**
 * The wyjazd status badge — <StatusBadge> plus the auto-cancel tooltip
 * «Pozostał „Zgłoszony” dłużej niż 1 dzień roboczy po {date} — anulowany
 * {cancelledAt}» (§22.1). Used by the cell below and the card header.
 */
export function DelegationStatusBadge({
  delegation,
}: {
  delegation: DelegationDto;
}) {
  const tFlags = useTranslations('carrier.delegations.flags');
  const title = isAutoCancelled(delegation)
    ? tFlags('autoCancelledTitle', {
        date: formatDateFull(delegation.departureAt),
        cancelledAt: formatDateFull(delegation.cancelledAt),
      })
    : undefined;
  return (
    <StatusBadge
      status={delegation.status}
      cancelReason={delegation.cancelReason}
      title={title}
      className="whitespace-nowrap"
    />
  );
}

export function DelegationStatusCell(props: DelegationFlagsProps) {
  const [first, ...rest] = useDelegationFlagChips(props);
  // Two no-wrap groups: [badge + first chip] and [the other chips]. In the
  // tables' `tight` status column (min-content width) that is one line with
  // ≤ 1 chip and exactly two lines with more; a wider cell keeps one line.
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <DelegationStatusBadge delegation={props.delegation} />
        {first}
      </span>
      {rest.length > 0 ? (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          {rest}
        </span>
      ) : null}
    </div>
  );
}
