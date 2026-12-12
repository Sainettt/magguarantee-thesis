// Pure helpers of the admin «Ustawienia» form (docs/31 §3 п. 27, docs/14
// §20.10; 2026-11-04) — field order, units, form ⇄ DTO conversion and the
// error kind of a field. Framework-free (`kontrolaSettings.test.ts`).
//
// The form keeps the four thresholds as STRINGS (what an `<input>` holds) and
// validates with the shared `UpdateKontrolaSettingsSchema`, whose
// `z.preprocess` turns a numeric string into a number — so the web and the
// api accept exactly the same values. The schema's messages are Polish
// fallbacks; the form shows its own i18n text, picked by the issue code.

import {
  KONTROLA_RANGES,
  UpdateKontrolaSettingsSchema,
  type KontrolaThresholds,
  type UpdateKontrolaSettingsDto,
} from '@magguarantee/shared';

export const KONTROLA_SETTINGS_FIELDS = [
  'obsadzenieMinPct',
  'gpsMinPct',
  'postojDays',
  'kmLowThreshold',
] as const satisfies readonly (keyof KontrolaThresholds)[];
export type KontrolaSettingsField = (typeof KONTROLA_SETTINGS_FIELDS)[number];

export type KontrolaSettingsUnit = 'pct' | 'days' | 'km';

/** The unit suffix of each field (`settings.kontrola.unit.*`). */
export const KONTROLA_SETTINGS_UNIT: Readonly<Record<KontrolaSettingsField, KontrolaSettingsUnit>> =
  Object.freeze({
    obsadzenieMinPct: 'pct',
    gpsMinPct: 'pct',
    postojDays: 'days',
    kmLowThreshold: 'km',
  });

/** What the inputs hold. */
export type KontrolaSettingsFormValues = Record<KontrolaSettingsField, string>;

/** Saved thresholds → the form's initial values. */
export function settingsFormValues(values: KontrolaThresholds): KontrolaSettingsFormValues {
  return {
    obsadzenieMinPct: String(values.obsadzenieMinPct),
    gpsMinPct: String(values.gpsMinPct),
    postojDays: String(values.postojDays),
    kmLowThreshold: String(values.kmLowThreshold),
  };
}

/**
 * The form values → the `PUT` body, through the shared schema (the same
 * coercion and bounds the api applies). `null` when anything is invalid.
 */
export function settingsPayload(
  values: KontrolaSettingsFormValues,
): UpdateKontrolaSettingsDto | null {
  const parsed = UpdateKontrolaSettingsSchema.safeParse(values);
  return parsed.success ? parsed.data : null;
}

/**
 * Which message a field error gets: out of `KONTROLA_RANGES` → «Wartość od
 * {min} do {max}»; anything else (empty, not a number, a fraction) → «Podaj
 * liczbę całkowitą». `type` is the Zod issue code RHF's resolver reports.
 */
export function settingsErrorKind(type: string | undefined): 'range' | 'integer' {
  return type === 'too_small' || type === 'too_big' ? 'range' : 'integer';
}

/** The inclusive bounds of a field (for the range message). */
export function settingsRange(field: KontrolaSettingsField): { min: number; max: number } {
  return KONTROLA_RANGES[field];
}
