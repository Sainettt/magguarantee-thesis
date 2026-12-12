// The break before a departure, read off a wyjazd's `w_trasie` snapshots
// (docs/33 §4.4, decisions 8, 14, 22, 28). ONE derivation for:
//   - `DelegationDto.pastBreakDeadline` / `plannedPastBreakDeadline` — the
//     «Po terminie przerwy» chip and the card text (docs/14 §22.1–22.2);
//   - `ClaimDto.delegationBreak` — the staff ClaimModal note (docs/14 §22.6).
//
// Date conventions (docs/19 #16, docs/33 §6): the snapshots are `@db.Date`
// (UTC midnight); `departureAt` is a TRUE-UTC instant → its Warsaw day
// (`startOfBusinessDayUtc`); `actualDepartureAt` is a Warsaw WALL-CLOCK labelled
// UTC → its raw date part (`startOfWallClockDayUtc`). The working-day math is
// the shared `delegation-time-rules.ts` (zone-independent).
//
// Pure TypeScript, no IO, no clock.

import {
  breakWorkingDays,
  isPastBreakDeadline,
  startOfBusinessDayUtc,
  startOfWallClockDayUtc,
} from '@magguarantee/shared';

/** The wyjazd fields the break reads. */
export interface DelegationBreakInput {
  /** `Delegation.breakAnchorAt` (`@db.Date`) — snapshot, or `null`. */
  breakAnchorAt: Date | null;
  /** `Delegation.breakDeadlineAt` (`@db.Date`) — snapshot, or `null`. */
  breakDeadlineAt: Date | null;
  /** `Delegation.departureAt` — the PLANNED departure, true UTC. */
  departureAt: Date;
  /** `Delegation.actualDepartureAt` — wall-clock labelled UTC, or `null`. */
  actualDepartureAt: Date | null;
}

/** Every DAY is UTC midnight of its business date. */
export interface DelegationBreakFacts {
  anchorDay: Date;
  deadlineDay: Date;
  plannedDepartureDay: Date;
  /** `null` while the wyjazd has no actual departure. */
  actualDepartureDay: Date | null;
  /** Polish working days in (anchor, planned day]. */
  plannedWorkingDays: number;
  /** Polish working days in (anchor, actual day]; `null` without one. */
  actualWorkingDays: number | null;
  /**
   * Working days from anchor to deadline = the env
   * `GUARANTEE_DEADLINE_WORKING_DAYS` in force at the snapshot. Read off the
   * snapshots (not the env now) so it can never disagree with `deadlineDay`.
   */
  limitWorkingDays: number;
  /** A working day lies after the deadline up to the planned day (decision 28). */
  plannedPastDeadline: boolean;
  /** The same for the actual day; `null` without one. */
  actualPastDeadline: boolean | null;
}

/**
 * The break facts of a wyjazd, or `null` when it carries no break snapshots
 * (no anchor at `w_trasie`, not yet `w_trasie`, or departed before docs/33).
 */
export function delegationBreakFacts(
  input: DelegationBreakInput,
): DelegationBreakFacts | null {
  const { breakAnchorAt: anchorDay, breakDeadlineAt: deadlineDay } = input;
  if (!anchorDay || !deadlineDay) return null;
  const plannedDepartureDay = startOfBusinessDayUtc(input.departureAt);
  const actualDepartureDay = input.actualDepartureAt
    ? startOfWallClockDayUtc(input.actualDepartureAt)
    : null;
  return {
    anchorDay,
    deadlineDay,
    plannedDepartureDay,
    actualDepartureDay,
    plannedWorkingDays: breakWorkingDays(anchorDay, plannedDepartureDay),
    actualWorkingDays:
      actualDepartureDay === null ? null : breakWorkingDays(anchorDay, actualDepartureDay),
    limitWorkingDays: breakWorkingDays(anchorDay, deadlineDay),
    plannedPastDeadline: isPastBreakDeadline(plannedDepartureDay, deadlineDay),
    actualPastDeadline:
      actualDepartureDay === null ? null : isPastBreakDeadline(actualDepartureDay, deadlineDay),
  };
}
