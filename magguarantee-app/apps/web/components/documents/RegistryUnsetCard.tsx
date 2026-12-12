'use client';

// The «Rejestr firmy» slot of a carrier without `registryKind` (carriers
// created before 2026-10-29, or in the data-fill mode without a kind) — docs/14
// B.3, §19.18.4. A dashed, NON-clickable <div> («the slot exists but is not
// set up»): a registry file has no kind to attach to, so there is no Sheet and
// no upload. The kind (CEIDG / KRS / Zagraniczny) is set by staff in the
// carrier form (§19.2); the hint line says who does it.

import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/Badge';

export function RegistryUnsetCard({ isStaff }: { isStaff: boolean }) {
  const t = useTranslations('opieka.documents');
  return (
    <div className="flex cursor-default items-start gap-3 rounded-lg border border-dashed border-border bg-card p-4">
      <FileText size={20} className="mt-0.5 flex-none text-text-sub" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-text">{t('registry.unsetTitle')}</p>
        <p className="mt-0.5 text-xs text-text-sub">{t('registry.unsetLine')}</p>
        <p className="mt-0.5 text-xs text-text-sub">
          {isStaff ? t('registry.unsetHintStaff') : t('registry.unsetHintCarrier')}
        </p>
      </div>
      <Badge variant="warning" className="flex-none whitespace-nowrap">
        {t('chip.missing')}
      </Badge>
    </div>
  );
}
