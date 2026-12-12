// Web Push texts and payloads (docs/35 decisions 18, 22, 35).
//
// The server renders every notification in the language the subscription was
// made in (`PushSubscription.locale`); the service worker only shows what it
// gets. Pure functions — no Nest, no Prisma — so the texts are unit-tested
// directly.
//
// Personal data: the vehicle label (the plate) and the carrier name, nothing
// else (decision 18). Payloads travel encrypted through the browsers' push
// services, but the rule holds anyway.

import { createHash } from 'node:crypto';

import {
  BUSINESS_TZ,
  DEFAULT_LOCALE,
  isSupportedLocale,
  vehicleLabelParts,
  type PushNotificationPayload,
  type Role,
  type SupportedLocale,
} from '@magguarantee/shared';

import { PUSH_TEST_TAG, PUSH_TEST_URL_BY_ROLE, type PushDelegationEvent } from './push.constants';

/** Every text of a push, per language. A test pins that each locale has every key. */
export interface PushTexts {
  /** Title of the eksport push — a new `zgloszony` wyjazd. */
  announcedTitle: string;
  /** Title of the weryfikator push — a wyjazd turned `gotowy`. */
  readyTitle: string;
  /** The word before the planned departure in the body (`… · plan 14.11 08:30`). */
  planned: string;
  /** «Wyślij test» (decision 22). */
  testTitle: string;
  testBody: string;
}

export const PUSH_TEXTS: Readonly<Record<SupportedLocale, PushTexts>> = {
  pl: {
    announcedTitle: 'Nowy wyjazd do akceptacji',
    readyTitle: 'Wyjazd gotowy — oznacz W trasie',
    planned: 'plan',
    testTitle: 'Powiadomienia działają',
    testBody: 'To jest powiadomienie testowe MAGGuarantee.',
  },
  en: {
    announcedTitle: 'New trip awaiting approval',
    readyTitle: 'Trip ready — mark In transit',
    planned: 'plan',
    testTitle: 'Notifications work',
    testBody: 'This is a MAGGuarantee test notification.',
  },
};

/** Separator of the body segments — the « · » the UI and the mails use. */
const BODY_SEPARATOR = ' · ';
/** Placeholder for a segment whose source is gone (never expected for a live wyjazd). */
const MISSING = '—';

/** Texts of a stored locale; an unknown value (no DB CHECK) falls back to `pl`. */
export function pushTextsFor(locale: string): PushTexts {
  return PUSH_TEXTS[isSupportedLocale(locale) ? locale : DEFAULT_LOCALE];
}

/** What a wyjazd push is built from — the fan-out's fresh read of the row. */
export interface PushDelegationView {
  id: string;
  departureAt: Date;
  vehicle: { plateNumber: string; sideNumber: string | null } | null;
  /** The carrier's login user — `name ?? login`, as the boards show it. */
  carrier: { name: string | null; login: string } | null;
}

/** Board that opens the wyjazd card for each event (decision 35; `?open=` — web stage 6). */
const BOARD_PATH: Readonly<Record<PushDelegationEvent, string>> = {
  announced: '/eksport/delegations',
  ready: '/weryfikator/delegations',
};

/**
 * The payload of a wyjazd push in `locale`:
 * - title — decision 18;
 * - body — `<numer rej.> · <przewoźnik> · plan DD.MM HH:mm`, the time in
 *   Warsaw. The label is `vehicleLabelParts(...).primary` — the plate alone,
 *   no side number (2026-11-19: plate first everywhere; a push stays short);
 * - url — the board with `?open={id}`;
 * - tag — `delegation-{id}`: a second push for the same wyjazd replaces the
 *   first notification (decision 15).
 */
export function buildDelegationPush(
  event: PushDelegationEvent,
  delegation: PushDelegationView,
  locale: string,
): PushNotificationPayload {
  const texts = pushTextsFor(locale);
  const label = delegation.vehicle ? vehicleLabelParts(delegation.vehicle).primary : MISSING;
  const carrier = delegation.carrier ? (delegation.carrier.name ?? delegation.carrier.login) : MISSING;
  const planned = `${texts.planned} ${formatPlannedDeparture(delegation.departureAt)}`;
  return {
    title: event === 'announced' ? texts.announcedTitle : texts.readyTitle,
    body: [label, carrier, planned].join(BODY_SEPARATOR),
    url: `${BOARD_PATH[event]}?open=${encodeURIComponent(delegation.id)}`,
    tag: delegationPushTag(delegation.id),
  };
}

/** The payload of «Wyślij test» for a user of `role`, in `locale`. */
export function buildTestPush(role: Role, locale: string): PushNotificationPayload {
  const texts = pushTextsFor(locale);
  return {
    title: texts.testTitle,
    body: texts.testBody,
    url: PUSH_TEST_URL_BY_ROLE[role] ?? '/',
    tag: PUSH_TEST_TAG,
  };
}

/** `tag` of every push about one wyjazd. */
export function delegationPushTag(delegationId: string): string {
  return `delegation-${delegationId}`;
}

// `formatToParts` + `hourCycle: 'h23'`: midnight is `00`, never `24`, and the
// string is assembled here, so it is the same `DD.MM HH:mm` in every UI locale.
const PLANNED_DEPARTURE_FORMAT = new Intl.DateTimeFormat('pl-PL', {
  timeZone: BUSINESS_TZ,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** `departureAt` (a true UTC instant) as Warsaw wall clock `DD.MM HH:mm`. */
export function formatPlannedDeparture(at: Date): string {
  const parts = PLANNED_DEPARTURE_FORMAT.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')}.${part('month')} ${part('hour')}:${part('minute')}`;
}

/** RFC 8030 §5.4: a Topic is at most 32 characters of the base64url alphabet. */
const PUSH_TOPIC_LENGTH = 32;

/**
 * The `Topic` header for a payload `tag`: the push service keeps only the
 * newest undelivered message per topic and subscription, like `tag` does on
 * screen. `delegation-<uuid>` is 47 characters — over the RFC 8030 limit that
 * web-push enforces — so the topic is a SHA-256 of the tag, cut to 32
 * base64url characters. Deterministic per tag, and the push service (which
 * sees headers in clear) never learns the wyjazd id.
 */
export function pushTopicFor(tag: string): string {
  return createHash('sha256').update(tag).digest('base64url').slice(0, PUSH_TOPIC_LENGTH);
}
