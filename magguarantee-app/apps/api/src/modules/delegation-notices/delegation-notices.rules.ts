// Recipients and wording inputs of the docs/33 wyjazd notices — the
// auto-cancel digest (§4.1) and the «Przywróć» notice (§4.2). Pure TypeScript:
// the service loads the mailboxes, these functions decide who gets which mail.
//
// Recipients (docs/33 decision 4, §4.2):
//   - the carrier — its LOGIN mailbox (`Carrier.user.email`, never
//     `ordersEmail`; same resolution as the watchdog and `delegation-announced`);
//   - the carrier's opiekun (`Carrier.opiekunId → User`);
//   - the wyjazd's planista — the snapshot `Delegation.plannerId` (docs/29 R5;
//     after a restore it is the vehicle's current planista).
// A missing, soft-deleted or inactive recipient, a planista whose role is no
// longer `planista`, and an implausible address are skipped (logged by the
// service), never thrown. One mail per recipient: wyjazdy are grouped by user,
// so a person who is both the opiekun and the planista gets ONE internal mail.

import type { Role } from '@magguarantee/shared';

import type { DelegationNoticeAudience } from '../mail/templates/_delegation-trip';

/** A user that may receive a notice, as far as the rules need it. */
export interface NoticeMailbox {
  userId: string;
  email: string;
  /** Greeting name — `User.name` → login. */
  name: string;
  role: Role;
  active: boolean;
}

/** The ids a wyjazd contributes to recipient resolution. */
export interface NoticeTripRef {
  delegationId: string;
  carrierId: string;
  /** `Delegation.plannerId` — `null` when the wyjazd has no planista. */
  plannerId: string | null;
}

/**
 * A live (not soft-deleted) carrier as the notices see it: its login mailbox
 * (`null` when the login user is soft-deleted) and its opiekun.
 */
export interface NoticeCarrier {
  mailbox: NoticeMailbox | null;
  /** `Carrier.opiekunId`. */
  opiekunId: string;
}

/** Which role of the wyjazd a recipient was resolved for. */
export type NoticeRecipientKind = 'carrier' | 'opiekun' | 'planista';

/** Why a recipient gets no mail. */
export type NoticeSkipReason =
  | 'no_planista'
  | 'missing_or_deleted'
  | 'inactive'
  | 'not_planista'
  | 'implausible_email';

/** One mail to send: who, in which variant, about which wyjazdy. */
export interface NoticeGroup<T extends NoticeTripRef> {
  audience: DelegationNoticeAudience;
  mailbox: NoticeMailbox;
  /** Deduplicated by `delegationId`, in input order. */
  trips: T[];
}

/** One recipient that was skipped, with the wyjazdy it would have covered. */
export interface NoticeSkip {
  kind: NoticeRecipientKind;
  recipientId: string | null;
  reason: NoticeSkipReason;
  delegationIds: string[];
}

export interface NoticeRecipients<T extends NoticeTripRef> {
  groups: NoticeGroup<T>[];
  skips: NoticeSkip[];
}

/** Cheap shape check of a stored mailbox (same as the other digests). */
export function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email);
}

/**
 * `null` when the mailbox can be mailed, else why not. `requiredRole` — the
 * planista must still hold the `planista` role (the low-km digest's rule).
 */
export function mailboxSkipReason(
  mailbox: NoticeMailbox | undefined,
  requiredRole?: Role,
): NoticeSkipReason | null {
  if (!mailbox) return 'missing_or_deleted';
  if (!mailbox.active) return 'inactive';
  if (requiredRole && mailbox.role !== requiredRole) return 'not_planista';
  if (!isPlausibleEmail(mailbox.email)) return 'implausible_email';
  return null;
}

/** Every user id the recipients of these wyjazdy can be (opiekunowie + planiści). */
export function noticeUserIds(
  trips: readonly NoticeTripRef[],
  carriers: ReadonlyMap<string, NoticeCarrier>,
): string[] {
  const ids = new Set<string>();
  for (const trip of trips) {
    const opiekunId = carriers.get(trip.carrierId)?.opiekunId;
    if (opiekunId) ids.add(opiekunId);
    if (trip.plannerId) ids.add(trip.plannerId);
  }
  return [...ids];
}

/**
 * Groups wyjazdy by recipient. `carriers` is keyed by `Carrier.id` (login
 * mailbox + opiekun; a soft-deleted carrier is absent — then neither the
 * carrier nor its opiekun can be resolved), `users` by `User.id` (opiekunowie
 * and planiści, not soft-deleted). Groups come out in first-seen order: per
 * wyjazd carrier → opiekun → planista.
 */
export function groupNoticeRecipients<T extends NoticeTripRef>(
  trips: readonly T[],
  carriers: ReadonlyMap<string, NoticeCarrier>,
  users: ReadonlyMap<string, NoticeMailbox>,
): NoticeRecipients<T> {
  const groups = new Map<string, NoticeGroup<T>>();
  const skips = new Map<string, NoticeSkip>();

  const add = (audience: DelegationNoticeAudience, mailbox: NoticeMailbox, trip: T): void => {
    const key = `${audience}:${mailbox.userId}`;
    const group = groups.get(key) ?? { audience, mailbox, trips: [] };
    if (!group.trips.some((t) => t.delegationId === trip.delegationId)) group.trips.push(trip);
    groups.set(key, group);
  };
  const skip = (
    kind: NoticeRecipientKind,
    recipientId: string | null,
    reason: NoticeSkipReason,
    trip: T,
  ): void => {
    const key = `${kind}:${recipientId ?? '-'}:${reason}`;
    const entry = skips.get(key) ?? { kind, recipientId, reason, delegationIds: [] };
    if (!entry.delegationIds.includes(trip.delegationId)) entry.delegationIds.push(trip.delegationId);
    skips.set(key, entry);
  };
  const resolve = (
    kind: NoticeRecipientKind,
    audience: DelegationNoticeAudience,
    id: string | null,
    mailbox: NoticeMailbox | undefined,
    trip: T,
    requiredRole?: Role,
  ): void => {
    if (id === null) {
      skip(kind, null, kind === 'planista' ? 'no_planista' : 'missing_or_deleted', trip);
      return;
    }
    const reason = mailboxSkipReason(mailbox, requiredRole);
    if (reason !== null || !mailbox) skip(kind, id, reason ?? 'missing_or_deleted', trip);
    else add(audience, mailbox, trip);
  };

  for (const trip of trips) {
    const carrier = carriers.get(trip.carrierId);
    resolve('carrier', 'carrier', trip.carrierId, carrier?.mailbox ?? undefined, trip);
    const opiekunId = carrier?.opiekunId ?? null;
    resolve('opiekun', 'internal', opiekunId, opiekunId ? users.get(opiekunId) : undefined, trip);
    const plannerId = trip.plannerId;
    resolve('planista', 'internal', plannerId, plannerId ? users.get(plannerId) : undefined, trip, 'planista');
  }
  return { groups: [...groups.values()], skips: [...skips.values()] };
}

/** The carrier's trip list (docs/14 §22.8). */
export const CARRIER_DELEGATIONS_PATH = '/carrier/delegations';

/**
 * The trip list of each internal role in the web app — the internal notice's
 * CTA. A role without a list (pracownik) gets no CTA.
 */
const INTERNAL_DELEGATIONS_PATH: Readonly<Partial<Record<Role, string>>> = {
  admin: '/employee/delegations',
  opiekun: '/employee/opieka/delegations',
  // The «Delegacje» tab of the planista / dyspozytor panel (`FleetPanel`).
  planista: '/planista',
  dyspozytor: '/dyspozytor',
  eksport: '/eksport/delegations',
  weryfikator: '/weryfikator/delegations',
};

/** Path of the recipient's trip list, or `null` (no CTA). */
export function noticeListPath(audience: DelegationNoticeAudience, role: Role): string | null {
  if (audience === 'carrier') return CARRIER_DELEGATIONS_PATH;
  return INTERNAL_DELEGATIONS_PATH[role] ?? null;
}

const WARSAW_DAY = new Intl.DateTimeFormat('pl-PL', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Warsaw',
});

const WARSAW_DAY_TIME = new Intl.DateTimeFormat('pl-PL', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Warsaw',
});

/** «dd.MM.yyyy» — the Warsaw day of a TRUE UTC instant (docs/19 #16). */
export function formatNoticeDay(instant: Date): string {
  return WARSAW_DAY.format(instant);
}

/**
 * The planned departure as the delegation mails print it — «dd.MM.yyyy HH:mm ·
 * PL 00-001», Europe/Warsaw (`departureAt` is a true UTC instant; same format
 * as `delegation-announced`).
 */
export function formatNoticeDeparture(departureAt: Date, country: string, postalCode: string): string {
  return `${WARSAW_DAY_TIME.format(departureAt)} · ${country} ${postalCode}`;
}
