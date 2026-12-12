// Phase 12 — Guarantee Watchdog client-side derivations (docs/14 §12.0).
//
// Pure helpers over `GuaranteeComplianceItem` that encode the single §12.0
// state→severity map so the banner, the board sections, and the fleet-column
// join all agree. No rendering here — just classification + ordering.

import type {
  GuaranteeComplianceItem,
  GuaranteeLateDelegation,
} from '@magguarantee/shared';

import { formatDayMonth } from '@/lib/format/week';

/** Watchdog-UI severity buckets (§12.0). `calm` = counting with ≥4 days room. */
export type WatchdogSeverity = 'violated' | 'dueSoon' | 'calm' | 'none';

/**
 * Map one live compliance row to its §12.0 severity.
 *   violated                          → 'violated' (red)
 *   counting & daysLeft ≤ 3           → 'dueSoon'  (amber)
 *   counting & daysLeft ≥ 4           → 'calm'     (muted)
 *   inactive / ok_active              → 'none'     (calm, not owed)
 */
export function watchdogSeverity(item: GuaranteeComplianceItem): WatchdogSeverity {
  if (item.state === 'violated') return 'violated';
  if (item.state === 'counting') {
    return item.daysLeft != null && item.daysLeft <= 3 ? 'dueSoon' : 'calm';
  }
  return 'none';
}

/** Is this vehicle *owed* a zgłoszenie (raises the carrier banner)? §12.2. */
export function isOwed(item: GuaranteeComplianceItem): boolean {
  const s = watchdogSeverity(item);
  return s === 'violated' || s === 'dueSoon';
}

/**
 * The four carrier-tab card groups (§12.3.2). Unlike `watchdogSeverity` (which
 * collapses `ok_active` and `inactive` both to `'none'`), the carrier tab SHOWS
 * `ok_active` as a calm-positive «W trasie» card and OMITS `inactive` — so this
 * splits the `'none'` bucket by live state. `null` = not shown on the tab.
 */
export type GuaranteeCardGroup = 'violated' | 'dueSoon' | 'watched' | 'okActive';

export function guaranteeCardGroup(
  item: GuaranteeComplianceItem,
): GuaranteeCardGroup | null {
  switch (watchdogSeverity(item)) {
    case 'violated':
      return 'violated';
    case 'dueSoon':
      return 'dueSoon';
    case 'calm':
      return 'watched';
    default:
      // 'none' → the good/absent states. ok_active is shown, inactive omitted.
      return item.state === 'ok_active' ? 'okActive' : null;
  }
}

/**
 * Severity-then-urgency comparator (§12.2 / §12.4): violated first (most
 * negative `daysLeft` on top), then dueSoon ascending by `daysLeft`. A `null`
 * `daysLeft` sorts last within its group (shouldn't happen for owed rows).
 */
export function compareByUrgency(
  a: GuaranteeComplianceItem,
  b: GuaranteeComplianceItem,
): number {
  const rank = (i: GuaranteeComplianceItem) =>
    i.state === 'violated' ? 0 : 1;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  const da = a.daysLeft ?? Number.POSITIVE_INFINITY;
  const db = b.daysLeft ?? Number.POSITIVE_INFINITY;
  return da - db;
}

/**
 * The carrier Porozumienie explainer — `guarantee.porozumienie.explainer.*`,
 * in display order (docs/14 §22.7: obligation, reminders, silence ✎, notice ✚,
 * gps ✚, autoCancel ✚, restart). `notice` takes `{hours}`.
 */
export const POROZUMIENIE_EXPLAINER_RULES = [
  'obligation',
  'reminders',
  'silence',
  'notice',
  'gps',
  'autoCancel',
  'restart',
] as const;

// ─── Reported wyjazd after the deadline (docs/33 §4.3, docs/14 §22.7) ────────
//
// `lateDelegation` is the vehicle's active `zgloszony` / `gotowy` wyjazd whose
// planned day lies past the deadline — it does NOT stop the counter (decision
// 7), so the row stays in its `daysLeft` group and gains the line «Zgłoszony
// wyjazd DD.MM — po terminie». The api sends it only on `counting` / `violated`
// rows; the web reads it as is and never compares the dates.

/**
 * `{date}` («DD.MM») of the «Zgłoszony wyjazd {date} — po terminie» line, or
 * `null` when the row has no such wyjazd. Board rows, the carrier Porozumienie
 * rows and the opiekun drill-down — not Kontrola A5 (docs/33 decision 29).
 */
export function lateDelegationLineDate(
  item: Pick<GuaranteeComplianceItem, 'lateDelegation'>,
): string | null {
  const late = item.lateDelegation;
  return late ? formatDayMonth(late.departureDate) : null;
}

/**
 * The carrier row's action (decision 25, U12):
 *   - `report`        — «Zgłoś wyjazd», a link to the new-wyjazd form with the
 *                       tractor preselected;
 *   - `reportEarlier` — «Zgłoś wcześniejszy», opens `<LateDelegationDialog>`:
 *                       a second report would hit the 409 «one active wyjazd
 *                       per tractor»;
 *   - `awaiting`      — the tractor «czeka na przypisanie» (`/fleet/my`
 *                       `awaitingAssignment`, docs/14 §7.9.22 C, stage A
 *                       2026-11-13): no wyjazd can be reported for it, so no
 *                       link into a form where it cannot be picked — the
 *                       badge «Czeka na przypisanie» stands in its place.
 *                       Wins over `reportEarlier` too: that dialog offers to
 *                       cancel the late wyjazd and report a new one, which
 *                       would then be refused.
 *   - `unavailable`   — the tractor «czeka na uzupełnienie danych w myfloat»
 *                       (`/fleet/my` `departureBlocked`, docs/14 §19.13.3,
 *                       docs/37 decision 7): the same dead end, the badge
 *                       `<RecordUnavailableBadge>` in its place. Wins over
 *                       `awaiting` (BR1 — one assignment would not free it)
 *                       and over `reportEarlier`.
 */
export type GuaranteeRowCta =
  | { kind: 'report'; href: string }
  | { kind: 'reportEarlier'; lateDelegation: GuaranteeLateDelegation }
  | { kind: 'awaiting' }
  | { kind: 'unavailable' };

export function newDelegationHref(vehicleId: string): string {
  return `/carrier/delegations/new?vehicleId=${encodeURIComponent(vehicleId)}`;
}

export function guaranteeRowCta(
  item: Pick<GuaranteeComplianceItem, 'vehicleId' | 'lateDelegation'>,
  opts: { awaitingAssignment?: boolean; departureBlocked?: boolean } = {},
): GuaranteeRowCta {
  if (opts.departureBlocked) return { kind: 'unavailable' };
  if (opts.awaitingAssignment) return { kind: 'awaiting' };
  return item.lateDelegation
    ? { kind: 'reportEarlier', lateDelegation: item.lateDelegation }
    : { kind: 'report', href: newDelegationHref(item.vehicleId) };
}

/**
 * What `<LateDelegationDialog>` offers: a `zgloszony` wyjazd can be cancelled
 * by the carrier («Anuluj i zgłoś nowy»); a `gotowy` one («Załadowany») cannot
 * — «skontaktuj się z opiekunem».
 */
export function lateDelegationDialogMode(
  late: Pick<GuaranteeLateDelegation, 'status'>,
): 'cancellable' | 'loaded' {
  return late.status === 'zgloszony' ? 'cancellable' : 'loaded';
}
