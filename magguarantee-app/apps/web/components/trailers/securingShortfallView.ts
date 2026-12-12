// Pasy / maty / belki below 3 — the framework-free view model behind
// <SecuringShortfallBadge>, <SecuringCountValue> and the trailer form's count
// field (docs/37 §5.3, docs/14 §13.4). The rule lives in shared
// (`domain/trailer-securing.ts`); this file only decides WHAT to show.
//
// A shortfall never blocks anything — a ticked box with 1 or 2 saves, the
// shortfall to 3 is painted red wherever the trailer is shown.

import {
  MIN_SECURING_COUNT,
  MIN_SECURING_COUNT_WHEN_CHECKED,
  securingShortfall,
  trailerSecuringShortfalls,
  type TrailerSecuringShortfall,
  type TrailerSecuringValues,
} from '@magguarantee/shared';

/** The row / card badge: the items below the target, or `null` (no badge). */
export interface SecuringBadgeModel {
  items: TrailerSecuringShortfall[];
  target: number;
}

export function securingBadgeModel(trailer: TrailerSecuringValues): SecuringBadgeModel | null {
  const items = trailerSecuringShortfalls(trailer);
  return items.length > 0 ? { items, target: MIN_SECURING_COUNT } : null;
}

/** The red «brakuje N do 3» after a «Tak (2 szt.)» value, or `null`. */
export function securingValueShortfall(
  flag: boolean | null | undefined,
  count: number | null | undefined,
): { missing: number; target: number } | null {
  const missing = securingShortfall(flag, count);
  return missing > 0 ? { missing, target: MIN_SECURING_COUNT } : null;
}

/**
 * Which localized message replaces the shared refine's technical one under a
 * ticked count (`beamsCount wymagany gdy beams=true` / `… musi być ≥1`):
 * `required` — nothing typed; `min` — a number below 1. `null` — anything
 * else (a fraction: the form shows the generic number error).
 */
export function securingCountProblem(value: unknown): 'required' | 'min' | null {
  if (value === undefined || value === null || value === '') return 'required';
  if (typeof value === 'number' && Number.isNaN(value)) return 'required';
  if (typeof value === 'number' && value < MIN_SECURING_COUNT_WHEN_CHECKED) return 'min';
  return null;
}

/**
 * The form's red hint under a ticked count of 1 or 2 — «Brakuje N do
 * wymaganych 3. Można zapisać…». `null` for an empty / invalid / full count
 * (an invalid one shows its error instead).
 */
export function securingFormHint(value: unknown): { missing: number; target: number } | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < MIN_SECURING_COUNT_WHEN_CHECKED) return null;
  return securingValueShortfall(true, value);
}
