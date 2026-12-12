// Pure helpers for the planista's explanation of a day below the threshold
// (docs/31 §5.3, docs/14 §20.7.3): who wrote it, which refusal an api error
// is, and what «Zapisz» would do with the current draft. Framework-free so
// they are unit-tested in node (`explanation.test.ts`).

import {
  DAILY_KM_EXPLAIN_FORBIDDEN,
  DAILY_KM_NOT_RECORDED,
  type DailyKmExplanationDto,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode } from '@/lib/api/problemCode';

/**
 * The author shown next to an explanation: the user's name, else the login,
 * else `null` — the author was deleted (`by = null`, FK `ON DELETE SET NULL`).
 */
export function explanationAuthor(
  explanation: Pick<DailyKmExplanationDto, 'by'>,
): string | null {
  const by = explanation.by;
  if (!by) return null;
  return by.name?.trim() || by.login || null;
}

export type ExplainErrorKind = 'forbidden' | 'notRecorded';

/**
 * Which refusal of `PUT /vehicles/:id/daily-km/:date/explanation` an error is:
 * - `forbidden` — 403 `DAILY_KM_EXPLAIN_FORBIDDEN` (the vehicle is outside the
 *   caller's planista scope) or any other 403 (the `km.explain`
 *   permission itself was taken away since the board loaded);
 * - `notRecorded` — 422 `DAILY_KM_NOT_RECORDED` (the weryfikator cleared the
 *   day meanwhile — nothing to explain).
 * `undefined` for anything else (the dialog shows the generic error).
 */
export function explainErrorKind(err: unknown): ExplainErrorKind | undefined {
  const code = problemCode(err);
  if (code === DAILY_KM_EXPLAIN_FORBIDDEN) return 'forbidden';
  if (code === DAILY_KM_NOT_RECORDED) return 'notRecorded';
  if (err instanceof ApiResponseError && err.status === 403) return 'forbidden';
  return undefined;
}

/**
 * What «Zapisz» does with the draft (§20.7.3): the api trims, and an empty
 * text clears the explanation. Saving is pointless (disabled) when the trimmed
 * draft equals the stored text — that also covers «empty with no explanation».
 */
export function explainDraftState(
  existing: string | null | undefined,
  draft: string,
): { canSave: boolean; clears: boolean } {
  const trimmed = draft.trim();
  return {
    canSave: trimmed !== (existing ?? ''),
    clears: trimmed === '',
  };
}
