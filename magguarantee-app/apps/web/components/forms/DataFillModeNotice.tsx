'use client';

// <DataFillModeNotice> — the first thing in the body of a create form while
// «Tryb uzupełniania danych» is on (docs/14 §19.12.3, §19.12.5). The compact
// recipe of the staff banner (§19.12.2): warning surface, `px-3 py-2`, no
// title. It cannot be hidden (D4) — the create form is where it matters.
//
//   - `notice`    — `role="note"`, `PencilLine`: only `*` is required, empty
//                   fields and missing files will be «Do uzupełnienia»; since
//                   docs/14 §19.13.5 (BR12, 2026-11-20) the consequence is the
//                   form's own (`entity`): a marked carrier reports nothing,
//                   a marked vehicle / trailer / driver only cannot be picked
//                   for a new wyjazd — the carrier's other records go;
//   - `turnedOff` — `role="alert"`, `AlertTriangle`: the mode went off while
//                   the form was open (live topic, midnight, or a refused
//                   save that re-read it) — the form is strict again; what was
//                   typed and attached stays.

import { AlertTriangle, PencilLine } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PendingEntity } from '@magguarantee/shared';

export type DataFillModeNoticeVariant = 'notice' | 'turnedOff';

const SURFACE =
  'mb-4 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 dark:bg-warning/10';
const ICON = 'mt-0.5 shrink-0 text-warning-dark dark:text-warning';

export function DataFillModeNotice({
  variant,
  entity,
}: {
  variant: DataFillModeNoticeVariant;
  /** Which create form — picks the consequence sentence of `notice` (BR12). */
  entity: PendingEntity;
}) {
  const t = useTranslations('dataFillMode.form');
  if (variant === 'turnedOff') {
    return (
      <div role="alert" className={SURFACE}>
        <AlertTriangle size={14} aria-hidden className={ICON} />
        <p className="text-sm text-text">{t('turnedOff')}</p>
      </div>
    );
  }
  return (
    <div role="note" className={SURFACE}>
      <PencilLine size={14} aria-hidden className={ICON} />
      <p className="text-sm text-text">{t('notice', { entity })}</p>
    </div>
  );
}
