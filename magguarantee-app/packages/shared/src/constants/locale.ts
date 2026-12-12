// UI languages (Phase 1: Polish default + English, cookie-based on the web).
//
// One list for both sides: the web's `i18n/config.ts` drives the UI, and the
// api uses this one wherever it stores or renders text in the user's language
// — the Web Push subscription `locale` and its texts (docs/35 decisions 18,
// 34, 35) and the BugBot handoff query. Keep the two lists equal.
//
// Runtime-dependency-free on purpose (no zod, no imports): the web bundle and
// the api both import it.

/** Every supported UI language, default first. */
export const SUPPORTED_LOCALES = ['pl', 'en'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** The language of anything stored or rendered without an explicit choice. */
export const DEFAULT_LOCALE: SupportedLocale = 'pl';

const KNOWN_LOCALES: ReadonlySet<string> = new Set<string>(SUPPORTED_LOCALES);

/** True for a string from {@link SUPPORTED_LOCALES}. */
export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && KNOWN_LOCALES.has(value);
}
