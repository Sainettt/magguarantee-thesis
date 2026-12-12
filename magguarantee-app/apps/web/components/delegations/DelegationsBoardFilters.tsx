'use client';

// Phase 7 — shared filter strip for the eksport / weryfikator delegation
// boards (docs/14-design-system.md §7, Phase 6.3 read-only panel pattern).
//
// Two controls, both lifted to the parent:
//   • status   — <SearchSelect> over the five DelegationStatus values; "all"
//                is a pinned row with `value=""` (docs/41 stage 5c, SS3),
//   • history  — a checkbox that drives `includeHistory`. Off (default) the
//                board shows only the ACTIVE statuses (zgloszony + w_trasie);
//                on, the API widens to all statuses incl. zjechal/anulowany.
//
// An explicit `status` filter still narrows on top of the toggle (server
// honours the explicit status regardless of `includeHistory`).

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { DelegationStatus } from '@magguarantee/shared';

import { Checkbox } from '@/components/ui/Checkbox';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';

// §7.10.1 — 5-status lifecycle; `gotowy` slots between `zgloszony` and
// `w_trasie` in the status filter.
const STATUSES: readonly DelegationStatus[] = [
  'zgloszony',
  'gotowy',
  'w_trasie',
  'zjechal',
  'anulowany',
];

interface Props {
  /** i18n namespace exposing `filters.*` (e.g. `eksport.delegations`). */
  namespace: string;
  status: DelegationStatus | '';
  onStatusChange: (status: DelegationStatus | '') => void;
  includeHistory: boolean;
  onIncludeHistoryChange: (next: boolean) => void;
}

export function DelegationsBoardFilters({
  namespace,
  status,
  onStatusChange,
  includeHistory,
  onIncludeHistoryChange,
}: Props) {
  const t = useTranslations(`${namespace}.filters`);
  const tStatus = useTranslations('carrier.delegations.status');
  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('allStatuses'), pinned: true },
      ...STATUSES.map((s) => ({ value: s, label: tStatus(s) })),
    ],
    [t, tStatus],
  );

  return (
    <div className="flex flex-wrap items-center gap-3 mb-4 p-3 border border-border bg-input rounded-lg">
      <SearchSelect
        // One board per page (eksport / weryfikator); the namespace keeps the
        // id apart should two ever meet.
        id={`${namespace.replace(/\./g, '-')}-status-filter`}
        ariaLabel={t('status')}
        className="h-10 sm:max-w-[12rem] flex-1 min-w-[160px]"
        value={status}
        onChange={(next) => onStatusChange(next as DelegationStatus | '')}
        options={statusOptions}
      />

      <label className="flex items-center gap-2 text-sm text-text cursor-pointer select-none">
        <Checkbox
          checked={includeHistory}
          onChange={(e) => onIncludeHistoryChange(e.target.checked)}
        />
        {t('includeHistory')}
      </label>
    </div>
  );
}
