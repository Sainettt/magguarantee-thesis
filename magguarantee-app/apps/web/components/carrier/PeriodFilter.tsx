'use client';

// `<PeriodFilter>` — «Okres» of the carrier lists (docs/14 §27.15.2, docs/42
// stage 3): a `<SearchSelect>` of six rows (no search row, SS1) — «Cały
// okres» (pinned, `""`), «Ten miesiąc», «Poprzedni miesiąc», «Ostatnie 3
// miesiące», «Ten rok», «Własny zakres…». A preset writes `from` / `to`
// (`YYYY-MM-DD`, Europe/Warsaw months — `lib/carrier/periodPresets.ts`); the
// shown row is read back from `from` / `to` (a preset's exact days → its
// name, anything else → «Własny zakres»). «Własny zakres…» shows two native
// `<input type="date">` «Od» / «Do» next to it (🟡 Y3 — native, out of scope).
//
// Controlled: the caller keeps `from` / `to` in the address and translates
// them for its api (the trip list into Warsaw instants, the claim list as
// they are). The only local state is «the custom inputs are open» — picking
// «Własny zakres…» changes nothing in the address until a date is typed. The
// caller remounts the filter (`key`) on «Wyczyść filtry» to close them.

import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { businessTodayIso } from '@magguarantee/shared';

import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import {
  PERIOD_PRESETS,
  periodPresetRange,
  periodSelectionOf,
  type PeriodPreset,
  type PeriodRange,
  type PeriodSelection,
} from '@/lib/carrier/periodPresets';
import { cn } from '@/lib/utils';

const PRESET_LABEL_KEY: Record<PeriodPreset, string> = {
  thisMonth: 'periodThisMonth',
  lastMonth: 'periodLastMonth',
  last3: 'periodLast3',
  thisYear: 'periodThisYear',
};

export interface PeriodFilterProps {
  /** Id of the select's trigger. */
  id: string;
  /** The accessible name — «Okres wyjazdu» / «Okres wniosku»; default «Okres». */
  label?: string;
  from: string;
  to: string;
  onChange: (next: PeriodRange) => void;
  className?: string;
}

export function PeriodFilter({ id, label, from, to, onChange, className }: PeriodFilterProps) {
  const t = useTranslations('carrier.filters');
  const fieldId = useId();
  const name = label ?? t('period');
  const today = businessTodayIso();
  const [customOpen, setCustomOpen] = useState(false);

  const derived = periodSelectionOf({ from, to }, today);
  const selection: PeriodSelection = customOpen ? 'custom' : derived;

  const options = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('periodAll'), pinned: true },
      ...PERIOD_PRESETS.map((preset) => ({ value: preset, label: t(PRESET_LABEL_KEY[preset]) })),
      { value: 'custom', label: t('periodCustom') },
    ],
    [t],
  );

  const pick = (value: string) => {
    if (value === 'custom') {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    if (value === '') {
      onChange({ from: '', to: '' });
      return;
    }
    if ((PERIOD_PRESETS as readonly string[]).includes(value)) {
      onChange(periodPresetRange(value as PeriodPreset, today));
    }
  };

  return (
    <div className={cn('flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center', className)}>
      <SearchSelect
        id={id}
        ariaLabel={name}
        className="sm:w-52"
        value={selection}
        onChange={pick}
        options={options}
      />
      {selection === 'custom' ? (
        <div
          className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
          role="group"
          aria-label={name}
        >
          <label
            htmlFor={`${fieldId}-from`}
            className="flex min-w-0 items-center gap-2 text-sm text-text-sub"
          >
            <span className="w-6 shrink-0 sm:w-auto">{t('from')}</span>
            <Input
              id={`${fieldId}-from`}
              type="date"
              className="h-10 min-w-0 flex-1 sm:w-40 sm:flex-none"
              value={from}
              max={to || undefined}
              onChange={(e) => onChange({ from: e.target.value, to })}
            />
          </label>
          <label
            htmlFor={`${fieldId}-to`}
            className="flex min-w-0 items-center gap-2 text-sm text-text-sub"
          >
            <span className="w-6 shrink-0 sm:w-auto">{t('to')}</span>
            <Input
              id={`${fieldId}-to`}
              type="date"
              className="h-10 min-w-0 flex-1 sm:w-40 sm:flex-none"
              value={to}
              min={from || undefined}
              onChange={(e) => onChange({ from, to: e.target.value })}
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}
