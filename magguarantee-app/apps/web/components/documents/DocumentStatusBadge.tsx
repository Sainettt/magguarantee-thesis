'use client';

// <DocumentStatusBadge> — the «Status» cell of one file (docs/14 B.5), shared
// by the «Dokumenty» tab Sheet and the «Weryfikacja dokumentów» queue (§19.4):
//   - approved — no badge, only a screen-reader word (the column never goes
//     silent for assistive tech);
//   - pending  — warning badge «Oczekuje na weryfikację»;
//   - rejected — danger badge «Odrzucony» and, on a second line, the full
//     reason (D5 — not a tooltip: the carrier opens the table to read it,
//     often on a phone).

import { Clock, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DocumentStatus } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';

import { statusBadgeModel } from './documentCells';

export interface DocumentStatusBadgeProps {
  status: DocumentStatus;
  rejectReason?: string | null;
}

export function DocumentStatusBadge({ status, rejectReason = null }: DocumentStatusBadgeProps) {
  const t = useTranslations('opieka.documents');
  const model = statusBadgeModel(status, rejectReason);

  if (model.kind === 'approved') {
    return <span className="sr-only">{t(model.srKey)}</span>;
  }

  if (model.kind === 'pending') {
    return (
      <Badge variant={model.variant} className="gap-1 whitespace-nowrap">
        <Clock size={12} aria-hidden />
        {t(model.labelKey)}
      </Badge>
    );
  }

  return (
    <span className="block">
      <Badge variant={model.variant} className="gap-1 whitespace-nowrap">
        <XCircle size={12} aria-hidden />
        {t(model.labelKey)}
      </Badge>
      {model.reason && (
        <span className="mt-1 block whitespace-normal break-words text-xs text-text-sub">
          <span className="font-semibold">{t('status.reasonLabel')}</span> {model.reason}
        </span>
      )}
    </span>
  );
}
