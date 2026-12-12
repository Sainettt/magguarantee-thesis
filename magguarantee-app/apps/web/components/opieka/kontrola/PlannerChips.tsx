'use client';

// «Planiści:» chips of the A6 / A4 sections (docs/14 §20.3.1, §20.3.3). Each
// chip is a `<button aria-pressed>` that sets the GLOBAL `?planista=` filter —
// every tile and section narrows; pressing the active chip clears it.
// «Bez planisty» (`none`) is last and in italics, like everywhere on the page.

import { useTranslations } from 'next-intl';

import type { PlannerChip } from '@/lib/kontrola/metrics';
import { cn } from '@/lib/utils';

interface PlannerChipsProps {
  chips: readonly PlannerChip[];
  /** The current `?planista=` value (id / `none`), `null` = no filter. */
  active: string | null;
  onToggle: (value: string | null) => void;
}

export function PlannerChips({ chips, active, onToggle }: PlannerChipsProps) {
  const t = useTranslations('opieka.kontrola');
  if (chips.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-xs font-medium text-text-sub">
        {t('section.ponizej.planners')}
      </span>
      {chips.map((chip) => {
        const pressed = chip.value === active;
        const name = chip.name ?? t('value.noPlanista');
        return (
          <button
            key={chip.value}
            type="button"
            aria-pressed={pressed}
            onClick={() => onToggle(pressed ? null : chip.value)}
            className={cn(
              'inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
              pressed
                ? 'border-brand/60 bg-brand-50/40 text-text dark:bg-brand/10'
                : 'border-border text-text-sub hover:bg-input hover:text-text',
              chip.name === null && 'italic',
            )}
          >
            {t('section.ponizej.chip', { name, count: chip.count })}
          </button>
        );
      })}
    </div>
  );
}
