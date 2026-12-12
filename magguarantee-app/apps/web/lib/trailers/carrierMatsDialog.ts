// The carrier's own mats edit (docs/38, docs/14 §19.14.3–19.14.4): pure rules
// of `<TrailerMatsDialog>` and of the «Uzupełnij maty» hint in
// `CarrierFleetPanel`.

import {
  trailerMatsUnfilled,
  type TrailerDto,
  type UpdateTrailerCarrierFieldsDto,
  type UpdateTrailerCarrierFieldsInput,
} from '@magguarantee/shared';

type MatsOf = Pick<TrailerDto, 'mats' | 'matsCount'>;

/** The dialog's starting values: the stored answer; `null` → nothing selected. */
export function matsDialogDefaults(trailer: MatsOf): {
  mats: boolean | undefined;
  matsCount: number | undefined;
} {
  return { mats: trailer.mats ?? undefined, matsCount: trailer.matsCount ?? undefined };
}

/**
 * Nothing to send (§19.14.4 «Без изменений»): the same answer, and for «Tak»
 * the same count — the dialog closes without a request (no empty audit row).
 */
export function matsAnswerUnchanged(trailer: MatsOf, answer: UpdateTrailerCarrierFieldsDto): boolean {
  if (trailer.mats !== answer.mats) return false;
  return answer.mats ? trailer.matsCount === answer.matsCount : true;
}

/** The request body: «Nie» carries no count (the api stores `null`). */
export function matsRequestBody(answer: UpdateTrailerCarrierFieldsDto): UpdateTrailerCarrierFieldsInput {
  return answer.mats ? { mats: true, matsCount: answer.matsCount } : { mats: false };
}

/**
 * «Uzupełnij maty» on a row (§19.14 D6, D7): only with the right, only on an
 * ACTIVE trailer whose mats were never answered. Nothing is blocked.
 */
export function showMatsHint(
  trailer: Pick<TrailerDto, 'active' | 'mats'>,
  canWriteMats: boolean,
): boolean {
  return canWriteMats && trailer.active && trailerMatsUnfilled(trailer);
}

/** The «Naczepy» tab count (§19.14 D8): the rows that show the hint. */
export function matsHintCount(
  trailers: readonly Pick<TrailerDto, 'active' | 'mats'>[],
  canWriteMats: boolean,
): number {
  return trailers.filter((t) => showMatsHint(t, canWriteMats)).length;
}
