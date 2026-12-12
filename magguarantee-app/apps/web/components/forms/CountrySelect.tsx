'use client';

// CountrySelect — the 27 EU VAT countries, picked from a <SearchSelect>
// (docs/14 §26, docs/41 stage 5a).
//
// Used by the new-delegation form of the carrier portal (`departureCountry`,
// `returnCountry` — the `EU_VAT_COUNTRY_CODES` Zod enum in
// `packages/shared/src/schemas/delegations.ts`) and by the driver form's phone
// prefix. Display order is alphabetical by Polish name (the
// `EU_VAT_COUNTRIES` list is alphabetical by *code*; we re-sort by `name` here
// so the list reads naturally to a Polish user); the label stays «Niemcy
// (DE)», so the code is searched with the name (§26.7).
//
// docs/41 stage 5a (docs/14 §26.9): no longer a `forwardRef` over the native
// `<Select>` spread with `register(...)` — a value / onChange wrapper the
// forms bind through a `Controller` (the ref lands on the trigger). The value
// changes only on a pick (SS2), so a caller's side effect (the delegation
// form clears the postal code) no longer fires on a stray key.
//
// `extraCountries` (2026-11-23, docs/14 §6.1.1) — opt-in non-EU rows sorted in
// with the EU ones. Only the driver form's phone prefix passes them (Ukraina,
// Białoruś — `EXTRA_PHONE_COUNTRIES`); the delegation form stays EU-only.
//
// `allowEmpty` — an optional field (the phone prefix): `''` is a PINNED row
// with the old placeholder text «Wybierz kraj» (SS3: an optional field keeps
// its empty row). Without it (a required country) `''` is the empty trigger.

import { forwardRef, useMemo } from 'react';
import { useTranslations } from 'next-intl';

import { EU_VAT_COUNTRIES } from '@magguarantee/shared';

import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { countryOptions } from '@/lib/search/options/countryOption';

/** One row of the list — the shape of `EU_VAT_COUNTRIES`. */
export interface CountryOption {
  code: string;
  name: string;
}

export interface CountrySelectProps {
  /** The trigger id — `htmlFor` of the field's label (`${id}-label` names it). */
  id: string;
  /** The country code; `''` — none picked. */
  value: string;
  /** On a pick only (SS2) — never for the value already picked. */
  onChange: (code: string) => void;
  onBlur?: () => void;
  /** Non-EU rows to list as well (sorted in by name). Keep the reference stable. */
  extraCountries?: readonly CountryOption[];
  /** An optional field: `''` is a pinned row «Wybierz kraj» (see the header). */
  allowEmpty?: boolean;
  invalid?: boolean;
  /** `aria-describedby` of the trigger — the error id first. */
  describedBy?: string;
  disabled?: boolean;
  className?: string;
}

export const CountrySelect = forwardRef<HTMLButtonElement, CountrySelectProps>(
  function CountrySelect(
    {
      id,
      value,
      onChange,
      onBlur,
      extraCountries,
      allowEmpty = false,
      invalid,
      describedBy,
      disabled,
      className,
    },
    ref,
  ) {
    const t = useTranslations('forms.country');
    const tSearch = useTranslations('searchSelect');

    // Memoized — `EU_VAT_COUNTRIES` is a constant tuple and the callers pass a
    // constant `extraCountries`, so the sort runs once; the picker caches the
    // search texts by the array's identity.
    const options = useMemo<SearchSelectOption[]>(() => {
      const rows = countryOptions(
        [...EU_VAT_COUNTRIES, ...(extraCountries ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name, 'pl'))
          .map((c) => ({ code: c.code, label: `${c.name} (${c.code})` })),
      );
      return allowEmpty ? [{ value: '', label: t('placeholder'), pinned: true }, ...rows] : rows;
    }, [extraCountries, allowEmpty, t]);

    return (
      <SearchSelect
        ref={ref}
        id={id}
        value={value}
        onChange={(code) => onChange(code)}
        onBlur={onBlur}
        options={options}
        placeholder={t('placeholder')}
        searchPlaceholder={tSearch('countrySearch')}
        invalid={invalid}
        describedBy={describedBy}
        disabled={disabled}
        className={className}
      />
    );
  },
);
