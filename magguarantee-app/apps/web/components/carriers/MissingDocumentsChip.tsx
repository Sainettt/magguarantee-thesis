'use client';

// The «Brak dokumentów» chip of the carriers list (docs/14 §19.3) — next to
// the onboarding chips in the «Nazwa» column. Absence = nothing missing (the
// same «no chip = all good» convention as <OnboardingMissingBadge>). The full
// list rides in `title` + `aria-label`; the data is `CarrierDto.missingDocuments`.

import { FileWarning } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { CarrierMissingDocument } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';

import { missingDocumentLabelKey } from './missingDocuments';

export function MissingDocumentsChip({
  items,
}: {
  items: readonly CarrierMissingDocument[];
}) {
  const t = useTranslations('missingDocuments');
  if (items.length === 0) return null;
  const title = t('chipTitle', {
    list: items.map((item) => t(missingDocumentLabelKey(item))).join(', '),
  });
  return (
    <Badge
      variant="warning"
      title={title}
      aria-label={title}
      className="gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide"
    >
      <FileWarning size={11} aria-hidden />
      {t('chip')}
    </Badge>
  );
}
