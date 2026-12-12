// Web Push texts and payloads (docs/35 decisions 18, 22, 35).

import { PushNotificationPayloadSchema, SUPPORTED_LOCALES } from '@magguarantee/shared';

import {
  PUSH_TEXTS,
  buildDelegationPush,
  buildTestPush,
  delegationPushTag,
  formatPlannedDeparture,
  pushTextsFor,
  pushTopicFor,
  type PushDelegationView,
} from './push-message';

const ID = '7d3f0c1e-2b4a-4c5d-9e8f-0a1b2c3d4e5f';

function delegation(overrides: Partial<PushDelegationView> = {}): PushDelegationView {
  return {
    id: ID,
    // 2026-11-14 08:30 in Warsaw (CET, UTC+1).
    departureAt: new Date('2026-11-14T07:30:00.000Z'),
    vehicle: { plateNumber: 'WGM 1234', sideNumber: '117' },
    carrier: { name: 'Trans-Kowalski Sp. z o.o.', login: 'trans-kowalski' },
    ...overrides,
  };
}

describe('PUSH_TEXTS', () => {
  it('has an entry for every supported locale and nothing else', () => {
    expect(Object.keys(PUSH_TEXTS).sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it('every locale has every key, none blank', () => {
    const keys = Object.keys(PUSH_TEXTS.pl).sort();
    for (const locale of SUPPORTED_LOCALES) {
      const texts = PUSH_TEXTS[locale] as unknown as Record<string, string>;
      expect({ locale, keys: Object.keys(texts).sort() }).toEqual({ locale, keys });
      for (const key of keys) {
        expect({ locale, key, blank: (texts[key] ?? '').trim() === '' }).toEqual({ locale, key, blank: false });
      }
    }
  });

  it('the Polish titles are the decided ones (decision 18)', () => {
    expect(PUSH_TEXTS.pl.announcedTitle).toBe('Nowy wyjazd do akceptacji');
    expect(PUSH_TEXTS.pl.readyTitle).toBe('Wyjazd gotowy — oznacz W trasie');
  });

  it('an unknown stored locale falls back to pl', () => {
    expect(pushTextsFor('de')).toBe(PUSH_TEXTS.pl);
    expect(pushTextsFor('')).toBe(PUSH_TEXTS.pl);
    expect(pushTextsFor('en')).toBe(PUSH_TEXTS.en);
  });
});

describe('buildDelegationPush', () => {
  it('announced, pl: title, body «label · carrier · plan DD.MM HH:mm», eksport board, tag', () => {
    expect(buildDelegationPush('announced', delegation(), 'pl')).toEqual({
      title: 'Nowy wyjazd do akceptacji',
      body: 'WGM 1234 · Trans-Kowalski Sp. z o.o. · plan 14.11 08:30',
      url: `/eksport/delegations?open=${ID}`,
      tag: `delegation-${ID}`,
    });
  });

  it('ready, en: the English title, the weryfikator board, the SAME numeric time format', () => {
    expect(buildDelegationPush('ready', delegation(), 'en')).toEqual({
      title: 'Trip ready — mark In transit',
      body: 'WGM 1234 · Trans-Kowalski Sp. z o.o. · plan 14.11 08:30',
      url: `/weryfikator/delegations?open=${ID}`,
      tag: `delegation-${ID}`,
    });
  });

  // 2026-11-19 — plate first everywhere; the push body keeps the plate alone
  // (the primary half of `vehicleLabelParts`), never the side number.
  it('the label is the plate alone — with, without or with a blank side number', () => {
    const withSide = buildDelegationPush('announced', delegation(), 'pl').body;
    expect(withSide).toMatch(/^WGM 1234 · Trans-Kowalski/);
    expect(withSide).not.toContain('117');
    const noSide = delegation({ vehicle: { plateNumber: 'WGM 1234', sideNumber: null } });
    const blankSide = delegation({ vehicle: { plateNumber: 'WGM 1234', sideNumber: '  ' } });
    expect(buildDelegationPush('announced', noSide, 'pl').body).toMatch(/^WGM 1234 · /);
    expect(buildDelegationPush('announced', blankSide, 'pl').body).toMatch(/^WGM 1234 · /);
  });

  it('the carrier is name ?? login, like the boards', () => {
    const noName = delegation({ carrier: { name: null, login: 'trans-kowalski' } });
    expect(buildDelegationPush('announced', noName, 'pl').body).toBe('WGM 1234 · trans-kowalski · plan 14.11 08:30');
  });

  it('a missing vehicle or carrier shows a dash, never "undefined"', () => {
    const body = buildDelegationPush('announced', delegation({ vehicle: null, carrier: null }), 'pl').body;
    expect(body).toBe('— · — · plan 14.11 08:30');
  });

  it('carries no other data: exactly title, body, url, tag — and passes the shared payload schema', () => {
    const payload = buildDelegationPush('ready', delegation(), 'pl');
    expect(Object.keys(payload).sort()).toEqual(['body', 'tag', 'title', 'url']);
    expect(PushNotificationPayloadSchema.safeParse(payload).success).toBe(true);
    // No driver, no phone, no departure place, no NIP — just label, carrier and time.
    expect(JSON.stringify(payload)).not.toMatch(/Kowalski Jan|\+48|PL-|NIP/);
  });

  it('an unknown locale renders Polish', () => {
    expect(buildDelegationPush('announced', delegation(), 'xx').title).toBe('Nowy wyjazd do akceptacji');
  });
});

describe('formatPlannedDeparture — Warsaw wall clock, DD.MM HH:mm', () => {
  it.each<[string, string, string]>([
    ['winter (CET, +1)', '2026-01-15T07:05:00.000Z', '15.01 08:05'],
    ['summer (CEST, +2)', '2026-07-15T07:05:00.000Z', '15.07 09:05'],
    ['midnight is 00, not 24', '2026-11-13T23:00:00.000Z', '14.11 00:00'],
    ['a UTC evening is the next Warsaw day', '2026-12-31T23:30:00.000Z', '01.01 00:30'],
    // DST start 2026-03-29: 02:00 CET → 03:00 CEST (01:00 UTC).
    ['just before the spring-forward', '2026-03-29T00:59:00.000Z', '29.03 01:59'],
    ['the spring-forward instant', '2026-03-29T01:00:00.000Z', '29.03 03:00'],
    // DST end 2026-10-25: 03:00 CEST → 02:00 CET (01:00 UTC); 02:30 happens twice.
    ['the first 02:30 of the fall-back (CEST)', '2026-10-25T00:30:00.000Z', '25.10 02:30'],
    ['the second 02:30 of the fall-back (CET)', '2026-10-25T01:30:00.000Z', '25.10 02:30'],
    ['after the fall-back', '2026-10-25T02:00:00.000Z', '25.10 03:00'],
  ])('%s: %s → %s', (_label, iso, expected) => {
    expect(formatPlannedDeparture(new Date(iso))).toBe(expected);
  });
});

describe('buildTestPush', () => {
  it('opens the panel of the caller’s role, else /', () => {
    expect(buildTestPush('eksport', 'pl').url).toBe('/eksport');
    expect(buildTestPush('weryfikator', 'pl').url).toBe('/weryfikator');
    expect(buildTestPush('admin', 'pl').url).toBe('/');
  });

  it('is localised and shares one tag (a second test replaces the first)', () => {
    const pl = buildTestPush('eksport', 'pl');
    const en = buildTestPush('eksport', 'en');
    expect(pl.title).toBe(PUSH_TEXTS.pl.testTitle);
    expect(en.title).toBe(PUSH_TEXTS.en.testTitle);
    expect(pl.tag).toBe(en.tag);
    expect(PushNotificationPayloadSchema.safeParse(en).success).toBe(true);
  });
});

describe('pushTopicFor — the RFC 8030 Topic header', () => {
  it('is 32 base64url characters (web-push refuses more), deterministic per tag', () => {
    const topic = pushTopicFor(delegationPushTag(ID));
    expect(topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pushTopicFor(delegationPushTag(ID))).toBe(topic);
    expect(pushTopicFor(delegationPushTag('other'))).not.toBe(topic);
  });

  it('does not reveal the wyjazd id to the push service (headers travel in clear)', () => {
    expect(pushTopicFor(delegationPushTag(ID))).not.toContain(ID.slice(0, 8));
  });

  it('the tag itself is longer than a Topic may be — hence the hash', () => {
    expect(delegationPushTag(ID).length).toBeGreaterThan(32);
  });
});
