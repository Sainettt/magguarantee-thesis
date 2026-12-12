// Env schema — job switches and the Web Push VAPID keys (docs/16-jobs-and-integrations.md#web-push).
//
// Key pairs are generated per run; no key fixture lives in the repo.

import { createECDH } from 'node:crypto';

import { envSchema, validateEnv } from './env.schema';

/** The schema's required keys, nothing else — every other key has a default. */
const BASE_ENV: Readonly<Record<string, string>> = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db?schema=public',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY: 'minio',
  S3_SECRET_KEY: 'minio-secret',
  S3_BUCKET: 'magguarantee',
};

function parse(extra: Record<string, string | undefined>) {
  return envSchema.safeParse({ ...BASE_ENV, ...extra });
}

/** Paths of the issues, e.g. `['WEB_PUSH_SUBJECT']`. */
function issuePaths(extra: Record<string, string | undefined>): string[] {
  const result = parse(extra);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
}

/** Everything a failed boot would print: the thrown message of validateEnv. */
function bootError(extra: Record<string, string | undefined>): string {
  try {
    validateEnv({ ...BASE_ENV, ...extra });
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error('expected validateEnv to throw');
}

describe('envSchema — DOCUMENT_EXPIRY_ALERT_ENABLED (docs/30 decision D)', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['  ', true],
    ['true', true],
    ['1', true],
    ['TRUE', true],
    ['false', false],
    ['0', false],
    ['on', false],
  ] as const)('%p → %p', (raw, expected) => {
    const result = parse({ DOCUMENT_EXPIRY_ALERT_ENABLED: raw });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.DOCUMENT_EXPIRY_ALERT_ENABLED).toBe(expected);
  });
});

describe('envSchema — LOW_KM_ALERT_ENABLED (docs/31 §5.4)', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['  ', true],
    ['true', true],
    ['1', true],
    ['TRUE', true],
    ['false', false],
    ['0', false],
    ['off', false],
  ] as const)('%p → %p', (raw, expected) => {
    const result = parse({ LOW_KM_ALERT_ENABLED: raw });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.LOW_KM_ALERT_ENABLED).toBe(expected);
  });
});

describe('envSchema — DELEGATION_STALE_CANCEL_ENABLED (docs/33 decision 23)', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['  ', true],
    ['true', true],
    ['1', true],
    ['TRUE', true],
    ['false', false],
    ['0', false],
    ['off', false],
  ] as const)('%p → %p', (raw, expected) => {
    const result = parse({ DELEGATION_STALE_CANCEL_ENABLED: raw });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.DELEGATION_STALE_CANCEL_ENABLED).toBe(expected);
  });
});

// ─── Web Push (docs/35 decisions 21, 24, 33) ───────────────

/** A VAPID pair as `web-push generate-vapid-keys` prints it (private key padded to 32 bytes). */
function vapidPair(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const raw = ecdh.getPrivateKey();
  const privateKey = Buffer.concat([Buffer.alloc(32 - raw.length), raw]);
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: privateKey.toString('base64url'),
  };
}

const VAPID = vapidPair();
const OTHER_VAPID = vapidPair();

const WEB_PUSH_ENV: Readonly<Record<string, string>> = {
  WEB_PUSH_VAPID_PUBLIC_KEY: VAPID.publicKey,
  WEB_PUSH_VAPID_PRIVATE_KEY: VAPID.privateKey,
  WEB_PUSH_SUBJECT: 'mailto:no-reply@example.com',
};

const PUBLIC_FORMAT =
  'WEB_PUSH_VAPID_PUBLIC_KEY must be unpadded base64url of an uncompressed P-256 point (65 bytes, first 0x04)';
const PRIVATE_FORMAT = 'WEB_PUSH_VAPID_PRIVATE_KEY must be unpadded base64url of a 32-byte P-256 private key';
const PAIR_MISMATCH = 'WEB_PUSH_VAPID_PUBLIC_KEY is not the public half of WEB_PUSH_VAPID_PRIVATE_KEY';

/** `path: message` of every issue. */
function issueLines(extra: Record<string, string | undefined>): string[] {
  const result = parse(extra);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

const b64 = (bytes: Buffer): string => bytes.toString('base64url');

/** 65 bytes of a real point with the first byte replaced (and resized to `length`). */
function point(first: number, length = 65): string {
  const bytes = createECDH('prime256v1').generateKeys();
  const out = Buffer.alloc(length);
  bytes.copy(out, 0, 0, Math.min(length, bytes.length));
  out[0] = first;
  return b64(out);
}

describe('envSchema — Web Push (VAPID)', () => {
  it('base env: push off, all three undefined', () => {
    const result = parse({});

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.WEB_PUSH_VAPID_PUBLIC_KEY).toBeUndefined();
    expect(result.data.WEB_PUSH_VAPID_PRIVATE_KEY).toBeUndefined();
    expect(result.data.WEB_PUSH_SUBJECT).toBeUndefined();
  });

  it('blank values == absent', () => {
    const result = parse({ WEB_PUSH_VAPID_PUBLIC_KEY: '', WEB_PUSH_VAPID_PRIVATE_KEY: '  ', WEB_PUSH_SUBJECT: '' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.WEB_PUSH_VAPID_PUBLIC_KEY).toBeUndefined();
    expect(result.data.WEB_PUSH_VAPID_PRIVATE_KEY).toBeUndefined();
    expect(result.data.WEB_PUSH_SUBJECT).toBeUndefined();
  });

  it('a generated pair + mailto subject parses unchanged', () => {
    const result = parse(WEB_PUSH_ENV);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.WEB_PUSH_VAPID_PUBLIC_KEY).toBe(VAPID.publicKey);
    expect(result.data.WEB_PUSH_VAPID_PRIVATE_KEY).toBe(VAPID.privateKey);
    expect(result.data.WEB_PUSH_SUBJECT).toBe('mailto:no-reply@example.com');
  });

  it('accepts an https: subject', () => {
    expect(parse({ ...WEB_PUSH_ENV, WEB_PUSH_SUBJECT: 'https://magguarantee.example.com' }).success).toBe(true);
  });

  describe('all or nothing', () => {
    it.each(['WEB_PUSH_VAPID_PUBLIC_KEY', 'WEB_PUSH_VAPID_PRIVATE_KEY', 'WEB_PUSH_SUBJECT'])(
      'rejects the set without %s, with an issue on exactly that key',
      (missing) => {
        expect(issuePaths({ ...WEB_PUSH_ENV, [missing]: undefined })).toEqual([missing]);
        // Blank counts as missing too.
        expect(issuePaths({ ...WEB_PUSH_ENV, [missing]: '' })).toEqual([missing]);
      },
    );

    it('names both missing keys when only the subject is set', () => {
      expect(issuePaths({ WEB_PUSH_SUBJECT: 'mailto:no-reply@example.com' }).sort()).toEqual([
        'WEB_PUSH_VAPID_PRIVATE_KEY',
        'WEB_PUSH_VAPID_PUBLIC_KEY',
      ]);
    });
  });

  describe('the pair (decision 33: deleting on 403 is safe only because this holds)', () => {
    it('rejects a public key that is not derived from the private key', () => {
      expect(issueLines({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PUBLIC_KEY: OTHER_VAPID.publicKey })).toEqual([
        `WEB_PUSH_VAPID_PUBLIC_KEY: ${PAIR_MISMATCH}`,
      ]);
    });

    it('rejects halves of different pairs the other way round too', () => {
      expect(issueLines({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PRIVATE_KEY: OTHER_VAPID.privateKey })).toEqual([
        `WEB_PUSH_VAPID_PUBLIC_KEY: ${PAIR_MISMATCH}`,
      ]);
    });
  });

  describe('public key format', () => {
    it.each<[string, () => string]>([
      ['padded', () => `${VAPID.publicKey}=`],
      ['with standard-base64 characters', () => `${VAPID.publicKey.slice(0, 85)}+/`],
      ['64 bytes', () => point(0x04, 64)],
      ['a compressed point (33 bytes)', () => createECDH('prime256v1').generateKeys('base64url', 'compressed')],
      ['65 bytes starting 0x05', () => point(0x05)],
      ['garbage', () => 'not a key'],
    ])('rejects %s', (_label, key) => {
      expect(issueLines({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PUBLIC_KEY: key() })).toEqual([
        `WEB_PUSH_VAPID_PUBLIC_KEY: ${PUBLIC_FORMAT}`,
      ]);
    });
  });

  describe('private key format', () => {
    it.each<[string, () => string]>([
      ['31 bytes', () => b64(Buffer.from(VAPID.privateKey, 'base64url').subarray(1))],
      ['33 bytes', () => b64(Buffer.concat([Buffer.alloc(1), Buffer.from(VAPID.privateKey, 'base64url')]))],
      ['zero (not a valid scalar)', () => b64(Buffer.alloc(32))],
      ['above the curve order', () => b64(Buffer.alloc(32, 0xff))],
      ['padded', () => `${VAPID.privateKey}=`],
      ['a PEM', () => '-----BEGIN PRIVATE KEY-----\nMIGH\n-----END PRIVATE KEY-----'],
    ])('rejects %s', (_label, key) => {
      expect(issueLines({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PRIVATE_KEY: key() })).toEqual([
        `WEB_PUSH_VAPID_PRIVATE_KEY: ${PRIVATE_FORMAT}`,
      ]);
    });
  });

  it.each([
    'no-reply@example.com',
    'http://example.com',
    'mailto:',
    'mailto:no-reply',
    'ftp://example.com',
    'https://',
  ])('rejects WEB_PUSH_SUBJECT=%s', (subject) => {
    expect(issueLines({ ...WEB_PUSH_ENV, WEB_PUSH_SUBJECT: subject })).toEqual([
      'WEB_PUSH_SUBJECT: WEB_PUSH_SUBJECT must be a mailto: address or an https: URL',
    ]);
  });

  it('never echoes a key in the boot error', () => {
    const mismatch = bootError({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PUBLIC_KEY: OTHER_VAPID.publicKey });
    const malformed = bootError({ ...WEB_PUSH_ENV, WEB_PUSH_VAPID_PRIVATE_KEY: 'zzz-secret-looking-value-zzz' });

    for (const message of [mismatch, malformed]) {
      expect(message).toContain('WEB_PUSH_VAPID');
      expect(message).not.toContain(VAPID.privateKey);
      expect(message).not.toContain(VAPID.publicKey);
      expect(message).not.toContain(OTHER_VAPID.publicKey);
      expect(message).not.toContain('zzz-secret-looking-value-zzz');
    }
  });
});
