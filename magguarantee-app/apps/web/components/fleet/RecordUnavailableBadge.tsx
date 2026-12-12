'use client';

// docs/14 §19.13.3 (docs/37 §5.2 decisions 7, 12 — 2026-11-20) — «Czeka na
// uzupełnienie danych w myfloat», the CARRIER's badge for his tractor,
// trailer or driver that holds a «Do uzupełnienia» mark (`departureBlocked`):
// that record cannot be taken into a new wyjazd, the others still go. The
// twin of `<AwaitingAssignmentBadge>` (§7.9.22 C): neutral `muted`, not
// `warning` — there is nothing the carrier can fix in the system himself; its
// own icon `FileClock` tells the two waits apart when they stand side by side
// (BR1, BR2). WHICH data is missing is never named (docs/36 decision 11).
//
// Native `title` = the message for `kind` (§6.5.13: no <Tooltip>); for a
// screen reader the same message as an `sr-only` tail — unless the host prints
// it as visible text next to the badge, then `announce={false}`.
//
// Used by: `CarrierFleetPanel` (three tabs), `Vehicle|Trailer|DriverDetailModal`
// (carrier viewer, header), `GuaranteeStatusRow` (in place of «Zgłoś wyjazd»).

import { FileClock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DelegationRecordKind } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

export interface RecordUnavailableBadgeProps {
  /** Which record — picks the message's wording («Ten ciągnik / Ta naczepa / Ten kierowca»). */
  kind: DelegationRecordKind;
  /** Append the message as `sr-only` text (default). Off when it is visible next to the badge. */
  announce?: boolean;
  className?: string;
}

export default function RecordUnavailableBadge({
  kind,
  announce = true,
  className,
}: RecordUnavailableBadgeProps) {
  const t = useTranslations('fleet.recordUnavailable');
  const message = t('message', { kind });
  return (
    <Badge
      variant="muted"
      title={message}
      className={cn('gap-1 whitespace-nowrap max-sm:whitespace-normal', className)}
    >
      <FileClock size={12} aria-hidden="true" />
      {t('badge')}
      {announce ? <span className="sr-only"> — {message}</span> : null}
    </Badge>
  );
}

export { RecordUnavailableBadge };
