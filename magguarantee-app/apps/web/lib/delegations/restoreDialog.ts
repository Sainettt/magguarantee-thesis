// docs/14 §22.3 (docs/33 §4.2) — the pure parts of the «Przywróć» dialog.
// Framework-free (`restoreDialog.test.ts`).

import type { VehicleAssignmentGap } from '@magguarantee/shared';

import type { RestoreDelegationErrorKind } from '@/lib/api/problemCode';

function localDayKey(date: Date): number {
  return date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * The conditional line «Zgłoszony dzień wyjazdu ({date}) już minął.»: the
 * calendar day of the instant `iso` (`Delegation.departureAt`, true UTC) lies
 * before today's — both read in the viewer's time zone, the same one the
 * dialog prints the date in (`formatDateFull`). Same day → `false`; an
 * unparsable value → `false` (the line is simply left out).
 */
export function isCalendarDayPast(iso: string, now: Date): boolean {
  const day = new Date(iso);
  if (Number.isNaN(day.getTime())) return false;
  return localDayKey(day) < localDayKey(now);
}

/**
 * The in-dialog text (`carrier.delegations.restore.*`) of each restore refusal
 * (`restoreDelegationErrorKind`, lib/api/problemCode.ts). Every text takes
 * `{vehicle}` (`formatVehicleLabel`); `errorAwaiting` also `{missing}`
 * ({@link restoreMissingSelect}).
 */
export const RESTORE_ERROR_MESSAGE_KEY = {
  active: 'errorActive',
  vehicleInactive: 'errorVehicle',
  awaitingAssignment: 'errorAwaiting',
  stale: 'errorStale',
} as const satisfies Record<RestoreDelegationErrorKind, string>;

/** The ICU `select` value of `errorAwaiting` — `unknown` when the api did not say. */
export type RestoreMissingSelect = 'planner' | 'team' | 'both' | 'unknown';

/**
 * Stage A (2026-11-13) — which branch of «ciągnik nie ma {planisty / zespołu
 * / planisty ani zespołu}» the admin reads, from `extensions.missing`
 * (`restoreAssignmentGaps`). Staff only — the carrier is never told.
 */
export function restoreMissingSelect(
  gaps: readonly VehicleAssignmentGap[],
): RestoreMissingSelect {
  const planner = gaps.includes('planner');
  const team = gaps.includes('team');
  if (planner && team) return 'both';
  if (planner) return 'planner';
  if (team) return 'team';
  return 'unknown';
}
