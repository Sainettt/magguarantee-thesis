// The real push transport (docs/35 decision 33) — with `web-push` mocked: no
// spec may reach a push service (docs/16 «Web Push»).

jest.mock('web-push', () => {
  const actual = jest.requireActual<typeof import('web-push')>('web-push');
  return { ...actual, sendNotification: jest.fn(), setVapidDetails: jest.fn() };
});

import { sendNotification, setVapidDetails, WebPushError } from 'web-push';

import {
  PushDeliveryError,
  WebPushTransport,
  classifyPushStatus,
  toDeliveryError,
  type PushSendOptions,
} from './web-push.transport';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/cXk1:APA91bH-secret-token';
const TARGET = { endpoint: ENDPOINT, keys: { p256dh: 'BPublicKeyBytes', auth: 'authSecret' } };
const OPTIONS: PushSendOptions = {
  ttlSec: 86_400,
  urgency: 'high',
  topic: 'abcdefghijklmnopqrstuvwxyz012345',
  vapid: { publicKey: 'vapid-public', privateKey: 'vapid-private', subject: 'mailto:no-reply@example.com' },
  timeoutMs: 10_000,
};

const send = sendNotification as jest.MockedFunction<typeof sendNotification>;

describe('classifyPushStatus (decision 33)', () => {
  it.each<[number | null, string]>([
    [404, 'gone'],
    [410, 'gone'],
    [403, 'gone'],
    [400, 'rejected'],
    [401, 'rejected'],
    [408, 'rejected'],
    [413, 'rejected'],
    [301, 'rejected'],
    [429, 'retry'],
    [500, 'retry'],
    [502, 'retry'],
    [503, 'retry'],
    [null, 'retry'],
  ])('%p → %s', (status, kind) => {
    expect(classifyPushStatus(status)).toBe(kind);
  });
});

describe('toDeliveryError', () => {
  it('maps a WebPushError to its status — the endpoint and the response body are dropped', () => {
    const err = toDeliveryError(
      new WebPushError('Received unexpected response code', 410, {}, 'push subscription has unsubscribed or expired', ENDPOINT),
    );
    expect(err).toBeInstanceOf(PushDeliveryError);
    expect(err.status).toBe(410);
    expect(err.kind).toBe('gone');
    expect(err.message).toBe('Push service returned HTTP 410');
    expect(JSON.stringify({ ...err, message: err.message })).not.toContain('secret-token');
    expect(err.message).not.toContain('unsubscribed');
  });

  it('a request without a response keeps only the error code', () => {
    const net = Object.assign(new Error('connect ECONNREFUSED 142.250.0.1:443 fcm.googleapis.com'), {
      code: 'ECONNREFUSED',
    });
    const err = toDeliveryError(net);
    expect(err.status).toBeNull();
    expect(err.kind).toBe('retry');
    expect(err.message).toBe('Push service unreachable (ECONNREFUSED)');
  });

  it('a code-less error keeps only its name', () => {
    expect(toDeliveryError(new Error('Socket timeout')).message).toBe('Push service unreachable (Error)');
    expect(toDeliveryError('weird').message).toBe('Push service unreachable (string)');
  });
});

describe('WebPushTransport', () => {
  const realNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = realNodeEnv;
    send.mockReset();
  });

  it('refuses to send under NODE_ENV=test (second fence after the injected fake)', async () => {
    process.env.NODE_ENV = 'test';

    const err: unknown = await new WebPushTransport().send(TARGET, '{}', OPTIONS).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PushDeliveryError);
    expect((err as PushDeliveryError).kind).toBe('rejected');
    expect(send).not.toHaveBeenCalled();
  });

  describe('outside NODE_ENV=test (web-push mocked)', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    it('passes TTL, urgency, topic, timeout and the VAPID keys per call — never the global setVapidDetails', async () => {
      send.mockResolvedValue({ statusCode: 201, body: '', headers: {} });

      await new WebPushTransport().send(TARGET, '{"title":"t"}', OPTIONS);

      expect(send).toHaveBeenCalledWith(TARGET, '{"title":"t"}', {
        TTL: 86_400,
        urgency: 'high',
        topic: OPTIONS.topic,
        timeout: 10_000,
        vapidDetails: {
          subject: 'mailto:no-reply@example.com',
          publicKey: 'vapid-public',
          privateKey: 'vapid-private',
        },
      });
      expect(setVapidDetails).not.toHaveBeenCalled();
    });

    it('rejects with a PushDeliveryError carrying the status', async () => {
      send.mockRejectedValue(new WebPushError('Received unexpected response code', 404, {}, 'gone', ENDPOINT));

      const err: unknown = await new WebPushTransport().send(TARGET, '{}', OPTIONS).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(PushDeliveryError);
      expect((err as PushDeliveryError).status).toBe(404);
      expect((err as PushDeliveryError).kind).toBe('gone');
    });
  });
});
