// Web Push contract (docs/35 §4.4, decisions 15–22, 32–37; docs/13 «Web Push»).
//
// Routes (all under `/api/v1/push`):
//   GET    /config         → PushConfigResponse
//   POST   /subscriptions  ← PushSubscribeBody   → PushSubscriptionDto
//   DELETE /subscriptions  ← PushUnsubscribeBody → 204
//   POST   /test                                  → PushTestResponse (202)
//
// The subscription is a browser credential: `endpoint` + `keys` let anyone
// with them push to that browser. The api never logs them (only the endpoint
// HOST) and never returns them.
//
// Why a host allowlist (decision 34): the server POSTs to whatever `endpoint`
// a client registers. Without the list a signed-in user could make the api
// call any URL (SSRF). The list is the push services of the browsers we
// support; a browser on another service cannot subscribe (400).

import { z } from 'zod';

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '../constants/locale';

// ─── Limits ────────────────────────────────────────────────

/** Longest accepted `endpoint`, in characters — the DB CHECK `push_subscription_endpoint_length`. */
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

/** `keys.p256dh`: an uncompressed P-256 point — 65 bytes, first byte `0x04`. */
export const PUSH_P256DH_BYTES = 65;

/** `keys.auth`: the 16-byte authentication secret. */
export const PUSH_AUTH_BYTES = 16;

/** Upper bound of an encoded key before decoding is even tried (88 = 65 bytes padded). */
const PUSH_KEY_MAX_CHARS = 128;

/** Machine code of the 404 when Web Push is not configured (no VAPID keys in env). */
export const PUSH_NOT_CONFIGURED = 'PUSH_NOT_CONFIGURED' as const;

// ─── Endpoint host allowlist ───────────────────────────────

/**
 * Hosts a subscription `endpoint` may point at (decision 34). A plain entry
 * matches that host exactly; `*.` matches any subdomain (dot-suffix), never
 * the bare domain. Compared case-insensitively on the host `new URL()` parses.
 *
 * - `fcm.googleapis.com` — Chrome, Opera, Samsung Internet (Firebase Cloud Messaging);
 * - `*.notify.windows.com` — Edge on Windows (WNS, e.g. `wns2-par02p.notify.windows.com`);
 * - `*.push.services.mozilla.com` — Firefox (autopush, `updates.push.services.mozilla.com`);
 * - `web.push.apple.com` — Safari.
 *
 * The api needs outbound HTTPS to exactly these (docs/16 «Web Push»).
 */
export const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  '*.notify.windows.com',
  '*.push.services.mozilla.com',
  'web.push.apple.com',
] as const;

/** True when `host` is one of {@link PUSH_SERVICE_HOSTS} (exact, or a subdomain of a `*.` entry). */
export function isAllowedPushServiceHost(host: string): boolean {
  const h = host.toLowerCase();
  return PUSH_SERVICE_HOSTS.some((pattern) => {
    if (!pattern.startsWith('*.')) return h === pattern;
    const suffix = pattern.slice(1); // '.notify.windows.com'
    return h.length > suffix.length && h.endsWith(suffix);
  });
}

/** Printable ASCII without the space: what a push-service URL is made of. */
const ENDPOINT_CHARS_RE = /^[\x21-\x7e]+$/;
const HTTPS_PREFIX = 'https://';

/**
 * Why `endpoint` is refused, or `null` when it is acceptable. The checks, in
 * order: length, printable ASCII (decision 34; also keeps the DB's character
 * limit a byte limit, docs/35 stage 4), the literal `https://` prefix (the DB
 * CHECK is case-sensitive), a parseable URL, no userinfo (`user@`), no
 * explicit port other than 443, and the host allowlist.
 */
export function pushEndpointProblem(endpoint: string): string | null {
  if (endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) {
    return `endpoint must be at most ${PUSH_ENDPOINT_MAX_LENGTH} characters`;
  }
  if (!ENDPOINT_CHARS_RE.test(endpoint)) return 'endpoint must be printable ASCII';
  if (!endpoint.startsWith(HTTPS_PREFIX)) return 'endpoint must start with https://';
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'endpoint must be a valid URL';
  }
  // `https://@host` parses with empty credentials — the raw authority is checked too.
  if (url.username !== '' || url.password !== '' || rawAuthority(endpoint).includes('@')) {
    return 'endpoint must not carry user info';
  }
  // WHATWG URL drops the default `:443`, so any remaining port is a different one.
  if (url.port !== '') return 'endpoint must use the default HTTPS port';
  if (!isAllowedPushServiceHost(url.hostname)) return 'endpoint host is not a supported push service';
  return null;
}

/** The authority of an `https://` URL as written: up to the first `/`, `?`, `#` or `\`. */
function rawAuthority(endpoint: string): string {
  const rest = endpoint.slice(HTTPS_PREFIX.length);
  const end = rest.search(/[/?#\\]/);
  return end === -1 ? rest : rest.slice(0, end);
}

/** A push-service URL a browser handed out (decision 34). */
export const PushEndpointSchema = z.string().superRefine((value, ctx) => {
  const problem = pushEndpointProblem(value);
  if (problem !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

// ─── base64url keys ────────────────────────────────────────

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_VALUE: ReadonlyMap<string, number> = new Map(
  [...BASE64URL_ALPHABET].map((ch, i) => [ch, i] as const),
);
const PADDED_BASE64URL_RE = /^([A-Za-z0-9_-]*)(={0,2})$/;

/**
 * `value` without its optional `=` padding, or `null` when the padding is
 * malformed (more than two `=`, `=` in the middle, or a padded length that is
 * not a multiple of 4). Browsers send unpadded base64url; padding is accepted
 * and normalised away (decision 34), so the stored value never carries it.
 */
export function stripBase64UrlPadding(value: string): string | null {
  const match = PADDED_BASE64URL_RE.exec(value);
  if (!match) return null;
  const body = match[1] ?? '';
  const padding = match[2] ?? '';
  if (padding.length > 0 && (body.length + padding.length) % 4 !== 0) return null;
  return body;
}

/**
 * Decodes UNPADDED base64url to bytes. `null` for a character outside the
 * alphabet, an impossible length (`length % 4 === 1`) or a non-canonical tail
 * (unused low bits of the last character set). Pure TypeScript — no `Buffer`,
 * no `atob` — so the same check runs in the browser and in Node.
 */
export function decodeBase64Url(value: string): Uint8Array | null {
  if (value.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((value.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const ch of value) {
    const sextet = BASE64URL_VALUE.get(ch);
    if (sextet === undefined) return null;
    buffer = ((buffer << 6) | sextet) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return (buffer & ((1 << bits) - 1)) === 0 ? out : null;
}

/** A base64url key of exactly `bytes` bytes (+ `check`); output = the unpadded string. */
function base64UrlKeySchema(
  bytes: number,
  message: string,
  check: (decoded: Uint8Array) => boolean = () => true,
) {
  return z
    .string()
    .max(PUSH_KEY_MAX_CHARS, message)
    .transform((value, ctx) => {
      const body = stripBase64UrlPadding(value);
      const decoded = body === null ? null : decodeBase64Url(body);
      if (body === null || decoded === null || decoded.length !== bytes || !check(decoded)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        return z.NEVER;
      }
      return body;
    });
}

/** First byte of an uncompressed elliptic-curve point (SEC 1 §2.3.3). */
const UNCOMPRESSED_POINT_PREFIX = 0x04;

/** `PushSubscription.getKey('p256dh')` / `.toJSON().keys` of the browser. */
export const PushSubscriptionKeysSchema = z
  .object({
    p256dh: base64UrlKeySchema(
      PUSH_P256DH_BYTES,
      'keys.p256dh must be base64url of an uncompressed P-256 point (65 bytes, first 0x04)',
      (decoded) => decoded[0] === UNCOMPRESSED_POINT_PREFIX,
    ),
    auth: base64UrlKeySchema(PUSH_AUTH_BYTES, 'keys.auth must be base64url of 16 bytes'),
  })
  .strict();
export type PushSubscriptionKeys = z.infer<typeof PushSubscriptionKeysSchema>;

// ─── Request bodies ────────────────────────────────────────

/**
 * `POST /push/subscriptions`. Exactly these fields (strict): pick them from
 * `PushSubscription.toJSON()` — its `expirationTime` is not accepted.
 * `locale` — the UI language at subscribe time; absent → `pl`, anything
 * outside {@link SUPPORTED_LOCALES} → 400. The User-Agent is NOT a body field:
 * the api reads the request header.
 */
export const PushSubscribeBodySchema = z
  .object({
    endpoint: PushEndpointSchema,
    keys: PushSubscriptionKeysSchema,
    locale: z.enum(SUPPORTED_LOCALES).default(DEFAULT_LOCALE),
  })
  .strict();
export type PushSubscribeBody = z.infer<typeof PushSubscribeBodySchema>;

/**
 * `DELETE /push/subscriptions`. Only bounded, not allowlisted: deleting is
 * harmless, and a row registered under an older allowlist must stay
 * removable at sign-out.
 */
export const PushUnsubscribeBodySchema = z
  .object({
    endpoint: z.string().min(1).max(PUSH_ENDPOINT_MAX_LENGTH),
  })
  .strict();
export type PushUnsubscribeBody = z.infer<typeof PushUnsubscribeBodySchema>;

// ─── Responses ─────────────────────────────────────────────

/**
 * `GET /push/config`. The VAPID public key is served at run time, so the web
 * build needs no `NEXT_PUBLIC_*` for it (docs/35 §4.4). Push off (no VAPID in
 * env) → `{ enabled: false, vapidPublicKey: null }`: the web hides the card.
 */
export const PushConfigResponseSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(true), vapidPublicKey: z.string().min(1) }),
  z.object({ enabled: z.literal(false), vapidPublicKey: z.null() }),
]);
export type PushConfigResponse = z.infer<typeof PushConfigResponseSchema>;

/** `POST /push/subscriptions` → 200. Never the endpoint or the keys. */
export const PushSubscriptionDtoSchema = z.object({
  id: z.string(),
  locale: z.enum(SUPPORTED_LOCALES),
  createdAt: z.string().datetime(),
  /** The re-bind just made (decision 17). */
  lastSeenAt: z.string().datetime(),
  /** Last push the push service accepted; `null` — none yet. */
  lastSuccessAt: z.string().datetime().nullable(),
});
export type PushSubscriptionDto = z.infer<typeof PushSubscriptionDtoSchema>;

/** `POST /push/test` → 202. `queued` — subscriptions of the caller a test push was queued for. */
export const PushTestResponseSchema = z.object({
  queued: z.number().int().nonnegative(),
});
export type PushTestResponse = z.infer<typeof PushTestResponseSchema>;

// ─── What the service worker receives ──────────────────────

/**
 * The JSON payload of every push (decisions 15, 18, 35). The service worker
 * shows `title` / `body` as a system notification with `tag` (a repeat for the
 * same wyjazd replaces the notification) and opens `url` (same-origin path) on
 * click. No other personal data: the vehicle label and the carrier name are
 * inside `body`, nothing else.
 */
export const PushNotificationPayloadSchema = z
  .object({
    title: z.string().min(1),
    body: z.string(),
    url: z.string().startsWith('/'),
    tag: z.string().min(1),
  })
  .strict();
export type PushNotificationPayload = z.infer<typeof PushNotificationPayloadSchema>;
