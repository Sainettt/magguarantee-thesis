'use client';

// docs/14 §7.9.22 C (stage A, 2026-11-13) — «Czeka na przypisanie», the
// CARRIER's badge for a tractor that has no planista or no team at myfloat
// (`awaitingAssignment`). Neutral `muted`, not `warning`: there is nothing the
// carrier can fix himself. One text for every place — no «planista» /
// «zespół» (user decision 3).
//
// Native `title` = the neutral message (§6.5.13: no <Tooltip>); for a screen
// reader the same message as an `sr-only` tail — unless the host prints it as
// visible text right under the badge (the vehicle card), then `announce={false}`.
//
// Used by: `CarrierFleetPanel` («Ciągnik» column), `VehicleDetailModal`
// (carrier viewer), `GuaranteeStatusRow` (in place of «Zgłoś wyjazd»).

import { Clock } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

export interface AwaitingAssignmentBadgeProps {
  /** Append the message as `sr-only` text (default). Off when it is visible next to the badge. */
  announce?: boolean;
  className?: string;
}

export default function AwaitingAssignmentBadge({
  announce = true,
  className,
}: AwaitingAssignmentBadgeProps) {
  const t = useTranslations('vehicles');
  const message = t('awaitingAssignmentMessage');
  return (
    <Badge variant="muted" title={message} className={cn('gap-1 whitespace-nowrap', className)}>
      <Clock size={12} aria-hidden="true" />
      {t('awaitingAssignment')}
      {announce ? <span className="sr-only"> — {message}</span> : null}
    </Badge>
  );
}

export { AwaitingAssignmentBadge };
