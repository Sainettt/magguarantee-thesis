// «Kraj rejestru» of a foreign carrier register (docs/14 §19.18.3, docs/40):
// the closed list of the country select and the one display line
// «{country} · {details}» (§19.18.4, D4). Pure — `registryCountries.test.ts`
// pins it.
//
// The codes are ISO 3166-1 alpha-2 — Greece is `GR`, NOT the VIES `EL` of
// `EU_VAT_COUNTRIES` / <CountrySelect> (that list must not be reused here:
// `Intl.DisplayNames` has no name for `EL`, and the api wants ISO). The api
// checks only the format and `≠ PL` (`CarrierRegistryCountrySchema`); this
// list is an input aid, not a rule — a saved code outside it is kept.
//
// The labels come from `Intl.DisplayNames` in the UI language (no i18n keys),
// sorted by that label per locale.

/**
 * The 39 countries of the select: EU-26 (EU-27 without PL) · CH, IS, LI, NO ·
 * GB · UA, MD · AL, BA, ME, MK, RS · TR. Not listed: PL (a Polish company uses
 * CEIDG / KRS), RU / BY (EU sanctions — an open owner question; adding one is
 * a single entry here), AD, MC, SM, VA, XK (not an ISO code). Order here is
 * irrelevant — the select sorts by the localised name.
 */
export const REGISTRY_COUNTRIES = [
  // EU-26
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU',
  'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  // EFTA
  'CH', 'IS', 'LI', 'NO',
  // United Kingdom
  'GB',
  // Eastern partners
  'UA', 'MD',
  // Western Balkans
  'AL', 'BA', 'ME', 'MK', 'RS',
  // Türkiye
  'TR',
] as const;

export type RegistryCountryCode = (typeof REGISTRY_COUNTRIES)[number];

/** True when `code` is one of {@link REGISTRY_COUNTRIES}. */
export function isListedRegistryCountry(code: string): code is RegistryCountryCode {
  return (REGISTRY_COUNTRIES as readonly string[]).includes(code);
}

/**
 * The country's name in `locale` (`Intl.DisplayNames`, type `region`); the
 * code itself when the runtime has no name for it.
 */
export function registryCountryName(code: string, locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'region' }).of(code);
    return name && name !== code ? name : code;
  } catch {
    // An invalid code (`RangeError`) — show it as it is.
    return code;
  }
}

/** One option of the picker: «Niemcy (DE)». */
export interface RegistryCountryOption {
  code: string;
  label: string;
}

/**
 * The options of the select in `locale`, sorted by the localised name
 * (`localeCompare` in that locale — PL and EN orders differ). A `saved` code
 * outside the list (an import; the api takes any ISO-2 ≠ PL) is put FIRST, with
 * the same label shape, so the value neither empties on edit nor gets lost on
 * save.
 */
export function registryCountryOptions(
  locale: string,
  saved?: string | null,
): RegistryCountryOption[] {
  const named = (code: string) => ({ code, name: registryCountryName(code, locale) });
  const option = ({ code, name }: { code: string; name: string }): RegistryCountryOption => ({
    code,
    label: `${name} (${code})`,
  });
  const listed = REGISTRY_COUNTRIES.map(named)
    .sort((a, b) => a.name.localeCompare(b.name, locale))
    .map(option);
  const extra = saved && !isListedRegistryCountry(saved) ? [option(named(saved))] : [];
  return [...extra, ...listed];
}

/**
 * The D4 line of a foreign register — «Niemcy · HRB 19445, Amtsgericht
 * Frankfurt (Oder)»: the full country name in `locale`, « · », the register
 * line as saved. One part missing → the other alone; both missing → `''`.
 */
export function formatRegistryForeign(
  code: string | null | undefined,
  details: string | null | undefined,
  locale: string,
): string {
  const country = code ? registryCountryName(code, locale) : '';
  const line = details?.trim() ?? '';
  return [country, line].filter((part) => part !== '').join(' · ');
}
