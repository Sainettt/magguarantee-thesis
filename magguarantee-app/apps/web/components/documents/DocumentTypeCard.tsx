'use client';

// <DocumentTypeCard> — the clickable catalog tile of one document type
// (docs/14 §5R.2, B.4a). Composition only (bg-card + border + chevron),
// reusing the hover / focus recipe of <OpiekunCarrierCard>. Right of the
// title sits AT MOST one chip, chosen by `documentTypeChip`
// (`./carrierDocumentsModel.ts`): countdown › «Oczekuje: N» › «Brak» › the
// muted file count › nothing.
//
// `detail` (docs/14 §19.18.4) — one optional line between the title and the
// count, truncated, the full text in `title`: the «Rejestr zagraniczny» card's
// «Niemcy · HRB 19445, …».

import { ChevronRight, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { AlertCountdownBadge } from '@/components/alerts/AlertCountdownBadge';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

import type { DocumentTypeChip } from './carrierDocumentsModel';

interface Props {
  title: string;
  /** Optional second line (the foreign register's «{country} · {line}»). */
  detail?: string;
  countLine: string;
  chip: DocumentTypeChip | null;
  onOpen: () => void;
}

export function DocumentTypeCard({ title, detail, countLine, chip, onOpen }: Props) {
  const t = useTranslations('opieka.documents');
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('sheet.openAria', { type: title })}
      className={cn(
        'group flex w-full items-center gap-3 rounded-lg border border-border bg-card p-4 text-left',
        'transition-[background-color,border-color,box-shadow] duration-150',
        'hover:shadow-card hover:border-brand/40 hover:bg-brand-50/30 dark:hover:bg-brand/5',
        'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40 focus-visible:border-brand/60',
      )}
    >
      <FileText size={20} className="flex-none text-text-sub" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-text">{title}</p>
        {detail && (
          <p className="mt-0.5 truncate text-xs text-text-sub" title={detail}>
            {detail}
          </p>
        )}
        <p className="mt-0.5 truncate text-xs text-text-sub">{countLine}</p>
      </div>
      {chip?.kind === 'countdown' && (
        <AlertCountdownBadge
          severity={chip.severity}
          daysToExpiry={chip.daysToExpiry}
          className="flex-none"
        />
      )}
      {chip?.kind === 'pending' && (
        <Badge variant="warning" className="flex-none whitespace-nowrap tabular-nums">
          {t('chip.pending', { count: chip.count })}
        </Badge>
      )}
      {chip?.kind === 'missing' && (
        <Badge variant="warning" className="flex-none whitespace-nowrap">
          {t('chip.missing')}
        </Badge>
      )}
      {chip?.kind === 'count' && (
        <Badge variant="muted" className="flex-none tabular-nums">
          {chip.count}
        </Badge>
      )}
      <ChevronRight size={16} className="ml-auto flex-none text-text-sub" aria-hidden />
    </button>
  );
}
