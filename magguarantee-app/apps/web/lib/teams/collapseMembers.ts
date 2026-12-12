// Roster collapse of <TeamMembers collapseAfter> (docs/14 §7.9.14, T1).
//
// With `collapseAfter = n` a roster longer than `n + 1` shows its first `n`
// members and a «+{hidden} więcej» toggle; a roster of `n + 1` or fewer shows
// everyone. Hiding a single member behind a «+1» button saves no space, so the
// toggle never reads «+1» — in the «Zespoły» table (`n = 5`) six people show in
// full, seven show as five and «+2 więcej».

export interface CollapsedMembers<T> {
  /** The members drawn while the roster is collapsed. */
  visible: readonly T[];
  /** How many stay behind the toggle; `0` — no toggle at all. */
  hiddenCount: number;
}

/**
 * Splits `members` for the collapsed view. `collapseAfter` undefined, not a
 * finite number, or below 1 → no collapse. The host's order is kept.
 */
export function collapseMembers<T>(
  members: readonly T[],
  collapseAfter: number | undefined,
): CollapsedMembers<T> {
  if (collapseAfter === undefined || !Number.isFinite(collapseAfter)) {
    return { visible: members, hiddenCount: 0 };
  }
  const n = Math.floor(collapseAfter);
  if (n < 1 || members.length <= n + 1) {
    return { visible: members, hiddenCount: 0 };
  }
  return { visible: members.slice(0, n), hiddenCount: members.length - n };
}
