// Trailer cargo securing — pasy (`belts`), maty (`mats`), belki poprzeczne
// (`beams`): a «Tak / Nie» flag plus a count each (docs/04 «Trailer»).
//
// Customer decision 2026-11-19 (chat M-18 / M-20, user decisions 1–6 of
// 2026-11-20): Amazon wants 3 of each, so 3 stays the TARGET — but a ticked
// box with 1 or 2 must SAVE and show the shortfall (red «brakuje N»), not
// block the form. A shortfall blocks nothing (no `pendingFields` mark, no
// departure / claim gate); it is computed from the stored values wherever a
// trailer is shown. Same rule in the strict forms and in the data-fill mode.

/** The target count of each securing item when its box is ticked (Amazon). */
export const MIN_SECURING_COUNT = 3;

/**
 * The lowest count a ticked box saves with. `0` is refused: a trailer without
 * the item has the box unticked.
 */
export const MIN_SECURING_COUNT_WHEN_CHECKED = 1;

/** The three securing items, in form / card order. */
export const TRAILER_SECURING_ITEMS = ['belts', 'mats', 'beams'] as const;
export type TrailerSecuringItem = (typeof TRAILER_SECURING_ITEMS)[number];

/** The count key of each securing item. */
export const TRAILER_SECURING_COUNT_KEY = {
  belts: 'beltsCount',
  mats: 'matsCount',
  beams: 'beamsCount',
} as const satisfies Record<TrailerSecuringItem, string>;

/** The trailer fields {@link trailerSecuringShortfalls} reads (DTO, list row or form values). */
export interface TrailerSecuringValues {
  belts?: boolean | null;
  beltsCount?: number | null;
  mats?: boolean | null;
  matsCount?: number | null;
  beams?: boolean | null;
  beamsCount?: number | null;
}

/**
 * How many are missing to {@link MIN_SECURING_COUNT}: `3 - count` when the box
 * is ticked and the count is known and below 3, else `0`. A ticked box without
 * a count (or a non-number) is not a shortfall here — the form refuses it as
 * a required field instead.
 */
export function securingShortfall(
  flag: boolean | null | undefined,
  count: number | null | undefined,
): number {
  if (flag !== true) return 0;
  if (typeof count !== 'number' || !Number.isFinite(count)) return 0;
  return Math.max(0, MIN_SECURING_COUNT - count);
}

/** One securing item below the target. */
export interface TrailerSecuringShortfall {
  item: TrailerSecuringItem;
  /** The stored / entered count (1 or 2 under the save rule). */
  count: number;
  /** `MIN_SECURING_COUNT - count`. */
  missing: number;
}

/** The securing items of `t` below the target, in {@link TRAILER_SECURING_ITEMS} order. */
export function trailerSecuringShortfalls(t: TrailerSecuringValues): TrailerSecuringShortfall[] {
  const out: TrailerSecuringShortfall[] = [];
  for (const item of TRAILER_SECURING_ITEMS) {
    const count = t[TRAILER_SECURING_COUNT_KEY[item]];
    const missing = securingShortfall(t[item], count);
    if (missing > 0 && typeof count === 'number') out.push({ item, count, missing });
  }
  return out;
}
