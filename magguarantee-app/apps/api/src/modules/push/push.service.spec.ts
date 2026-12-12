// PushService (docs/35 §4.4, decisions 17, 22, 34, 36, 37).

import { Logger, NotFoundException } from '@nestjs/common';

import { PUSH_NOT_CONFIGURED } from '@magguarantee/shared';

import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { PushConfig } from './push.config';
import type { PushNotifierService } from './push-notifier.service';
import type { PushRepository, PushSubscriptionRow } from './push.repository';
import { PushService } from './push.service';
import type { VapidKeys } from './web-push.transport';

const VAPID: VapidKeys = { publicKey: 'BPublicVapidKey', privateKey: 'secret-private', subject: 'mailto:no-reply@example.com' };
const ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/gAAAA-secret-token';
const KEYS = { p256dh: 'BKeyMaterialSecretish', auth: 'authSecretish' };
const NOW = new Date('2026-11-12T10:00:00.000Z');

const ROW: PushSubscriptionRow = {
  id: 'sub-1',
  locale: 'en',
  createdAt: new Date('2026-11-01T08:00:00.000Z'),
  lastSeenAt: NOW,
  lastSuccessAt: null,
};

function harness(opts: { vapid?: VapidKeys | null; subscriptions?: Array<{ id: string; locale: string }> } = {}) {
  const vapid = opts.vapid === undefined ? VAPID : opts.vapid;
  const config = { vapid, enabled: vapid !== null } as unknown as PushConfig;
  const repo = {
    upsertForUser: jest.fn(async () => ({ row: ROW, evicted: 0 })),
    deleteOwn: jest.fn(async () => 1),
    listForUser: jest.fn(async () => opts.subscriptions ?? []),
  };
  const enqueueSends = jest.fn(async () => undefined);
  const service = new PushService(
    config,
    repo as unknown as PushRepository,
    { enqueueSends } as unknown as PushNotifierService,
  );
  return { service, repo, enqueueSends };
}

const eksport = makeAuthUser('eksport', { sub: 'u-eks' });
const weryfikator = makeAuthUser('weryfikator', { sub: 'u-wer' });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('PushService.getConfig', () => {
  it('on: the VAPID public key, never the private one', () => {
    const out = harness().service.getConfig();
    expect(out).toEqual({ enabled: true, vapidPublicKey: 'BPublicVapidKey' });
    expect(JSON.stringify(out)).not.toContain('secret-private');
  });

  it('off: { enabled: false, vapidPublicKey: null }', () => {
    expect(harness({ vapid: null }).service.getConfig()).toEqual({ enabled: false, vapidPublicKey: null });
  });
});

describe('PushService.subscribe', () => {
  it('upserts for the caller with the sanitised User-Agent header and answers the row — no endpoint, no keys', async () => {
    const h = harness();

    const out = await h.service.subscribe(
      eksport,
      { endpoint: ENDPOINT, keys: KEYS, locale: 'en' },
      'Mozilla/5.0\r\n (X11)',
    );

    expect(h.repo.upsertForUser).toHaveBeenCalledWith({
      userId: 'u-eks',
      endpoint: ENDPOINT,
      p256dh: KEYS.p256dh,
      auth: KEYS.auth,
      locale: 'en',
      userAgent: 'Mozilla/5.0 (X11)',
      now: expect.any(Date),
    });
    expect(out).toEqual({
      id: 'sub-1',
      locale: 'en',
      createdAt: '2026-11-01T08:00:00.000Z',
      lastSeenAt: '2026-11-12T10:00:00.000Z',
      lastSuccessAt: null,
    });
    expect(JSON.stringify(out)).not.toContain('secret');
  });

  it('push off → 404 PUSH_NOT_CONFIGURED, nothing stored', async () => {
    const h = harness({ vapid: null });

    const err: unknown = await h.service
      .subscribe(eksport, { endpoint: ENDPOINT, keys: KEYS, locale: 'pl' }, undefined)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as NotFoundException).getResponse()).toMatchObject({ extensions: { code: PUSH_NOT_CONFIGURED } });
    expect(h.repo.upsertForUser).not.toHaveBeenCalled();
  });

  it('logs userId, subscriptionId and the endpoint host — never the endpoint or the keys', async () => {
    const lines: unknown[] = [];
    jest.spyOn(Logger.prototype, 'log').mockImplementation((line: unknown) => {
      lines.push(line);
    });

    await harness().service.subscribe(eksport, { endpoint: ENDPOINT, keys: KEYS, locale: 'pl' }, undefined);

    expect(lines).toEqual([
      expect.objectContaining({
        userId: 'u-eks',
        subscriptionId: 'sub-1',
        endpointHost: 'updates.push.services.mozilla.com',
      }),
    ]);
    const text = JSON.stringify(lines);
    expect(text).not.toContain('secret-token');
    expect(text).not.toContain(KEYS.p256dh);
    expect(text).not.toContain(KEYS.auth);
  });
});

describe('PushService.unsubscribe', () => {
  it('deletes only by (caller, endpoint) — works with push off too', async () => {
    const h = harness({ vapid: null });

    await expect(h.service.unsubscribe(weryfikator, { endpoint: ENDPOINT })).resolves.toBeUndefined();

    expect(h.repo.deleteOwn).toHaveBeenCalledWith('u-wer', ENDPOINT);
  });

  it('nothing deleted (someone else’s or unknown) is still a quiet success', async () => {
    const h = harness();
    h.repo.deleteOwn.mockResolvedValueOnce(0);

    await expect(h.service.unsubscribe(eksport, { endpoint: ENDPOINT })).resolves.toBeUndefined();
  });
});

describe('PushService.sendTest', () => {
  it('queues one test push per subscription of the caller, each in its language, to the caller’s panel', async () => {
    const h = harness({ subscriptions: [{ id: 's-pl', locale: 'pl' }, { id: 's-en', locale: 'en' }] });

    await expect(h.service.sendTest(weryfikator)).resolves.toEqual({ queued: 2 });

    expect(h.repo.listForUser).toHaveBeenCalledWith('u-wer');
    expect(h.enqueueSends).toHaveBeenCalledWith([
      { subscriptionId: 's-pl', payload: expect.objectContaining({ title: 'Powiadomienia działają', url: '/weryfikator' }) },
      { subscriptionId: 's-en', payload: expect.objectContaining({ title: 'Notifications work', url: '/weryfikator' }) },
    ]);
  });

  it('no subscription → { queued: 0 }', async () => {
    await expect(harness().service.sendTest(eksport)).resolves.toEqual({ queued: 0 });
  });

  it('push off → 404 PUSH_NOT_CONFIGURED', async () => {
    const h = harness({ vapid: null });
    await expect(h.service.sendTest(eksport)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.repo.listForUser).not.toHaveBeenCalled();
  });
});
