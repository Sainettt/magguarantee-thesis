'use client';

// The fleet marker «✎ n» (docs/14 §19.10.1, §19.11.2 «Маркер») — how many
// ACTIVE records of a fleet type have marks (`CarrierDto.pendingFleet.<type>`,
// §19.11.1). Sits after the text of a fleet tab (`OpiekunCarrierDetailView`,
// later the fleet dialog) or of a «Flota» strip button. `PencilLine` keeps it
// from reading as an error count; `0` renders nothing. Name:
// `pendingData.tabCount` «{count} do uzupełnienia».

import { PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

import { pendingCountLabel } from './pendingDataBadgeModel';

interface Props {
  count: number;
  className?: string;
}

export function PendingCount({ count, className }: Props) {
  const t = useTranslations();
  const label = pendingCountLabel(t, count);
  if (label === null) return null;
  return (
    <Badge
      variant="warning"
      aria-label={label}
      className={cn('ml-1.5 gap-0.5 rounded-full px-1.5 py-0 text-[11px] tabular-nums', className)}
    >
      <PencilLine size={10} aria-hidden />
      {count}
    </Badge>
  );
}
