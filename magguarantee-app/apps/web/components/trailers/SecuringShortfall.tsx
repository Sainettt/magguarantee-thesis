'use client';

// Pasy / maty / belki below 3 (docs/37 §5.3, docs/14 §13.4.1):
//  - <SecuringShortfallBadge> — the red row / card badge «Belki 2/3» (several
//    items in one badge, «Pasy 2/3 · Belki 1/3»), with the full sentence as
//    its accessible name. Renders nothing when every ticked item has ≥ 3.
//  - <SecuringCountValue> — the detail-card value «Tak (2 szt.)» followed by
//    the red «brakuje 1 do 3»; «Nie» / «—» as before.
// Display only: the shortfall never blocks a save, a departure or a claim.
// Colour is never the only signal — the triangle icon and the text carry it.

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { TrailerSecuringValues } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import { emptyValue } from '@/components/ui/entity-detail-values';
import { cn } from '@/lib/utils';

import { securingBadgeModel, securingValueShortfall } from './securingShortfallView';

export function SecuringShortfallBadge({
  trailer,
  className,
}: {
  trailer: TrailerSecuringValues;
  className?: string;
}) {
  const t = useTranslations('trailers.securing');
  const model = securingBadgeModel(trailer);
  if (!model) return null;
  const parts = model.items.map((i) =>
    t('badgeItem', { label: t(`short.${i.item}`), count: i.count, target: model.target }),
  );
  const label = t('badgeAria', { items: parts.join(', '), target: model.target });
  return (
    <Badge
      variant="danger"
      className={cn('gap-1 whitespace-nowrap', className)}
      title={label}
      aria-label={label}
    >
      <AlertTriangle size={12} aria-hidden className="shrink-0" />
      {parts.join(' · ')}
    </Badge>
  );
}

export function SecuringCountValue({
  flag,
  count,
}: {
  flag: boolean | null | undefined;
  count: number | null | undefined;
}) {
  const t = useTranslations('trailers.securing');
  const tCommon = useTranslations('common');
  if (flag == null) return <>{emptyValue()}</>;
  if (flag === false) return <span>{tCommon('no')}</span>;
  const base =
    typeof count === 'number'
      ? `${tCommon('yes')} (${count} ${tCommon('pcsShort')})`
      : tCommon('yes');
  const shortfall = securingValueShortfall(flag, count);
  if (!shortfall) return <span>{base}</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>{base}</span>
      <span className="inline-flex items-center gap-1 font-semibold text-danger">
        <AlertTriangle size={14} aria-hidden className="shrink-0" />
        {t('missing', shortfall)}
      </span>
    </span>
  );
}
