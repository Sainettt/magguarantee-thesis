'use client';

// The «Kontrola» filter row (docs/14 §20.2.4, §20.3): search (local — never in
// the URL, never sent to the api), Przewoźnik, Planista (incl. «Bez planisty»
// = `none`), admin-only Opiekun (incl. «Bez opiekuna» = `none`, п. 15) and
// «Wyczyść filtry». The picker options come from the api's `filterOptions`
// over the WHOLE scope, so narrowing one filter never empties another list.
//
// docs/41 stage 5c (docs/14 §26.9) — the three pickers are <SearchSelect>s,
// the URL wiring unchanged. They keep the api's lists (not `/lookups/*`): only
// the aktywny carriers of the scope and the planiści / opiekunowie who have
// something in it. A carrier reads «name», the login as the second line (when
// it differs); a person — the name. «Wszyscy …» is a pinned row with
// `value=""` (SS3), and so are «Bez planisty» / «Bez opiekuna» (`none`) right
// under it — a special bucket, visible with any query (W31).

import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { KONTROLA_FILTER_NONE, type KontrolaFilterOptions } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';

interface KontrolaFiltersProps {
  search: string;
  onSearchChange: (value: string) => void;
  carrier: string | null;
  onCarrierChange: (value: string | null) => void;
  planista: string | null;
  onPlanistaChange: (value: string | null) => void;
  /** Admin only; `undefined` hides the select. */
  opiekun?: string | null;
  onOpiekunChange?: (value: string | null) => void;
  options: KontrolaFilterOptions | undefined;
  /** The option lists are still on their way: a URL value reads «Ładowanie…», not «Pozycja niedostępna». */
  optionsLoading?: boolean;
  showOpiekun: boolean;
  hasFilters: boolean;
  onClear: () => void;
}

export function KontrolaFilters({
  search,
  onSearchChange,
  carrier,
  onCarrierChange,
  planista,
  onPlanistaChange,
  opiekun = null,
  onOpiekunChange,
  options,
  optionsLoading = false,
  showOpiekun,
  hasFilters,
  onClear,
}: KontrolaFiltersProps) {
  const t = useTranslations('opieka.kontrola.filters');
  const orNull = (value: string) => (value === '' ? null : value);

  const carrierOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('carrierAll'), pinned: true },
      ...(options?.carriers ?? []).map((c) => ({
        value: c.id,
        label: c.name,
        ...(c.login !== c.name ? { description: c.login } : {}),
      })),
    ],
    [options?.carriers, t],
  );
  const planistaOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('planistaAll'), pinned: true },
      { value: KONTROLA_FILTER_NONE, label: t('noPlanista'), pinned: true },
      ...(options?.planisci ?? []).map((p) => ({ value: p.id, label: p.name })),
    ],
    [options?.planisci, t],
  );
  const opiekunOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('opiekunAll'), pinned: true },
      { value: KONTROLA_FILTER_NONE, label: t('noOpiekun'), pinned: true },
      ...(options?.opiekunowie ?? []).map((o) => ({ value: o.id, label: o.name })),
    ],
    [options?.opiekunowie, t],
  );

  return (
    <div
      role="search"
      aria-label={t('ariaLabel')}
      className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center"
    >
      <div className="relative w-full sm:max-w-xs">
        <Search
          size={16}
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-sub"
        />
        <Input
          type="search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={t('search')}
          aria-label={t('search')}
          className="pl-9"
        />
      </div>
      <SearchSelect
        id="kontrola-carrier-filter"
        ariaLabel={t('carrier')}
        className="sm:max-w-[14rem]"
        value={carrier ?? ''}
        onChange={(next) => onCarrierChange(orNull(next))}
        options={carrierOptions}
        loading={optionsLoading}
      />
      <SearchSelect
        id="kontrola-planista-filter"
        ariaLabel={t('planista')}
        className="sm:max-w-[14rem]"
        value={planista ?? ''}
        onChange={(next) => onPlanistaChange(orNull(next))}
        options={planistaOptions}
        loading={optionsLoading}
      />
      {showOpiekun && onOpiekunChange ? (
        <SearchSelect
          id="kontrola-opiekun-filter"
          ariaLabel={t('opiekun')}
          className="sm:max-w-[14rem]"
          value={opiekun ?? ''}
          onChange={(next) => onOpiekunChange(orNull(next))}
          options={opiekunOptions}
          loading={optionsLoading}
        />
      ) : null}
      {hasFilters ? (
        <Button type="button" variant="ghost" size="sm" onClick={onClear}>
          {t('clear')}
        </Button>
      ) : null}
    </div>
  );
}
