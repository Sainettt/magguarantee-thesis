'use client';

// <DataFillModeSummary> — the footer line of a create form in the data-fill
// mode (docs/14 §19.12.3, D7): «Po zapisie do uzupełnienia: N», where N is the
// number of preview badges on screen (the marks the api will write —
// `pendingKeysOnCreate`). Sits where the validation summary sits (`mr-auto`);
// the host renders it only while there is no validation summary and N > 0.
// The `title` lists the labels. No `aria-live`: it changes on every keystroke.

import { PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PendingEntity, PendingKey } from '@magguarantee/shared';

import { pendingFieldLabelKey } from '@/components/fleet/pendingDataLabels';

export function DataFillModeSummary<E extends PendingEntity>({
  entity,
  keys,
}: {
  entity: E;
  keys: readonly PendingKey<E>[];
}) {
  const t = useTranslations();
  if (keys.length === 0) return null;
  const list = keys.map((key) => t(pendingFieldLabelKey(entity, key))).join(', ');
  return (
    <p
      className="mr-auto flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning"
      title={t('dataFillMode.form.summaryTitle', { list })}
    >
      <PencilLine size={14} aria-hidden className="shrink-0" />
      {t('dataFillMode.form.summary', { count: keys.length })}
    </p>
  );
}
