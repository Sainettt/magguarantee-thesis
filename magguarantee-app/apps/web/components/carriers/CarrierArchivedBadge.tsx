'use client';

// docs/14 §19.17.6 (D9) — «Archiwum»: the carrier of a wniosek / wyjazd (or the
// card's own carrier) is in the archive (docs/39 §3 decision 7: the history
// stays in every list, marked). `muted` — neutral: an archive is neither an
// error nor a warning. Placed right after the carrier's name in an
// `inline-flex flex-wrap items-center gap-1.5` wrapper, so on a narrow cell it
// wraps under the name. The `title` says whose archive it is.

import { Archive } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

export interface CarrierArchivedBadgeProps {
  className?: string;
}

export function CarrierArchivedBadge({ className }: CarrierArchivedBadgeProps) {
  const t = useTranslations('carriers.archive');
  return (
    <Badge
      variant="muted"
      className={cn('gap-1 whitespace-nowrap', className)}
      title={t('badgeTitle')}
    >
      <Archive size={12} aria-hidden="true" />
      {t('badge')}
    </Badge>
  );
}
