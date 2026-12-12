'use client';

// <MissingDocumentsNotice> — the warning note «Brakujące dokumenty» (docs/14
// §19.3): the carrier's missing mandatory company documents, straight from
// `CarrierDto.missingDocuments` (D9 — nothing is computed here). Rendered first
// in the «Dokumenty wymagane» section of the carrier form (edit, plain list)
// and first in the body of <CarrierDetailModal>.
//
// In the carrier card (docs/14 §19.9.4) each item the viewer may act on gets
// its own action on the right — «Dodaj» (an upload of exactly that document)
// or, for `registry_unset`, «Wybierz rejestr». `canSelect` gates it per item
// (§19.9.5); an item without the right stays plain text. The <li> itself is
// never clickable. With at least one action the list drops its disc markers
// (they break in a flex row) and the rows spread out. Nothing missing →
// nothing rendered.

import { AlertTriangle, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { CarrierMissingDocument } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

import { missingDocumentActionLabelKey, missingDocumentLabelKey } from './missingDocuments';

export interface MissingDocumentsNoticeProps {
  items: readonly CarrierMissingDocument[];
  /** Opens the upload / register choice of one item (the carrier card). */
  onSelect?: (item: CarrierMissingDocument) => void;
  /** Per-item gate of the action (the viewer's right, §19.9.5). Default: all. */
  canSelect?: (item: CarrierMissingDocument) => boolean;
  className?: string;
}

export function MissingDocumentsNotice({
  items,
  onSelect,
  canSelect,
  className,
}: MissingDocumentsNoticeProps) {
  const t = useTranslations('missingDocuments');
  if (items.length === 0) return null;

  const actionable = (item: CarrierMissingDocument) =>
    onSelect !== undefined && (canSelect ? canSelect(item) : true);
  const withActions = items.some(actionable);

  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-3 rounded-lg border border-warning/30 bg-warning-bg p-3 dark:bg-warning/10',
        className,
      )}
    >
      <AlertTriangle
        size={16}
        aria-hidden
        className="mt-0.5 shrink-0 text-warning-dark dark:text-warning"
      />
      <div className={cn('min-w-0', withActions && 'flex-1')}>
        <p className="text-sm font-bold text-warning-dark dark:text-warning">{t('title')}</p>
        <ul
          className={cn(
            'mt-1 text-sm text-text',
            withActions ? 'list-none space-y-1.5 pl-0' : 'list-disc space-y-0.5 pl-4',
          )}
        >
          {items.map((item) => {
            const label = t(missingDocumentLabelKey(item));
            if (!onSelect || !actionable(item)) {
              return <li key={item}>{label}</li>;
            }
            const actionKey = missingDocumentActionLabelKey(item);
            return (
              <li
                key={item}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
              >
                <span className="min-w-0">{label}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-sm:min-h-11"
                  // «Dodaj» repeats per row — the name carries the document
                  // (§19.9.6); «Wybierz rejestr» is unique and says it all.
                  aria-label={
                    actionKey === 'addAction'
                      ? t('addActionAria', { document: label })
                      : undefined
                  }
                  onClick={() => onSelect(item)}
                >
                  <Upload size={14} aria-hidden />
                  {t(actionKey)}
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
