// Web Push contract (docs/35 decision 34, §4.4): endpoint allowlist, key
// formats, locale, strictness; the shared locale constant it is built on.
//
// Key pairs are generated per run (node:crypto) — no real subscription in the
// repo.

import { createECDH, randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  BugbotHandoffLocaleSchema,
  DEFAULT_LOCALE,
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_NOT_CONFIGURED,
  PUSH_SERVICE_HOSTS,
  PushConfigResponseSchema,
  PushNotificationPayloadSchema,
  PushSubscribeBodySchema,
  PushUnsubscribeBodySchema,
  SUPPORTED_LOCALES,
  decodeBase64Url,
  isAllowedPushServiceHost,
  isSupportedLocale,
  pushEndpointProblem,
  stripBase64UrlPadding,
} from '../src';

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * The same bytes with a set bit in the unused tail of the last character
 * (87 chars = 65 bytes + 2 spare bits). Buffer would decode it to the same
 * key; the schema refuses it.
 */
function nonCanonicalTail(key: string): string {
  const last = ALPHABET.indexOf(key.slice(-1));
  return `${key.slice(0, -1)}${ALPHABET[last | 1]}`;
}

function browserKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) };
}

const KEYS = browserKeys();
const FCM = 'https://fcm.googleapis.com/fcm/send/cXk1:APA91bH-abc_DEF';

function body(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { endpoint: FCM, keys: { ...KEYS }, ...extra };
}

function issues(input: unknown): string[] {
  const result = PushSubscribeBodySchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

describe('locale constant', () => {
  it('is pl + en, pl first and default', () => {
    expect(SUPPORTED_LOCALES).toEqual(['pl', 'en']);
    expect(DEFAULT_LOCALE).toBe('pl');
    expect(SUPPORTED_LOCALES[0]).toBe(DEFAULT_LOCALE);
  });

  it('isSupportedLocale accepts exactly the list', () => {
    expect(isSupportedLocale('pl')).toBe(true);
    expect(isSupportedLocale('en')).toBe(true);
    for (const value of ['PL', 'de', '', ' pl', null, undefined, 1, {}]) {
      expect(isSupportedLocale(value)).toBe(false);
    }
  });

  it('the BugBot handoff locale is the same list', () => {
    expect(BugbotHandoffLocaleSchema.options).toEqual([...SUPPORTED_LOCALES]);
  });
});

describe('endpoint host allowlist', () => {
  it('is the four browser push services', () => {
    expect(PUSH_SERVICE_HOSTS).toEqual([
      'fcm.googleapis.com',
      '*.notify.windows.com',
      '*.push.services.mozilla.com',
      'web.push.apple.com',
    ]);
  });

  it.each([
    'fcm.googleapis.com',
    'FCM.GoogleAPIs.com',
    'wns2-par02p.notify.windows.com',
    'db5p.notify.windows.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com',
  ])('accepts %s', (host) => {
    expect(isAllowedPushServiceHost(host)).toBe(true);
  });

  it.each([
    'notify.windows.com', // a wildcard entry never matches the bare domain
    'push.services.mozilla.com',
    'xnotify.windows.com', // suffix without the dot
    'evilpush.services.mozilla.com',
    'sub.fcm.googleapis.com', // exact entries are exact
    'fcm.googleapis.com.evil.example',
    'fcm.googleapis.co',
    'apple.com',
    'fcm.googleapis.com.', // trailing dot
    '127.0.0.1',
    '',
  ])('rejects %s', (host) => {
    expect(isAllowedPushServiceHost(host)).toBe(false);
  });
});

describe('PushSubscribeBodySchema — endpoint', () => {
  it.each([
    FCM,
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2bQk0x%3d',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk-xyz',
    'https://web.push.apple.com/QHr0wxx_-01',
    'https://FCM.googleapis.com/fcm/send/x', // host compared case-insensitively
    'https://fcm.googleapis.com:443/fcm/send/x', // the default port, written out
  ])('accepts %s and stores it as sent', (endpoint) => {
    const result = PushSubscribeBodySchema.safeParse(body({ endpoint }));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.endpoint).toBe(endpoint);
  });

  it('accepts exactly 2048 characters, rejects 2049', () => {
    const at = (n: number): string => FCM + 'a'.repeat(n - FCM.length);
    expect(at(PUSH_ENDPOINT_MAX_LENGTH)).toHaveLength(2048);
    expect(issues(body({ endpoint: at(PUSH_ENDPOINT_MAX_LENGTH) }))).toEqual([]);
    expect(issues(body({ endpoint: at(PUSH_ENDPOINT_MAX_LENGTH + 1) }))).toEqual([
      'endpoint: endpoint must be at most 2048 characters',
    ]);
  });

  it.each<[string, string]>([
    ['http://fcm.googleapis.com/fcm/send/x', 'endpoint must start with https://'],
    ['HTTPS://fcm.googleapis.com/fcm/send/x', 'endpoint must start with https://'],
    ['https://evil.example/fcm/send/x', 'endpoint host is not a supported push service'],
    ['https://fcm.googleapis.com.evil.example/x', 'endpoint host is not a supported push service'],
    ['https://notify.windows.com/w/?token=x', 'endpoint host is not a supported push service'],
    ['https://169.254.169.254/latest/meta-data', 'endpoint host is not a supported push service'],
    ['https://localhost/x', 'endpoint host is not a supported push service'],
    ['https://user@fcm.googleapis.com/x', 'endpoint must not carry user info'],
    ['https://user:pw@fcm.googleapis.com/x', 'endpoint must not carry user info'],
    ['https://@fcm.googleapis.com/x', 'endpoint must not carry user info'],
    ['https://fcm.googleapis.com@evil.example/x', 'endpoint must not carry user info'],
    ['https://evil.example\\@fcm.googleapis.com/x', 'endpoint host is not a supported push service'],
    ['https://fcm.googleapis.com:8443/x', 'endpoint must use the default HTTPS port'],
    ['https://fcm.googleapis.com:80/x', 'endpoint must use the default HTTPS port'],
    ['https://fcm.googleapis.com/ż', 'endpoint must be printable ASCII'],
    ['https://fcm.googleapis.com/a b', 'endpoint must be printable ASCII'],
    ['https://fcm.googleapis.com/\n', 'endpoint must be printable ASCII'],
    ['https://fċm.googleapis.com/x', 'endpoint must be printable ASCII'],
    ['https://', 'endpoint must be a valid URL'],
    ['', 'endpoint must be printable ASCII'],
  ])('rejects %j — %s', (endpoint, message) => {
    expect(pushEndpointProblem(endpoint)).toBe(message);
    expect(issues(body({ endpoint }))).toEqual([`endpoint: ${message}`]);
  });

  it('rejects a non-string endpoint', () => {
    expect(issues(body({ endpoint: 42 })).map((i) => i.split(':')[0])).toEqual(['endpoint']);
  });
});

describe('PushSubscribeBodySchema — keys', () => {
  it('accepts browser keys and keeps them unpadded', () => {
    const result = PushSubscribeBodySchema.safeParse(body());
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.keys).toEqual(KEYS);
    expect(result.data.keys.p256dh).toHaveLength(87);
    expect(result.data.keys.auth).toHaveLength(22);
  });

  it('accepts `=` padding and normalises it away', () => {
    const result = PushSubscribeBodySchema.safeParse(
      body({ keys: { p256dh: `${KEYS.p256dh}=`, auth: `${KEYS.auth}==` } }),
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.keys).toEqual(KEYS);
  });

  const point = (first: number, length = 65): string => {
    const bytes = randomBytes(length);
    bytes[0] = first;
    return b64url(bytes);
  };

  it.each<[string, () => string]>([
    ['64 bytes', () => point(0x04, 64)],
    ['66 bytes', () => point(0x04, 66)],
    ['a compressed point (33 bytes, 0x02)', () => point(0x02, 33)],
    ['65 bytes starting 0x05', () => point(0x05)],
    ['65 bytes starting 0x00', () => point(0x00)],
    ['standard base64 (+ and /)', () => `${KEYS.p256dh.slice(0, 85)}+/`],
    ['three padding characters', () => `${KEYS.p256dh}===`],
    ['padding of the wrong length', () => `${KEYS.p256dh}==`],
    ['padding in the middle', () => `${KEYS.p256dh.slice(0, 40)}=${KEYS.p256dh.slice(41)}`],
    ['a space', () => ` ${KEYS.p256dh}`],
    ['a non-canonical tail', () => nonCanonicalTail(KEYS.p256dh)],
    ['empty', () => ''],
    ['a huge string', () => 'B'.repeat(10_000)],
  ])('rejects p256dh: %s', (_label, value) => {
    const out = issues(body({ keys: { p256dh: value(), auth: KEYS.auth } }));
    expect(out).toEqual([
      'keys.p256dh: keys.p256dh must be base64url of an uncompressed P-256 point (65 bytes, first 0x04)',
    ]);
  });

  it.each<[string, () => string]>([
    ['15 bytes', () => b64url(randomBytes(15))],
    ['17 bytes', () => b64url(randomBytes(17))],
    ['32 bytes', () => b64url(randomBytes(32))],
    ['a non-alphabet character', () => `${KEYS.auth.slice(0, 21)}.`],
  ])('rejects auth: %s', (_label, value) => {
    expect(issues(body({ keys: { p256dh: KEYS.p256dh, auth: value() } }))).toEqual([
      'keys.auth: keys.auth must be base64url of 16 bytes',
    ]);
  });

  it('rejects missing keys and extra key fields', () => {
    expect(issues(body({ keys: { p256dh: KEYS.p256dh } })).map((i) => i.split(':')[0])).toEqual(['keys.auth']);
    expect(issues(body({ keys: { ...KEYS, extra: 'x' } })).map((i) => i.split(':')[0])).toEqual(['keys']);
  });
});

describe('PushSubscribeBodySchema — locale and strictness', () => {
  it('locale defaults to pl', () => {
    const result = PushSubscribeBodySchema.safeParse(body());
    expect(result.success && result.data.locale).toBe('pl');
  });

  it('accepts en', () => {
    const result = PushSubscribeBodySchema.safeParse(body({ locale: 'en' }));
    expect(result.success && result.data.locale).toBe('en');
  });

  it.each(['de', 'PL', '', null, 1])('rejects locale %j', (locale) => {
    expect(issues(body({ locale })).map((i) => i.split(':')[0])).toEqual(['locale']);
  });

  it('rejects any extra field — expirationTime of toJSON() and userAgent included', () => {
    expect(issues(body({ expirationTime: null }))).toHaveLength(1);
    expect(issues(body({ userAgent: 'Mozilla/5.0' }))).toHaveLength(1);
  });
});

describe('PushUnsubscribeBodySchema', () => {
  it('takes any non-empty endpoint up to 2048 characters — no allowlist (old rows stay removable)', () => {
    expect(PushUnsubscribeBodySchema.safeParse({ endpoint: FCM }).success).toBe(true);
    expect(PushUnsubscribeBodySchema.safeParse({ endpoint: 'https://retired.push.example/x' }).success).toBe(true);
    expect(PushUnsubscribeBodySchema.safeParse({ endpoint: 'x'.repeat(2048) }).success).toBe(true);
  });

  it.each([{}, { endpoint: '' }, { endpoint: 'x'.repeat(2049) }, { endpoint: FCM, keys: KEYS }, { endpoint: 1 }])(
    'rejects %j',
    (input) => {
      expect(PushUnsubscribeBodySchema.safeParse(input).success).toBe(false);
    },
  );
});

describe('response and payload schemas', () => {
  it('config: enabled carries a key, disabled carries null', () => {
    expect(PushConfigResponseSchema.safeParse({ enabled: true, vapidPublicKey: KEYS.p256dh }).success).toBe(true);
    expect(PushConfigResponseSchema.safeParse({ enabled: false, vapidPublicKey: null }).success).toBe(true);
    expect(PushConfigResponseSchema.safeParse({ enabled: true, vapidPublicKey: null }).success).toBe(false);
    expect(PushConfigResponseSchema.safeParse({ enabled: false, vapidPublicKey: KEYS.p256dh }).success).toBe(false);
  });

  it('the service-worker payload is { title, body, url, tag } with a same-origin path', () => {
    const ok = { title: 't', body: 'b', url: '/eksport/delegations?open=1', tag: 'delegation-1' };
    expect(PushNotificationPayloadSchema.safeParse(ok).success).toBe(true);
    expect(PushNotificationPayloadSchema.safeParse({ ...ok, url: 'https://evil.example/' }).success).toBe(false);
    expect(PushNotificationPayloadSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('the not-configured machine code', () => {
    expect(PUSH_NOT_CONFIGURED).toBe('PUSH_NOT_CONFIGURED');
  });
});

describe('base64url helpers', () => {
  it('decodeBase64Url matches Buffer for every length 0…70', () => {
    for (let n = 0; n <= 70; n += 1) {
      const bytes = randomBytes(n);
      const decoded = decodeBase64Url(b64url(bytes));
      expect({ n, ok: decoded !== null && Buffer.from(decoded).equals(bytes) }).toEqual({ n, ok: true });
    }
  });

  it('decodeBase64Url refuses impossible lengths, foreign characters and non-canonical tails', () => {
    expect(decodeBase64Url('A')).toBeNull();
    expect(decodeBase64Url('AAAAA')).toBeNull();
    expect(decodeBase64Url('AB+/')).toBeNull();
    expect(decodeBase64Url('AB==')).toBeNull();
    expect(decodeBase64Url('AB')).toBeNull(); // 'B' leaves set bits in the unused tail
    expect(decodeBase64Url('AA')).toEqual(new Uint8Array([0]));
  });

  it('stripBase64UrlPadding', () => {
    expect(stripBase64UrlPadding('AA==')).toBe('AA');
    expect(stripBase64UrlPadding('AAA=')).toBe('AAA');
    expect(stripBase64UrlPadding('AAA')).toBe('AAA');
    expect(stripBase64UrlPadding('AA=')).toBeNull();
    expect(stripBase64UrlPadding('A===')).toBeNull();
    expect(stripBase64UrlPadding('A=A')).toBeNull();
  });
});
