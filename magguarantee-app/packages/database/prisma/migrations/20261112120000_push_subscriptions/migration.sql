-- push_subscriptions — Web Push subscriptions of eksport / weryfikator browsers
-- (docs/35 stage 4, §5; decisions 16–18, 20–21). docs/12 «PushSubscription»,
-- docs/04 «PushSubscription».
--
-- One row per BROWSER push subscription (Push API `PushSubscription`): the
-- push-service `endpoint` (FCM / WNS / Mozilla autopush) and the two client
-- keys `p256dh` / `auth` the sender needs to encrypt a payload. The row belongs
-- to the browser, not to a person: `endpoint` is UNIQUE, and `userId` is the
-- LAST user who opened an eksport / weryfikator panel in that browser — the
-- panel upserts by `endpoint` and re-binds the row (decision 17), so a shared
-- office PC never shows the first user's pushes to the second. Recipients are
-- resolved at send time from users + roles (decision 16); no role here.
--
-- Written and read by the api push module (stage 5); until then nothing touches
-- the table. No updatedAt, no deletedAt (NOT in SOFT_DELETE_MODELS). Rows are
-- physically DELETEd: on logout (the web deletes its own row before
-- /auth/logout), when the push service answers 404 / 410 (decision 20), and by
-- `ON DELETE CASCADE` with a hard-deleted user — the same as refresh_tokens:
-- a subscription is a credential of one browser, not a business record.
--
-- Data-minimisation, non-negotiable: there are NO columns for notification
-- content (titles, bodies, delegation ids, plates, carrier names) or delivery
-- history, and none may be added — only the endpoint, the keys, the locale and
-- the user agent. `userAgent` is a support hint, truncated by the writer (api);
-- the CHECK below only caps it.
--
-- `locale` (UI language at subscribe time, decision 18) is TEXT NOT NULL with
-- NO default and deliberately NO CHECK: the list of locales lives in code
-- (apps/web/i18n/config.ts, today 'pl' | 'en'), Zod validates it in stage 5,
-- and the sender falls back to 'pl' on an unknown value. Adding a language must
-- not need a migration.
--
-- ADDITIVE, FORWARD-ONLY, NO BACKFILL: one new table, one unique index, one
-- index, one FK, five CHECK constraints. No existing table, column, type or row
-- changes. Safe on a filled database and safe to deploy BEFORE the stage-5
-- code: it runs in the CMD of the `api` image, and an older api image simply
-- ignores the table (Prisma only touches the models it was generated with).
-- Rolling the api back needs no DB step. DDL below identical to `prisma migrate
-- diff`; the CHECKs are hand-added (Prisma DSL cannot express them and does not
-- introspect them, so `migrate diff` stays empty).

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSuccessAt" TIMESTAMP(3),

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "push_subscriptions_userId_idx" ON "push_subscriptions"("userId");

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Hand-added CHECK constraints ──────────────────────────────────────────
-- Real endpoints are ~150–600 characters of URL-safe ASCII. 2048 is a generous
-- cap: a 2048-character ASCII value (~2 kB) still fits one entry of the unique
-- btree (limit ~2.7 kB). Counted in characters, not bytes — a NON-ASCII value
-- near the cap could still exceed the btree limit (error 54000), so the api's
-- Zod keeps the endpoint to URL characters (stage 5).
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscription_endpoint_length"
  CHECK (char_length("endpoint") BETWEEN 1 AND 2048);

-- Browsers only hand out https push-service URLs, and the sender POSTs to this
-- URL — never to a plain-http one. Case-sensitive, like the Zod rule (stage 5).
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscription_endpoint_https"
  CHECK ("endpoint" LIKE 'https://%');

-- An empty / whitespace-only key would fail the payload encryption on every
-- send. Exact base64url lengths (p256dh 65 bytes, auth 16 bytes) are Zod's job.
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscription_p256dh_not_blank"
  CHECK (btrim("p256dh", E' \t\n\r\f\x0B') <> '');

ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscription_auth_not_blank"
  CHECK (btrim("auth", E' \t\n\r\f\x0B') <> '');

-- The api truncates the User-Agent header to this length before writing.
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscription_user_agent_length"
  CHECK ("userAgent" IS NULL OR char_length("userAgent") <= 512);
