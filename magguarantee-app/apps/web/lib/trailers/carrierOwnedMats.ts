// Trailer mats are the carrier's field (docs/38): the carrier fills them in
// through his own route, admin corrects them in the staff trailer form, the
// opiekun neither sees nor sends them. Pure helpers of the staff form — the
// api refuses mats without `fleet.carrier_fields.write` (403
// `CARRIER_OWNED_FIELD_FORBIDDEN`), so a body without the right must not carry
// them, and an admin's untouched «not filled» (`null`) must not become «Nie».

import { withoutCarrierOwnedFields, type TrailerDto } from '@magguarantee/shared';

/** The form's mats values when the edit opens. */
export interface MatsFormSeed {
  mats: boolean | undefined;
  matsCount: number | undefined;
}

/**
 * What the staff form seeds for mats. Without the right — nothing (the cell is
 * not rendered, the counts refine never sees a stored pair). With it — the
 * stored answer, and `null` («not filled») stays `undefined`: an untouched
 * checkbox then sends nothing, so the carrier's «Uzupełnij maty» survives the
 * admin's save of other fields (docs/38 §6).
 */
export function matsFormSeed(
  trailer: Pick<TrailerDto, 'mats' | 'matsCount'>,
  canWriteMats: boolean,
): MatsFormSeed {
  if (!canWriteMats) return { mats: undefined, matsCount: undefined };
  return { mats: trailer.mats ?? undefined, matsCount: trailer.matsCount ?? undefined };
}

/**
 * The staff save body: carrier-owned keys only when `sendMats` — the viewer
 * holds the right AND changed them (docs/14 §19.14 D3: an untouched answer is
 * not re-sent, so «not filled» stays `null`).
 */
export function trailerBodyForViewer<T extends Readonly<Record<string, unknown>>>(
  body: T,
  sendMats: boolean,
): Record<string, unknown> {
  return sendMats ? { ...body } : withoutCarrierOwnedFields('trailer', body);
}
