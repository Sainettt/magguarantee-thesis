// «Pola przewoźnika» — fields only the carrier fills in (docs/38).
//
// Customer decision 2026-11-13 (Approver): «maty możemy usunąć, ogólnie trzeba
// wszystko wymusić na przewoźniku». A trailer's mats are entered by the carrier
// in his own panel; among staff only admin may still change them (docs/38
// decision 2) — the opiekun's trailer form no longer carries them.
//
// This catalogue is the one list every side reads:
//  - the api refuses a carrier-owned key in `POST` / `PATCH /trailers` from a
//    caller without the right (403 `CARRIER_OWNED_FIELD_FORBIDDEN`, docs/38 §4.4);
//  - the carrier route's body is exactly these keys
//    (`UpdateTrailerCarrierFieldsSchema`, a test pins the two together);
//  - the trailer form of a staff member without the right sends none of them.
// Handing the carrier one more field = one more key here, plus its «data under
// a checkbox» rule (if it has one) in the carrier schema.
//
// Pure TypeScript, no zod — imported by the api, the web and the edge bundle.

export const CARRIER_OWNED_FIELDS = {
  trailer: ['mats', 'matsCount'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * 403 of `POST` / `PATCH /trailers` when the body carries a carrier-owned key
 * and the caller lacks `fleet.carrier_fields.write` (an opiekun; docs/38 §4.4).
 * `extensions.fields` lists the refused keys. Published in docs/13 — do NOT
 * rename.
 */
export const CARRIER_OWNED_FIELD_FORBIDDEN = 'CARRIER_OWNED_FIELD_FORBIDDEN' as const;

/** Human fallback for {@link CARRIER_OWNED_FIELD_FORBIDDEN} — the web localises by code. */
export const CARRIER_OWNED_FIELD_FORBIDDEN_MESSAGE =
  'To pole uzupełnia przewoźnik w swoim panelu' as const;

/** An entity that has carrier-owned fields. */
export type CarrierOwnedEntity = keyof typeof CARRIER_OWNED_FIELDS;

/** A carrier-owned field of `E` (of any entity when `E` is left out). */
export type CarrierOwnedField<E extends CarrierOwnedEntity = CarrierOwnedEntity> =
  (typeof CARRIER_OWNED_FIELDS)[E][number];

/**
 * The carrier-owned keys a request body SENDS, in catalogue order. A key that
 * is absent or `undefined` is «not sent»; `null`, `false` and `0` are values
 * (an admin PATCH may send `mats: null`).
 */
export function carrierOwnedKeysIn<E extends CarrierOwnedEntity>(
  entity: E,
  body: Readonly<Record<string, unknown>>,
): CarrierOwnedField<E>[] {
  const owned: readonly CarrierOwnedField<E>[] = CARRIER_OWNED_FIELDS[entity];
  return owned.filter((key) => body[key] !== undefined);
}

/**
 * A copy of `body` without the carrier-owned keys of `entity` — what the
 * trailer form of a staff member without the right sends (docs/38 §4.10).
 */
export function withoutCarrierOwnedFields<
  E extends CarrierOwnedEntity,
  T extends Readonly<Record<string, unknown>>,
>(entity: E, body: T): Omit<T, CarrierOwnedField<E>> {
  const owned = new Set<string>(CARRIER_OWNED_FIELDS[entity]);
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => !owned.has(key)),
  ) as Omit<T, CarrierOwnedField<E>>;
}

/**
 * «Uzupełnij maty» (docs/38 decision 6): the carrier has not answered the
 * mats question yet — `mats` is `null` / absent. «Nie» (`false`) IS an answer
 * and ends the hint. A hint only — nothing is blocked.
 */
export function trailerMatsUnfilled(trailer: {
  readonly mats?: boolean | null;
}): boolean {
  return trailer.mats === null || trailer.mats === undefined;
}
