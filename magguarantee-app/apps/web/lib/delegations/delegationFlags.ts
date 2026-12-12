// docs/33 stage 5a / docs/14 §22.1–§22.3 — the pure rules behind the wyjazd
// labels: the «Anulowany automatycznie» badge variant, the outline chips
// (`<DelegationFlags>`), the «Gwarancja i terminy» card block, the «Historia
// statusu» steps and the admin «Przywróć» action.
//
// Every decision reads ready-made DTO fields (`lateNotice`, `hasGpsAtDeparture`,
// `pastBreakDeadline`, …) — the web never compares the dates itself (docs/33
// §6, docs/14 §22.11). Framework-free so the visibility rules per audience are
// unit-tested (`delegationFlags.test.ts`; vitest here is node-only).
//
// Audience (docs/14 U6, docs/33 decision 17): `'carrier'` is the DEFAULT
// everywhere, so «Po terminie przerwy» and the GPS device number can only
// appear where an internal screen asks for them explicitly.
//
// docs/42 stage 3 (docs/14 §27.6) — «Powrót opóźniony» (`returnOverdue`) is
// the one chip that goes the other way: CARRIER ONLY, and only when the
// carrier audience is passed EXPLICITLY. The api sends the flag to every role
// and the internal panels must not change by a pixel (§27 Scope), so an
// omitted audience (the default of the shared tables and the card) keeps the
// carrier rules above but never shows this chip.

import type { DelegationDto, DelegationStatus } from '@magguarantee/shared';

/** Who reads the labels: the carrier panel or an internal role (§22.1). */
export type DelegationFlagsAudience = 'carrier' | 'internal';

/**
 * The outline chips, in their display order (§22.1). The carrier list: «Powrót
 * opóźniony» → «< 48 h» → «Bez GPS» → «Przywrócony»; internal lists: «< 48 h»
 * → «Bez GPS» → «Po terminie przerwy» → «Przywrócony».
 */
export type DelegationFlagKind = 'returnOverdue' | 'lateNotice' | 'noGps' | 'pastBreak' | 'restored';

/** Rows of the «Gwarancja i terminy» card block, in their display order (§22.2). */
export type GuaranteeNoticeKind =
  | 'autoCancelled'
  | 'restored'
  | 'lateNotice'
  | 'noGps'
  | 'pastBreak';

/** The DTO fields these rules read — kept narrow so tests stay small. */
export type DelegationTimeFacts = Pick<
  DelegationDto,
  | 'status'
  | 'cancelReason'
  | 'restoredAt'
  | 'lateNotice'
  | 'hasGpsAtDeparture'
  | 'gpsDeviceNumberAtDeparture'
  | 'pastBreakDeadline'
  | 'plannedPastBreakDeadline'
> &
  Partial<Pick<DelegationDto, 'returnOverdue'>>;

const HOUR_MS = 60 * 60 * 1000;

/** The wyjazd actually left (`w_trasie` / `zjechal`) — GPS and break facts exist only then. */
export function hasDeparted(status: DelegationStatus): boolean {
  return status === 'w_trasie' || status === 'zjechal';
}

/** «Anulowany automatycznie» — the U1 variant of the `anulowany` badge. */
export function isAutoCancelled(
  d: Pick<DelegationDto, 'status' | 'cancelReason'>,
): boolean {
  return d.status === 'anulowany' && d.cancelReason === 'auto_stale';
}

/**
 * Only an auto-cancelled, never-restored wyjazd can be restored (docs/33 §4.2;
 * the api re-checks and answers 422 `DELEGATION_NOT_RESTORABLE` otherwise).
 */
export function isRestorableAutoCancel(
  d: Pick<DelegationDto, 'status' | 'cancelReason' | 'restoredAt'>,
): boolean {
  return isAutoCancelled(d) && d.restoredAt == null;
}

/**
 * «Przywróć» in the card footer (U8): the viewer holds `delegations.restore`
 * (admin) and the wyjazd is restorable. Never in a table row.
 */
export function showRestoreAction(
  d: Pick<DelegationDto, 'status' | 'cancelReason' | 'restoredAt'>,
  canRestore: boolean,
): boolean {
  return canRestore && isRestorableAutoCancel(d);
}

function lateNoticeApplies(d: DelegationTimeFacts): boolean {
  return d.lateNotice && d.status !== 'anulowany';
}

function noGpsApplies(d: DelegationTimeFacts): boolean {
  // `hasGpsAtDeparture` is always false before `w_trasie` — read with the status.
  return hasDeparted(d.status) && !d.hasGpsAtDeparture;
}

function pastBreakApplies(
  d: DelegationTimeFacts,
  audience: DelegationFlagsAudience | undefined,
): boolean {
  // Internal only (decision 17). The api also sends `null` to the carrier, so
  // this is the second of two layers.
  return (
    audience === 'internal' &&
    hasDeparted(d.status) &&
    d.pastBreakDeadline === true
  );
}

function returnOverdueApplies(
  d: DelegationTimeFacts,
  audience: DelegationFlagsAudience | undefined,
): boolean {
  // The api decides (P5a: still `w_trasie` the Warsaw day after
  // `plannedReturnAt`); the web never compares the dates. Read with the
  // status anyway — the flag means nothing once the trip is back.
  return audience === 'carrier' && d.status === 'w_trasie' && d.returnOverdue === true;
}

/**
 * The chips after the status badge (§22.1): «< 48 h» → «Bez GPS» → «Po terminie
 * przerwy» → «Przywrócony»; for an EXPLICIT `'carrier'` audience «Powrót
 * opóźniony» goes first (§27.6). None on `anulowany` (U5) — only the badge.
 * «Przywrócony» only while `zgloszony` (U4).
 *
 * `audience` omitted = the carrier rules without the carrier-only chip.
 */
export function delegationFlagKinds(
  d: DelegationTimeFacts,
  audience?: DelegationFlagsAudience,
): DelegationFlagKind[] {
  if (d.status === 'anulowany') return [];
  const kinds: DelegationFlagKind[] = [];
  if (returnOverdueApplies(d, audience)) kinds.push('returnOverdue');
  if (lateNoticeApplies(d)) kinds.push('lateNotice');
  if (noGpsApplies(d)) kinds.push('noGps');
  if (pastBreakApplies(d, audience)) kinds.push('pastBreak');
  if (d.restoredAt != null && d.status === 'zgloszony') kinds.push('restored');
  return kinds;
}

/**
 * The rows of the «Gwarancja i terminy» block (§22.2). The block is drawn only
 * when this is non-empty. «Przywrócony» shows on any status (history), the
 * chip-backed rows follow their chip's condition.
 */
export function guaranteeNoticeKinds(
  d: DelegationTimeFacts,
  audience: DelegationFlagsAudience = 'carrier',
): GuaranteeNoticeKind[] {
  const kinds: GuaranteeNoticeKind[] = [];
  if (isAutoCancelled(d)) kinds.push('autoCancelled');
  if (d.restoredAt != null) kinds.push('restored');
  if (lateNoticeApplies(d)) kinds.push('lateNotice');
  if (noGpsApplies(d)) kinds.push('noGps');
  if (pastBreakApplies(d, audience)) kinds.push('pastBreak');
  return kinds;
}

/**
 * The second line under «Anulowany automatycznie» in the card: the carrier is
 * pointed at the opiekun, an admin who can restore gets the restore hint,
 * every other internal reader gets none.
 */
export function autoCancelHint(
  d: Pick<DelegationDto, 'status' | 'cancelReason' | 'restoredAt'>,
  audience: DelegationFlagsAudience,
  canRestore: boolean,
): 'carrier' | 'admin' | null {
  if (!isAutoCancelled(d)) return null;
  if (audience === 'carrier') return 'carrier';
  return showRestoreAction(d, canRestore) ? 'admin' : null;
}

/** Which «Po terminie przerwy» sentence the card uses (§22.2). */
export function pastBreakNoticeVariant(
  d: Pick<DelegationDto, 'plannedPastBreakDeadline'>,
): 'planLate' | 'planOk' {
  return d.plannedPastBreakDeadline === true ? 'planLate' : 'planOk';
}

/**
 * The «GPS {number}» line of the card's vehicle strip — internal readers only,
 * and only when the departure snapshot holds a device (§22.2 Block B).
 */
export function gpsStripNumber(
  d: Pick<DelegationDto, 'gpsDeviceNumberAtDeparture'>,
  audience: DelegationFlagsAudience,
): string | null {
  if (audience !== 'internal') return null;
  const number = d.gpsDeviceNumberAtDeparture?.trim();
  return number ? number : null;
}

/**
 * `{notice}` of the «< 48 h» texts — whole hours between the report and the
 * planned departure, floored, never negative (both fields are true UTC,
 * docs/19 #16).
 */
export function noticeHoursOf(
  d: Pick<DelegationDto, 'departureAt' | 'reportedAt'>,
): number {
  const diff = Date.parse(d.departureAt) - Date.parse(d.reportedAt);
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.floor(diff / HOUR_MS);
}

// ─── «Historia statusu» (§22.2, U13) ──────────────────────

export type DelegationHistoryStepKind =
  | 'registered'
  | 'readied'
  | 'confirmedInTransit'
  | 'cancelledAuto'
  | 'cancelledManual'
  | 'restored';

/** Dot colour of a step: lifecycle done, cancel, restore, not yet reached. */
export type DelegationHistoryTone = 'success' | 'danger' | 'info' | 'pending';

type UserMini = { name: string | null; login: string };

export interface DelegationHistoryStep {
  kind: DelegationHistoryStepKind;
  /** When it happened (true UTC); `null` = not reached yet. */
  at: string | null;
  /** Who did it; `'system'` for the auto-cancel cron; `null` = unknown. */
  actor: UserMini | 'system' | null;
  tone: DelegationHistoryTone;
}

export type DelegationHistoryFacts = Pick<
  DelegationDto,
  | 'status'
  | 'reportedAt'
  | 'reportedBy'
  | 'readyAt'
  | 'readyBy'
  | 'verifiedAt'
  | 'verifiedBy'
  | 'cancelReason'
  | 'cancelledAt'
  | 'cancelledBy'
  | 'restoredAt'
  | 'restoredBy'
>;

/**
 * Every event that happened, by time, then the lifecycle steps not reached yet
 * (§22.2). A cancelled wyjazd shows no pending steps (U13) — they will not come.
 * A restored wyjazd keeps its cancel step: `cancelledAt` stays as history
 * (decision 18) — «Zgłoszony → Anulowany automatycznie → Przywrócony → …».
 */
export function delegationHistorySteps(
  d: DelegationHistoryFacts,
): DelegationHistoryStep[] {
  const lifecycle: DelegationHistoryStep[] = [
    { kind: 'registered', at: d.reportedAt, actor: d.reportedBy, tone: 'success' },
    { kind: 'readied', at: d.readyAt, actor: d.readyBy, tone: 'success' },
    {
      kind: 'confirmedInTransit',
      at: d.verifiedAt,
      actor: d.verifiedBy,
      tone: 'success',
    },
  ];

  const events: DelegationHistoryStep[] = lifecycle.filter((s) => s.at != null);
  if (d.cancelledAt != null) {
    const auto = d.cancelReason === 'auto_stale';
    events.push({
      kind: auto ? 'cancelledAuto' : 'cancelledManual',
      at: d.cancelledAt,
      actor: auto ? 'system' : d.cancelledBy,
      tone: 'danger',
    });
  }
  if (d.restoredAt != null) {
    events.push({
      kind: 'restored',
      at: d.restoredAt,
      actor: d.restoredBy,
      tone: 'info',
    });
  }

  // Stable by time: equal stamps keep the lifecycle order above.
  const done = events
    .map((step, index) => ({ step, index, t: Date.parse(step.at as string) }))
    .sort((a, b) => (a.t === b.t || Number.isNaN(a.t - b.t) ? a.index - b.index : a.t - b.t))
    .map(({ step }) => step);

  const pending =
    d.status === 'anulowany'
      ? []
      : lifecycle
          .filter((s) => s.at == null)
          .map((s) => ({ ...s, actor: null, tone: 'pending' as const }));

  return [...done, ...pending];
}
