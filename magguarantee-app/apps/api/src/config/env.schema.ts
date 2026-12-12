import { createECDH } from 'node:crypto';

import { z } from 'zod';

/** "" / whitespace-only → undefined, so "blank in .env" == "absent". */
const blankToUndefined = (v: unknown): unknown =>
  typeof v === 'string' && v.trim() === '' ? undefined : v;

/** The three keys that switch Web Push on — all of them or none (docs/35 decision 21). */
const WEB_PUSH_KEYS = [
  'WEB_PUSH_VAPID_PUBLIC_KEY',
  'WEB_PUSH_VAPID_PRIVATE_KEY',
  'WEB_PUSH_SUBJECT',
] as const;

/** Unpadded base64url — what `web-push generate-vapid-keys` prints and what web-push accepts. */
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
/** VAPID public key: an uncompressed P-256 point. */
const VAPID_PUBLIC_KEY_BYTES = 65;
const VAPID_PRIVATE_KEY_BYTES = 32;
const UNCOMPRESSED_POINT_PREFIX = 0x04;

/** Bytes of an unpadded base64url value, or `null` when it is not one. */
function base64UrlBytes(value: string): Buffer | null {
  return BASE64URL_RE.test(value) ? Buffer.from(value, 'base64url') : null;
}

/**
 * The VAPID public key derived from `privateKey` (raw 32 bytes, P-256), or
 * `null` when the scalar is not a valid private key. Not swallowed: the caller
 * turns `null` into a validation issue with a fixed message — crypto's own
 * message would describe the input.
 */
function vapidPublicKeyOf(privateKey: Buffer): Buffer | null {
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(privateKey);
    return ecdh.getPublicKey();
  } catch {
    return null;
  }
}

/**
 * Format and consistency of a COMPLETE Web Push set. Every message is fixed
 * text: a key value never reaches the boot log.
 *
 * The pair check is what makes decision 33 safe — a push service answering
 * 403 means "another VAPID key" and the sender deletes the subscription. With a
 * mismatched pair EVERY send would get 403 and the first wyjazd would wipe all
 * subscriptions; checked here, a mismatch stops the boot instead.
 */
function checkWebPushKeys(
  env: { WEB_PUSH_VAPID_PUBLIC_KEY?: string; WEB_PUSH_VAPID_PRIVATE_KEY?: string; WEB_PUSH_SUBJECT?: string },
  ctx: z.RefinementCtx,
): void {
  const issue = (key: (typeof WEB_PUSH_KEYS)[number], message: string): void => {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
  };
  const publicKey =
    env.WEB_PUSH_VAPID_PUBLIC_KEY === undefined ? null : base64UrlBytes(env.WEB_PUSH_VAPID_PUBLIC_KEY);
  const publicOk =
    publicKey !== null &&
    publicKey.length === VAPID_PUBLIC_KEY_BYTES &&
    publicKey[0] === UNCOMPRESSED_POINT_PREFIX;
  if (env.WEB_PUSH_VAPID_PUBLIC_KEY !== undefined && !publicOk) {
    issue(
      'WEB_PUSH_VAPID_PUBLIC_KEY',
      'WEB_PUSH_VAPID_PUBLIC_KEY must be unpadded base64url of an uncompressed P-256 point (65 bytes, first 0x04)',
    );
  }
  const privateKey =
    env.WEB_PUSH_VAPID_PRIVATE_KEY === undefined ? null : base64UrlBytes(env.WEB_PUSH_VAPID_PRIVATE_KEY);
  const derived =
    privateKey !== null && privateKey.length === VAPID_PRIVATE_KEY_BYTES ? vapidPublicKeyOf(privateKey) : null;
  if (env.WEB_PUSH_VAPID_PRIVATE_KEY !== undefined && derived === null) {
    issue(
      'WEB_PUSH_VAPID_PRIVATE_KEY',
      'WEB_PUSH_VAPID_PRIVATE_KEY must be unpadded base64url of a 32-byte P-256 private key',
    );
  }
  if (publicOk && publicKey !== null && derived !== null && !derived.equals(publicKey)) {
    issue(
      'WEB_PUSH_VAPID_PUBLIC_KEY',
      'WEB_PUSH_VAPID_PUBLIC_KEY is not the public half of WEB_PUSH_VAPID_PRIVATE_KEY',
    );
  }
  if (env.WEB_PUSH_SUBJECT !== undefined && !isVapidSubject(env.WEB_PUSH_SUBJECT)) {
    issue('WEB_PUSH_SUBJECT', 'WEB_PUSH_SUBJECT must be a mailto: address or an https: URL');
  }
}

/** `mailto:<address>` or an `https:` URL with a host — the two forms RFC 8292 §2.1 allows. */
function isVapidSubject(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === 'mailto:') return /^[^@\s]+@[^@\s]+$/u.test(url.pathname);
  return url.protocol === 'https:' && url.hostname !== '';
}

/**
 * Environment variables schema.
 * Validated at NestJS bootstrap via ConfigModule.forRoot({ validate }).
 *
 * Phase 1: auth slice. Two distinct JWT secrets, bcrypt rounds, mail
 * provider config. See docs/15-auth-strategy.md and docs/16-jobs-and-integrations.md.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('info'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  WEB_URL: z.string().url().default('http://localhost:3000'),

  // ── Reverse-proxy hop count ────────────────────────────
  // Express `trust proxy`. Says how many proxies sit between the client and
  // this process, which decides WHICH entry of `X-Forwarded-For` becomes
  // `req.ip` — and therefore the address written to the audit log and used as
  // the ThrottlerGuard bucket key.
  //
  //   1 = dev / staging: Caddy is the only proxy.
  //   2 = production: the box sits behind the myfloat corporate nginx, so the
  //       chain is browser → nginx → Caddy → api.
  //
  // Set too LOW and every request is attributed to the nearest proxy: one
  // shared rate-limit bucket for all users and a useless audit trail. Set too
  // HIGH and a client can forge its own address by sending an X-Forwarded-For
  // header of its own, because the hop it injects is counted as trusted. Keep
  // it exactly equal to the real number of hops.
  //
  // Correctness also assumes each proxy in the chain OVERWRITES the header
  // rather than appending to a client-supplied one — see the nginx vhost
  // requirements in docs/23-prod-deployment-runbook.md#33-caddy.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),

  // ── Google Chat wyjazd-notification webhook ───────────
  // Incoming-webhook URL of the standing "wyjazdy" Chat space. When UNSET
  // the chat processor no-ops silently (completes the job, logs a skip) so
  // dev / test / Mailhog environments don't fail. Follows the optional-secret
  // pattern of the GPS vendor keys — empty in dev, populated in prod.
  // See docs/16-jobs-and-integrations.md#google-chat-notifications.
  // `.env.example` ships an empty value — coerce "" → undefined so the
  // optional URL validator treats "blank in dev" the same as "absent".
  GOOGLE_CHAT_WYJAZD_WEBHOOK_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional(),
  ),

  // ── JWT ────────────────────────────────────────────────
  // Two DISTINCT secrets per docs/15-auth-strategy.md#access-vs-refresh.
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  // ── Password hashing ───────────────────────────────────
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),

  // ── Mail ───────────────────────────────────────────────
  // Dev/staging: SMTP → Mailhog (default). Production: Gmail API
  // (`MAIL_PROVIDER=gmail`) per docs/16-jobs-and-integrations.md. The provider
  // is selected at runtime in MailModule; the `GMAIL_*` secrets below are
  // required ONLY when `MAIL_PROVIDER=gmail` (enforced by superRefine).
  MAIL_PROVIDER: z.enum(['smtp', 'gmail']).default('smtp'),
  MAIL_SMTP_HOST: z.string().default('localhost'),
  MAIL_SMTP_PORT: z.coerce.number().int().positive().default(1025),
  MAIL_FROM: z.string().default('no-reply@example.com'),
  // Optional hosted logo for the transactional-email header (docs/22-email-design.md).
  // When set, templates render it as a 170px-wide <img alt="myfloat">; when
  // blank (dev/Mailhog, tests) the header falls back to a self-contained text
  // wordmark so no remote asset is fetched. Recommended prod value:
  // https://www.example.com/img/logo.png. Blank ("") is coerced to undefined so
  // "blank in dev" == "absent". The mail templates read this directly from
  // process.env (a pure presentation constant), so validation here is advisory.
  MAIL_LOGO_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional(),
  ),
  // Recipient of the Approver over-threshold confirmation-request email
  // (auto-sent at verification when the dopłata crosses the auth threshold).
  // Default = the production director address; override on dev/staging stands so
  // test clicks don't email the real director. Phase 9 may move this to
  // AppConfig (admin-editable without redeploy) — see
  // docs/16-jobs-and-integrations.md.
  APPROVER_EMAIL: z.string().email().default('approver@example.com'),

  // ── Gmail API (production provider — OAuth 2.0) ─────────
  // Production sends via the Gmail API authenticated as ONE Workspace mailbox
  // through OAuth 2.0 (authorization-code + a long-lived refresh token), NOT
  // Domain-Wide Delegation — chosen for least-privilege (a leaked token can
  // send as one mailbox, not the whole domain). Empty in dev/staging `.env`
  // (Mailhog path); `""` is coerced to undefined so blank-in-dev == absent.
  // The superRefine below upgrades the OAuth trio + GMAIL_FROM to required when
  // MAIL_PROVIDER=gmail. Get GMAIL_OAUTH_REFRESH_TOKEN once via
  // `npm run gmail:token`. See docs/16-jobs-and-integrations.md.
  GMAIL_OAUTH_CLIENT_ID: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  GMAIL_OAUTH_CLIENT_SECRET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  GMAIL_OAUTH_REFRESH_TOKEN: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  // From header shown to recipients. May be the OAuth mailbox itself or one of
  // its aliases (a valid send-as of that mailbox, e.g. magguarantee@example.com).
  GMAIL_FROM: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  // ── Google SSO (docs/24, трек A) ──
  // Employees may sign in with Google. It only proves who is asking: the account
  // and its role are created here by an admin.
  //
  // GOOGLE_OAUTH_CLIENT_ID is the *Web application* client from the company GCP
  // project — the SAME id the browser bundle is built with
  // (NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID), because it is what the `aud` claim of
  // the incoming id_token must equal. It is a public value, not a secret; there
  // is deliberately no client SECRET here, since the front-side GIS flow never
  // exchanges an authorization code (docs/24 decision #5).
  //
  // Blank == absent (same `z.preprocess` idiom as the optional keys above), and
  // absent means the Google path is simply off: `POST /auth/google` answers 503
  // and everything else — password + 2FA — keeps working. That is what makes a
  // dev or test environment able to boot without any GCP setup.
  GOOGLE_OAUTH_CLIENT_ID: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().optional(),
  ),
  // Workspace domain the `hd` claim must equal. Blank = no single company
  // domain: any account whose address Google itself vouches for (a Workspace
  // account or @gmail.com) is accepted as an IDENTITY — access still needs an
  // account created here by an admin.
  SSO_ALLOWED_HD: z.string().trim().toLowerCase().default(''),

  // ── App URL (used for deeplinks in transactional emails) ──
  // Same value as WEB_URL today; kept as a separate key so we can later
  // point email links at a different host (e.g. a public mirror) without
  // touching the CORS-driven WEB_URL.
  APP_URL: z.string().url().default('http://localhost:3000'),

  // ── S3 / object storage (MinIO in dev) ────────────────
  // Document uploads (carrier / vehicle / trailer / driver / claim attachments). Per
  // docs/16-jobs-and-integrations.md#файловое-хранилище--s3.
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1),

  // ── GPS tracker (Phase 2 skeleton) ────────────────────
  // Per docs/16-jobs-and-integrations.md#gps-tracker-статус-ожидает-доступа-к-api.
  // Mock provider is the default until myfloat supplies real credentials.
  GPS_PROVIDER: z.enum(['mock', 'vendor']).default('mock'),
  GPS_VENDOR_BASE_URL: z.string().default(''),
  GPS_VENDOR_API_KEY: z.string().default(''),
  GPS_POLL_INTERVAL_SEC: z.coerce.number().int().positive().default(90),
  GPS_CACHE_TTL_SEC: z.coerce.number().int().positive().default(300),

  // ── Feature flags / testing ────────────────────────────
  // ALLOW_PAST_DEPARTURE — default false = ENFORCE in prod (a carrier may NOT
  // register a wyjazd whose `departureAt` is in the past). Set true ONLY in
  // dev/test/e2e to allow backdated departures (fixture dates).
  //
  // NOTE on coercion: a bare `z.coerce.boolean()` is a footgun here — it maps
  // ANY non-empty string (including the literal "false") to `true`, so
  // `ALLOW_PAST_DEPARTURE=false` in `.env` would silently ENABLE the bypass.
  // We therefore preprocess the raw string explicitly (the same `z.preprocess`
  // precedent used for the optional URL/secret keys above): only "true"/"1"
  // (case-insensitive) mean true; "", "false", "0", or an absent value mean
  // false. This keeps the literal `.env` value semantics intact.
  ALLOW_PAST_DEPARTURE: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      return s === 'true' || s === '1';
    }
    return false;
  }, z.boolean().default(false)),

  // ── Guarantee Watchdog (plan §6) ───────────────────────
  // Daily cron (07:10 Warsaw) that reminds carriers/opiekuni to report a wyjazd
  // within N Polish working days of a guaranteed vehicle's last return and
  // records violations. Numbers may change per договор — env is cheaper than a
  // migration.
  //
  // GUARANTEE_WATCHDOG_ENABLED — kill-switch. Same explicit-coercion pattern as
  // `ALLOW_PAST_DEPARTURE`: a bare `z.coerce.boolean()` maps the literal string
  // "false" to `true`, so we preprocess by hand — only "true"/"1" mean enabled;
  // "", "false", "0", or absent mean... enabled too, because the DEFAULT is on.
  // The coercion here only distinguishes an explicit falsy value from a truthy
  // one; the `.default(true)` handles the absent case.
  GUARANTEE_WATCHDOG_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // Working days from the anchor (last return / agreement-enable) to the wyjazd
  // deadline. Default 10 (plan §1).
  GUARANTEE_DEADLINE_WORKING_DAYS: z.coerce.number().int().min(1).max(60).default(10),

  // Reminder offsets (working days before the deadline), as a CSV string.
  // Default "3,1" → remind at D-3 and D-1 (plan §1/§5). Parsed + validated to a
  // sorted, positive, de-duplicated `number[]`. An empty/blank value yields the
  // default offsets.
  GUARANTEE_REMINDER_OFFSETS: z.preprocess(
    (v) => {
      if (Array.isArray(v)) return v;
      if (typeof v !== 'string' || v.trim() === '') return [3, 1];
      return v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => Number(s));
    },
    z
      .array(z.number().int().positive())
      .min(1)
      .transform((arr) => Array.from(new Set(arr)).sort((a, b) => b - a)),
  ),

  // ── Vehicle-removal alert (vehicle-status rework, Step B) ──
  // Daily cron (07:20 Europe/Warsaw, staggered after the watchdog's 07:10) that
  // emails ALL active admins the list of LIVE vehicles whose derived lifecycle
  // status is `do_usuniecia` (idle ≥29 calendar days — the threshold itself is a
  // SHARED constant, NOT env). Re-sends every N days until the vehicle leaves
  // that bucket.
  //
  // VEHICLE_REMOVAL_ALERT_ENABLED — kill-switch. Same explicit-coercion pattern
  // as `GUARANTEE_WATCHDOG_ENABLED`: a bare `z.coerce.boolean()` maps the literal
  // "false" to `true`, so we preprocess by hand — only "true"/"1" mean enabled;
  // "", "false", "0", or absent fall through to the `.default(true)`.
  VEHICLE_REMOVAL_ALERT_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // Calendar days between repeated admin digests for a still-`do_usuniecia`
  // vehicle. Default 3 (email all admins every 3 days).
  VEHICLE_REMOVAL_ALERT_REPEAT_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(90)
    .default(3),

  // ── Document-expiry alert (docs/30 §3 rows 7, 9, decisions C, D) ──
  // Daily cron (07:30 Europe/Warsaw, staggered after the vehicle-removal alert's
  // 07:20) that mails one digest per carrier and one per opiekun when an
  // approved, effective document file reaches a deeper expiry stage. The
  // thresholds are the SHARED `DOCUMENT_ALERT_THRESHOLDS` (same as `GET
  // /alerts`), NOT env.
  //
  // DOCUMENT_EXPIRY_ALERT_ENABLED — kill-switch, default ON (decision D). Same
  // explicit-coercion pattern as `VEHICLE_REMOVAL_ALERT_ENABLED`: only
  // "true"/"1" mean enabled; any other non-empty value disables; "" or absent
  // fall through to the `.default(true)`.
  DOCUMENT_EXPIRY_ALERT_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // ── Low-km alert (docs/31 §3 п. 12, §5.4, 2026-11-04) ──
  // Daily cron (13:00 Europe/Warsaw — after the weryfikator has filled
  // yesterday; clear of the 07:00–07:30 crons) that mails every planista his
  // vehicles' unexplained low-km days of the last 7 days. The threshold is
  // `app_config.km_low_threshold` (KontrolaConfigService), NOT env.
  //
  // LOW_KM_ALERT_ENABLED — kill-switch, default ON. Same explicit-coercion
  // pattern as `DOCUMENT_EXPIRY_ALERT_ENABLED`: only "true"/"1" mean enabled;
  // any other non-empty value disables; "" or absent fall through to the
  // `.default(true)`.
  LOW_KM_ALERT_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // ── Stale-wyjazd auto-cancel (docs/33 §4.1, decision 23, 2026-11-06) ──
  // Daily cron (06:55 Europe/Warsaw — before the watchdog's 07:10, so the
  // watchdog sees the cancelled wyjazdy the same morning) that cancels every
  // `zgloszony` wyjazd still hanging one full Polish working day after its
  // planned day (`auto_stale`) and mails carrier / opiekun / planista. The
  // grace window is `app_config.delegation_stale_grace_working_days`, NOT env.
  //
  // DELEGATION_STALE_CANCEL_ENABLED — kill-switch, default ON (no Komodo step
  // needed). Same explicit-coercion pattern as `LOW_KM_ALERT_ENABLED`: only
  // "true"/"1" mean enabled; any other non-empty value disables; "" or absent
  // fall through to the `.default(true)`.
  DELEGATION_STALE_CANCEL_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // ── Token cleanup (2026-08-14 logging audit, items 11 + 14) ──
  // Daily cron (03:30 Europe/Warsaw) that hard-deletes refresh tokens expired or
  // revoked more than 30 days ago and prunes `email_logs` rows older than
  // EMAIL_LOG_RETENTION_DAYS. Each step writes a `system.*` audit row.
  //
  // TOKEN_CLEANUP_ENABLED — kill-switch, same explicit-coercion pattern as
  // `GUARANTEE_WATCHDOG_ENABLED`: only "true"/"1" enable; "false"/"0" disable;
  // ""/absent fall through to the `.default(true)`.
  TOKEN_CLEANUP_ENABLED: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === '') return undefined; // fall through to default(true)
      return s === 'true' || s === '1';
    }
    return undefined;
  }, z.boolean().default(true)),

  // Days an `email_logs` delivery row is kept before the cleanup cron deletes
  // it. Default 180 (half a year of "did the carrier get the decision mail?").
  EMAIL_LOG_RETENTION_DAYS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(180),

  // ── Ops alerts (2026-08-14 logging audit, item 6) ─────
  // Google Chat incoming-webhook URL of the OPS space (NOT the wyjazdy space).
  // Receives final BullMQ job failures, cron crashes and Redis/queue connection
  // errors, rate-limited to one message per alert key per 10 minutes. UNSET →
  // alerts are log-only. The URL embeds the webhook key — it is a secret and is
  // never logged. Blank is coerced to undefined like the other optional URLs.
  OPS_ALERT_WEBHOOK_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional(),
  ),

  // ── Web Push (docs/16-jobs-and-integrations.md#web-push, docs/35 §3) ──
  // VAPID identity of THIS deployment (decision 21). All three or none
  // (superRefine below): all blank == push is off — `GET /push/config` says
  // `enabled: false`, the subscribe / test routes answer 404, the queue no-ops
  // and the app boots normally (the dev / test default). A half-filled set
  // fails the boot. Staging and prod have DIFFERENT pairs; changing a pair
  // voids every subscription of that deployment (users re-enable push).
  //
  // Generate: `npx web-push generate-vapid-keys` (outside the checkout).
  //
  // Public half, unpadded base64url (87 chars) — the web reads it at run time
  // through `GET /push/config`. Not a secret.
  WEB_PUSH_VAPID_PUBLIC_KEY: z.preprocess(blankToUndefined, z.string().optional()),
  // SECRET half, unpadded base64url (43 chars). Must derive the public key
  // above (checked at boot — decision 33).
  WEB_PUSH_VAPID_PRIVATE_KEY: z.preprocess(blankToUndefined, z.string().optional()),
  // Contact for the push services (RFC 8292): `mailto:no-reply@example.com`
  // (decision 24) or an https: URL.
  WEB_PUSH_SUBJECT: z.preprocess(blankToUndefined, z.string().optional()),
}).superRefine((env, ctx) => {
  // Gmail secrets are required only when the Gmail provider is selected — keeps
  // dev/staging `.env` (Mailhog) clean while still failing fast at boot in prod
  // if a credential is missing (rather than at first send). Mirrors the GPS
  // optional-secret precedent.
  if (env.MAIL_PROVIDER === 'gmail') {
    for (const key of [
      'GMAIL_OAUTH_CLIENT_ID',
      'GMAIL_OAUTH_CLIENT_SECRET',
      'GMAIL_OAUTH_REFRESH_TOKEN',
      'GMAIL_FROM',
    ] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required when MAIL_PROVIDER=gmail`,
        });
      }
    }
  }

  // Web Push: all three keys or none — an issue on EACH missing key, so the
  // boot error names exactly what to fill in.
  const webPushSet = WEB_PUSH_KEYS.filter((key) => env[key] !== undefined);
  if (webPushSet.length > 0 && webPushSet.length < WEB_PUSH_KEYS.length) {
    for (const key of WEB_PUSH_KEYS) {
      if (env[key] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required when any of ${WEB_PUSH_KEYS.join(', ')} is set`,
        });
      }
    }
  }
  checkWebPushKeys(env, ctx);
});

export type Env = z.infer<typeof envSchema>;

export const validateEnv = (raw: Record<string, unknown>): Env => {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return parsed.data;
};
