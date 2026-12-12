// Pure helpers of the «Tryb uzupełniania danych» section of the admin
// «Ustawienia» (docs/14 §20.10.1, docs/37 §4.1–4.2). Framework-free
// (`dataFillModeSettings.test.ts`).
//
//   - `dataFillModeSettingsStatus` — the badge over the SAVED state (not the
//     form): active with / without a date (`warning`, D2), off, or «wygasł»
//     (enabled with a past date, D3). Activity = the DTO's `active` AND the
//     shared Warsaw-day rule (`isDataFillModeActive`) — a page left open past
//     midnight does not keep claiming «Aktywny».
//   - `dataFillModeFormValues` — the form's start: the stored switch; an
//     expired one opens OFF with an empty date (D3), so «Zapisz» never runs
//     into the «date in the past» refusal.
//   - `dataFillModeFormSchema(today)` — the only client rule: with the mode on,
//     a date before today (Warsaw) is `untilPast`. Today itself is fine (the
//     end day is inclusive); empty = no end date.
//   - `dataFillModePayload` — the PUT body through the shared
//     `UpdateDataFillModeSchema`; off always sends `until: null` (the api
//     clears the date on switching off).

import { z } from 'zod';
import {
  UpdateDataFillModeSchema,
  isDataFillModeActive,
  type DataFillModeSettingsDto,
  type UpdateDataFillModeDto,
} from '@magguarantee/shared';

/** What the section's inputs hold: the checkbox and the `<input type="date">`. */
export interface DataFillModeFormValues {
  enabled: boolean;
  /** `YYYY-MM-DD` or `''` (no end date). */
  until: string;
}

/** The status badge of the saved state (`settings.dataFillMode.status.*`). */
export type DataFillModeSettingsStatus =
  | { kind: 'activeUntil'; until: string }
  | { kind: 'active' }
  | { kind: 'off' }
  | { kind: 'expired'; until: string };

export function dataFillModeSettingsStatus(
  dto: Pick<DataFillModeSettingsDto, 'enabled' | 'until' | 'active'>,
  todayIso: string,
): DataFillModeSettingsStatus {
  if (!dto.enabled) return { kind: 'off' };
  const active = dto.active && isDataFillModeActive({ enabled: true, until: dto.until }, todayIso);
  if (active) return dto.until ? { kind: 'activeUntil', until: dto.until } : { kind: 'active' };
  // Enabled, not in force: the end date passed (the lazy auto-off).
  return dto.until ? { kind: 'expired', until: dto.until } : { kind: 'off' };
}

/** The form's initial values — D3: an expired switch opens off, date empty. */
export function dataFillModeFormValues(
  dto: Pick<DataFillModeSettingsDto, 'enabled' | 'until' | 'active'>,
  todayIso: string,
): DataFillModeFormValues {
  if (dataFillModeSettingsStatus(dto, todayIso).kind === 'expired') {
    return { enabled: false, until: '' };
  }
  return { enabled: dto.enabled, until: dto.enabled ? (dto.until ?? '') : '' };
}

/** The message key of the one client rule (`settings.dataFillMode.untilPast`). */
export const UNTIL_PAST_MESSAGE = 'untilPast';

/** RHF resolver schema — built per render with Warsaw's today. */
export function dataFillModeFormSchema(todayIso: string) {
  return z
    .object({ enabled: z.boolean(), until: z.string() })
    .superRefine((values, ctx) => {
      // `YYYY-MM-DD` strings order like the days they name.
      if (values.enabled && values.until !== '' && values.until < todayIso) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['until'],
          message: UNTIL_PAST_MESSAGE,
        });
      }
    });
}

/** The PUT body, or `null` when the shared schema refuses it (a malformed date). */
export function dataFillModePayload(values: DataFillModeFormValues): UpdateDataFillModeDto | null {
  const parsed = UpdateDataFillModeSchema.safeParse({
    enabled: values.enabled,
    until: values.enabled ? values.until : null,
  });
  return parsed.success ? parsed.data : null;
}
