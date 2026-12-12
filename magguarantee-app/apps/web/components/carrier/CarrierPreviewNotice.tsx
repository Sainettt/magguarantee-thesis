'use client';

// «Podgląd panelu przewoźnika» (docs/14 §27.5.6, §27.12, docs/42 stages 5
// and 7) — what a page of the carrier's OWN company shows to anyone in the
// carrier shell without one: admin previewing the portal
// (`requireRoleAccess(['admin','przewoznik'])`). «Start» (`/carrier`) and the
// direct address of «Moja firma» (`/carrier/company`, no tab for him) render it
// under their own `h1` and mount nothing else — no `GET /carriers/me`, no 403,
// no toast. The other tabs behave as before.

import { Eye } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';

export function CarrierPreviewNotice({ className }: { className?: string }) {
  const t = useTranslations('carrier.start.preview');
  return (
    <div className={cn('mt-6 rounded-lg border border-border bg-card', className)}>
      <EmptyState icon={Eye} title={t('title')} message={t('message')} />
    </div>
  );
}
