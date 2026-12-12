// docs/33 §4.1 / §4.2 — who gets the wyjazd notices: carrier (login mailbox),
// the carrier's opiekun, the wyjazd's planista; one mail per person; missing /
// deleted / inactive / non-planista / bad address → skipped with a reason.
// Plus the CTA paths and the Warsaw formatting (zone-independent: run under
// TZ=UTC and TZ=Europe/Warsaw).

import {
  CARRIER_DELEGATIONS_PATH,
  formatNoticeDay,
  formatNoticeDeparture,
  groupNoticeRecipients,
  isPlausibleEmail,
  mailboxSkipReason,
  noticeListPath,
  noticeUserIds,
  type NoticeCarrier,
  type NoticeMailbox,
  type NoticeTripRef,
} from './delegation-notices.rules';

function mailbox(userId: string, overrides: Partial<NoticeMailbox> = {}): NoticeMailbox {
  return {
    userId,
    email: `${userId}@example.com`,
    name: userId,
    role: 'opiekun',
    active: true,
    ...overrides,
  };
}

const CARRIER_A_USER = mailbox('carrier-a-user', { role: 'przewoznik', email: 'a@trans.pl' });
const CARRIER_B_USER = mailbox('carrier-b-user', { role: 'przewoznik', email: 'b@trans.pl' });
const OPIEKUN = mailbox('op-1', { role: 'opiekun' });
const PLANISTA = mailbox('plan-1', { role: 'planista' });

const CARRIERS = new Map<string, NoticeCarrier>([
  ['carrier-a', { mailbox: CARRIER_A_USER, opiekunId: 'op-1' }],
  ['carrier-b', { mailbox: CARRIER_B_USER, opiekunId: 'op-1' }],
]);
const USERS = new Map<string, NoticeMailbox>([
  ['op-1', OPIEKUN],
  ['plan-1', PLANISTA],
]);

function trip(delegationId: string, overrides: Partial<NoticeTripRef> = {}): NoticeTripRef {
  return { delegationId, carrierId: 'carrier-a', plannerId: 'plan-1', ...overrides };
}

function summary(groups: ReturnType<typeof groupNoticeRecipients>['groups']): Array<[string, string, string[]]> {
  return groups.map((g) => [g.audience, g.mailbox.userId, g.trips.map((t) => t.delegationId)]);
}

describe('groupNoticeRecipients — who is mailed', () => {
  it('one wyjazd → carrier, opiekun, planista (three mails, in that order)', () => {
    const out = groupNoticeRecipients([trip('d1')], CARRIERS, USERS);
    expect(summary(out.groups)).toEqual([
      ['carrier', 'carrier-a-user', ['d1']],
      ['internal', 'op-1', ['d1']],
      ['internal', 'plan-1', ['d1']],
    ]);
    expect(out.skips).toEqual([]);
  });

  it('one mail per recipient: two wyjazdy of one carrier → one carrier mail listing both', () => {
    const out = groupNoticeRecipients([trip('d1'), trip('d2')], CARRIERS, USERS);
    expect(summary(out.groups)).toEqual([
      ['carrier', 'carrier-a-user', ['d1', 'd2']],
      ['internal', 'op-1', ['d1', 'd2']],
      ['internal', 'plan-1', ['d1', 'd2']],
    ]);
  });

  it('two carriers of one opiekun → two carrier mails, ONE opiekun mail with both', () => {
    const out = groupNoticeRecipients(
      [trip('d1'), trip('d2', { carrierId: 'carrier-b', plannerId: null })],
      CARRIERS,
      USERS,
    );
    expect(summary(out.groups)).toEqual([
      ['carrier', 'carrier-a-user', ['d1']],
      ['internal', 'op-1', ['d1', 'd2']],
      ['internal', 'plan-1', ['d1']],
      ['carrier', 'carrier-b-user', ['d2']],
    ]);
  });

  it('the opiekun who is also the planista gets ONE internal mail (no duplicate wyjazd)', () => {
    const users = new Map<string, NoticeMailbox>([['op-1', mailbox('op-1', { role: 'planista' })]]);
    const out = groupNoticeRecipients([trip('d1', { plannerId: 'op-1' })], CARRIERS, users);
    expect(summary(out.groups)).toEqual([
      ['carrier', 'carrier-a-user', ['d1']],
      ['internal', 'op-1', ['d1']],
    ]);
  });
});

describe('groupNoticeRecipients — skips', () => {
  it('a wyjazd without a planista → skip no_planista; carrier and opiekun still mailed', () => {
    const out = groupNoticeRecipients([trip('d1', { plannerId: null })], CARRIERS, USERS);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['carrier-a-user', 'op-1']);
    expect(out.skips).toEqual([
      { kind: 'planista', recipientId: null, reason: 'no_planista', delegationIds: ['d1'] },
    ]);
  });

  it.each([
    ['inactive', mailbox('plan-1', { role: 'planista', active: false }), 'inactive'],
    ['no longer a planista', mailbox('plan-1', { role: 'opiekun' }), 'not_planista'],
    ['with a bad address', mailbox('plan-1', { role: 'planista', email: 'nope' }), 'implausible_email'],
  ] as const)('a planista %s → skipped (%s)', (_label, planista, reason) => {
    const users = new Map<string, NoticeMailbox>([['op-1', OPIEKUN], ['plan-1', planista]]);
    const out = groupNoticeRecipients([trip('d1')], CARRIERS, users);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['carrier-a-user', 'op-1']);
    expect(out.skips).toEqual([{ kind: 'planista', recipientId: 'plan-1', reason, delegationIds: ['d1'] }]);
  });

  it('a soft-deleted planista (absent from the map) → missing_or_deleted', () => {
    const out = groupNoticeRecipients([trip('d1', { plannerId: 'plan-gone' })], CARRIERS, USERS);
    expect(out.skips).toEqual([
      { kind: 'planista', recipientId: 'plan-gone', reason: 'missing_or_deleted', delegationIds: ['d1'] },
    ]);
  });

  it('an inactive opiekun → skipped; the planista is still mailed', () => {
    const users = new Map<string, NoticeMailbox>([
      ['op-1', mailbox('op-1', { active: false })],
      ['plan-1', PLANISTA],
    ]);
    const out = groupNoticeRecipients([trip('d1')], CARRIERS, users);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['carrier-a-user', 'plan-1']);
    expect(out.skips).toEqual([{ kind: 'opiekun', recipientId: 'op-1', reason: 'inactive', delegationIds: ['d1'] }]);
  });

  it('an inactive carrier login → carrier skipped, the internal mails still go', () => {
    const carriers = new Map<string, NoticeCarrier>([
      ['carrier-a', { mailbox: { ...CARRIER_A_USER, active: false }, opiekunId: 'op-1' }],
    ]);
    const out = groupNoticeRecipients([trip('d1')], carriers, USERS);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['op-1', 'plan-1']);
    expect(out.skips).toEqual([
      { kind: 'carrier', recipientId: 'carrier-a', reason: 'inactive', delegationIds: ['d1'] },
    ]);
  });

  it('a soft-deleted carrier login (mailbox null) → carrier skipped, its opiekun still known', () => {
    const carriers = new Map<string, NoticeCarrier>([['carrier-a', { mailbox: null, opiekunId: 'op-1' }]]);
    const out = groupNoticeRecipients([trip('d1')], carriers, USERS);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['op-1', 'plan-1']);
    expect(out.skips[0]).toMatchObject({ kind: 'carrier', reason: 'missing_or_deleted' });
  });

  it('a soft-deleted carrier (absent) → neither carrier nor opiekun can be resolved', () => {
    const out = groupNoticeRecipients([trip('d1', { carrierId: 'carrier-gone' })], CARRIERS, USERS);
    expect(out.groups.map((g) => g.mailbox.userId)).toEqual(['plan-1']);
    expect(out.skips).toEqual([
      { kind: 'carrier', recipientId: 'carrier-gone', reason: 'missing_or_deleted', delegationIds: ['d1'] },
      { kind: 'opiekun', recipientId: null, reason: 'missing_or_deleted', delegationIds: ['d1'] },
    ]);
  });

  it('skips are aggregated per recipient + reason', () => {
    const out = groupNoticeRecipients(
      [trip('d1', { plannerId: null }), trip('d2', { plannerId: null })],
      CARRIERS,
      USERS,
    );
    expect(out.skips).toEqual([
      { kind: 'planista', recipientId: null, reason: 'no_planista', delegationIds: ['d1', 'd2'] },
    ]);
  });
});

describe('mailbox helpers', () => {
  it('noticeUserIds — opiekunowie of the carriers + planiści, deduplicated', () => {
    const ids = noticeUserIds(
      [trip('d1'), trip('d2', { carrierId: 'carrier-b' }), trip('d3', { plannerId: null })],
      CARRIERS,
    );
    expect(ids.sort()).toEqual(['op-1', 'plan-1']);
  });

  it('mailboxSkipReason — null only for a deliverable mailbox', () => {
    expect(mailboxSkipReason(OPIEKUN)).toBeNull();
    expect(mailboxSkipReason(undefined)).toBe('missing_or_deleted');
    expect(mailboxSkipReason(PLANISTA, 'planista')).toBeNull();
  });

  it.each([
    ['jan@example.com', true],
    ['jan@myfloat', false],
    ['', false],
    ['a b@x.pl', false],
  ])('isPlausibleEmail(%p) → %p', (email, ok) => {
    expect(isPlausibleEmail(email)).toBe(ok);
  });
});

describe('noticeListPath — the CTA of each recipient', () => {
  it('carrier → its trip list (docs/14 §22.8)', () => {
    expect(noticeListPath('carrier', 'przewoznik')).toBe(CARRIER_DELEGATIONS_PATH);
    expect(CARRIER_DELEGATIONS_PATH).toBe('/carrier/delegations');
  });

  it.each([
    ['opiekun', '/employee/opieka/delegations'],
    ['planista', '/planista'],
    ['admin', '/employee/delegations'],
    ['dyspozytor', '/dyspozytor'],
  ] as const)('internal %s → %s', (role, path) => {
    expect(noticeListPath('internal', role)).toBe(path);
  });

  it('a role without a trip list (pracownik) → no CTA', () => {
    expect(noticeListPath('internal', 'pracownik')).toBeNull();
  });
});

describe('Warsaw formatting (true UTC in, Warsaw out)', () => {
  it('a departure at 00:30 CET is the Warsaw day, not the UTC one', () => {
    expect(formatNoticeDeparture(new Date('2026-11-05T23:30:00.000Z'), 'PL', '00-001')).toBe(
      '06.11.2026, 00:30 · PL 00-001',
    );
  });

  it('a departure at 23:30 CET stays on its day', () => {
    expect(formatNoticeDeparture(new Date('2026-11-06T22:30:00.000Z'), 'DE', '10115')).toBe(
      '06.11.2026, 23:30 · DE 10115',
    );
  });

  it('formatNoticeDay — the Warsaw date (CEST evening)', () => {
    expect(formatNoticeDay(new Date('2026-06-30T22:30:00.000Z'))).toBe('01.07.2026');
  });
});
