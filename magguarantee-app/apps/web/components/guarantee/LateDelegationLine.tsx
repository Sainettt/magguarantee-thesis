'use client';

// docs/14 §22.7 (docs/33 §4.3, stage 5b) — «Zgłoszony wyjazd DD.MM — po
// terminie»: the second meta line of a watchdog row whose tractor has a
// reported wyjazd planned past the break deadline (it does not stop the
// counter). One line, warning tone, `<CalendarClock>`. Renders nothing when the
// row has no `lateDelegation`.
//
// Used on the carrier Porozumienie rows, the opiekun / admin board and the
// opiekun drill-down «Porozumienia» tab — NOT Kontrola A5 (docs/33 decision 29).

import { CalendarClock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GuaranteeComplianceItem } from '@magguarantee/shared';

import { lateDelegationLineDate } from '@/lib/guarantee';
import { cn } from '@/lib/utils';

export interface LateDelegationLineProps {
  item: Pick<GuaranteeComplianceItem, 'lateDelegation'>;
  /** `span` inside phrasing content (e.g. a row `<Link>`); `p` otherwise. */
  as?: 'p' | 'span';
  className?: string;
}

export function LateDelegationLine({
  item,
  as: Tag = 'p',
  className,
}: LateDelegationLineProps) {
  const t = useTranslations('guarantee.lateDelegation');
  const date = lateDelegationLineDate(item);
  if (!date) return null;
  return (
    <Tag
      className={cn(
        'mt-0.5 flex items-center gap-1 text-xs text-warning-dark dark:text-warning',
        className,
      )}
    >
      <CalendarClock size={12} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{t('line', { date })}</span>
    </Tag>
  );
}
