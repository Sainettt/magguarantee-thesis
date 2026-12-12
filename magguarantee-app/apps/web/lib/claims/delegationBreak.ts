// docs/33 §4.4 / decision 8, 14 · docs/14 §22.6 (stage 5b) — «Przerwa przed
// wyjazdem» inside the ClaimModal's «Powiązany wyjazd» row.
//
// Source — `ClaimDto.delegationBreak`, staff-only (admin / pracownik, the
// `boardIdleDays` gate): the api computes every number and both «past the
// deadline» flags from the trip's `w_trasie` snapshots, the web only renders
// them (docs/33 §6). Absent / `null` (no snapshot, no linked trip, a role the
// api does not send it to) → no block at all.
//
// The amber box appears only when a deadline was missed, with ONE of two
// sentences:
//   - the PLANNED day is past the deadline → «Wyjazd zgłoszony po terminie
//     przerwy» (the break itself was exceeded; also when both are late —
//     the actual day can never be earlier than the planned one);
//   - planned in time, the ACTUAL day past it → «Wyjazd zgłoszony w terminie,
//     ale faktycznie ruszył po terminie przerwy» (docs/33 decision 14 — not a
//     watchdog violation, the people in charge decide).
// Informational only: nothing here gates the decision (decision 8).
//
// Pure, framework-free, unit-tested (`delegationBreak.test.ts`).

import type { ClaimDelegationBreak } from '@magguarantee/shared';

import { formatDayMonthYear } from '@/lib/format/week';

/** Which sentence the amber box uses; `null` = both days in time, no box. */
export type DelegationBreakWarning = 'planLate' | 'actualLate';

export function delegationBreakWarning(
  b: Pick<ClaimDelegationBreak, 'plannedPastDeadline' | 'actualPastDeadline'>,
): DelegationBreakWarning | null {
  if (b.plannedPastDeadline) return 'planLate';
  if (b.actualPastDeadline) return 'actualLate';
  return null;
}

export interface DelegationBreakRow {
  kind: 'planned' | 'actual';
  /** Polish working days after the anchor up to that departure day. */
  days: number;
  /** The departure day, «DD.MM.YYYY». */
  date: string;
  /** Past the deadline — the figure is emphasised (`text-warning-dark`). */
  late: boolean;
}

export interface DelegationBreakView {
  limit: number;
  /** The anchor day («licząc od»), «DD.MM.YYYY». */
  since: string;
  rows: [DelegationBreakRow, DelegationBreakRow];
  warning: { kind: DelegationBreakWarning; deadline: string } | null;
}

/**
 * Everything the block renders, or `null` to render nothing. The «late»
 * emphasis follows the api's flags (decision 28 — a working day after the
 * deadline), not a web-side `days > limit` comparison.
 */
export function delegationBreakView(
  b: ClaimDelegationBreak | null | undefined,
): DelegationBreakView | null {
  if (!b) return null;
  const warning = delegationBreakWarning(b);
  return {
    limit: b.limitWorkingDays,
    since: formatDayMonthYear(b.anchorDate),
    rows: [
      {
        kind: 'planned',
        days: b.plannedWorkingDays,
        date: formatDayMonthYear(b.plannedDepartureDate),
        late: b.plannedPastDeadline,
      },
      {
        kind: 'actual',
        days: b.actualWorkingDays,
        date: formatDayMonthYear(b.actualDepartureDate),
        late: b.actualPastDeadline,
      },
    ],
    warning: warning
      ? { kind: warning, deadline: formatDayMonthYear(b.deadlineDate) }
      : null,
  };
}
