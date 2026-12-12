/**
 * Guarantee Watchdog mails (#17 carrier reminder, #18 opiekun digest) — the
 * line for a vehicle whose declared wyjazd is planned AFTER the deadline, so it
 * does not stop the counter (docs/33 §4.3, decision 7). Same words as the
 * board / Porozumienie row (docs/14 §22.7, web `guarantee.lateDelegation.line`),
 * one helper for HTML and plain text (docs/22 §7.2 discipline).
 *
 * `label` is «DD.MM» — the planned Warsaw day of the wyjazd.
 */
export function lateDelegationLine(label: string): string {
  return `Zgłoszony wyjazd ${label} — po terminie`;
}
