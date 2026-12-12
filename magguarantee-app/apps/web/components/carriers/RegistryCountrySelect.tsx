'use client';

// <RegistryCountrySelect> — «Kraj rejestru» of a foreign carrier register
// (docs/14 §19.18.3): the 39 European countries without PL
// (`REGISTRY_COUNTRIES`), labelled «Niemcy (DE)» in the UI language
// (`Intl.DisplayNames`) and sorted by that name per locale.
//
// docs/41 stage 5a (docs/14 §26, §19.18.3 «Пересмотрено»): a <SearchSelect>
// with a search row — the name or the ISO code («DE», «niemcy») finds the
// country; the same picker on a phone (no system picker). No longer a
// `forwardRef` over the native `<Select>` spread with `register(...)`: a value
// / onChange wrapper the forms bind through a `Controller` (§26.9). Required
// everywhere it is used — `''` is the empty trigger «Wybierz kraj», not a row.
//
// NOT <CountrySelect> (the EU-27 VIES list with `EL` for Greece): the register
// country is ISO 3166-1 (`GR`).
//
// A saved code outside the list (an import; the api takes any ISO-2 ≠ PL) is
// shown first, so the value is not lost on edit: `savedCode` (the carrier's
// stored code — it stays a row after the user picks another one), else the
// current `value`.

import { useLocale, useTranslations } from 'next-intl';
import { forwardRef, useMemo } from 'react';

import { SearchSelect } from '@/components/ui/SearchSelect';
import { registryCountryOptions } from '@/lib/carriers/registryCountries';
import { countryOptions } from '@/lib/search/options/countryOption';

export interface RegistryCountrySelectProps {
  /** The trigger id — `htmlFor` of the field's label (`${id}-label` names it). */
  id: string;
  /** The ISO code; `''` — none picked. */
  value: string;
  /** On a pick only (SS2) — never for the value already picked. */
  onChange: (code: string) => void;
  onBlur?: () => void;
  /** The code stored on the carrier — kept as a row even outside the list. */
  savedCode?: string | null;
  invalid?: boolean;
  /** `aria-describedby` of the trigger — the error id first. */
  describedBy?: string;
  disabled?: boolean;
  className?: string;
}

export const RegistryCountrySelect = forwardRef<HTMLButtonElement, RegistryCountrySelectProps>(
  function RegistryCountrySelect(
    { id, value, onChange, onBlur, savedCode, invalid, describedBy, disabled, className },
    ref,
  ) {
    const t = useTranslations('forms.country');
    const tSearch = useTranslations('searchSelect');
    const locale = useLocale();
    const kept = savedCode || value || null;

    // Memoized: the picker caches the search texts by the array's identity.
    const options = useMemo(
      () => countryOptions(registryCountryOptions(locale, kept)),
      [locale, kept],
    );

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
