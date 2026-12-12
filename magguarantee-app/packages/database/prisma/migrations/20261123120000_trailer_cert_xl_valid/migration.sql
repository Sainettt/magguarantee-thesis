-- Certyfikat XL of a trailer: 3 states instead of Tak / Nie, and the
-- certificate file loses its expiry date (owner decisions 2026-11-23).
-- docs/12 «Trailer» / «TrailerAttachment» + «Миграции», docs/04 «Trailer».
--
-- The flag becomes «Brak» / «Jest, ważny» / «Jest, nieważny»:
--   "certXl" NULL / false               → «Brak» (NULL = not filled in)
--   "certXl" true, "certXlValid" true   → «Jest, ważny»
--   "certXl" true, "certXlValid" false  → «Jest, nieważny»
-- `certXl` keeps its meaning and is NOT changed; validity moves from the file
-- date to the new trailer column `certXlValid`. The `cert_xl` file has no
-- expiry any more: the shared `DOCUMENT_EXPIRY_RULE.trailer.cert_xl` becomes
-- `none` in the same release (api never stores a date, no alerts / cron).
--
-- Forward-only, written for a FILLED database. Four steps, in Postgres'
-- implicit transaction (no BEGIN / COMMIT) — all or nothing:
--
--   1. DDL (= `prisma migrate diff`, schema HEAD → new): "trailers"
--      ."certXlValid" BOOLEAN, nullable, no DEFAULT (metadata-only change).
--
--   2. Backfill — every trailer with "certXl" = true, SOFT-DELETED ONES TOO
--      (so the CHECK in step 4 holds on every row): take its live
--      ("deletedAt" IS NULL), `approved`, `cert_xl` attachments that have an
--      "expiresAt"; max("expiresAt") >= today in Europe/Warsaw → true,
--      otherwise → false. "Otherwise" = the newest date is in the past, OR
--      there is no such file at all (no file / only pending / rejected /
--      deleted / approved but undated). Today = `(now() AT TIME ZONE
--      'Europe/Warsaw')::date` — independent of the session TimeZone; a
--      certificate expiring today counts as valid. Trailers with "certXl"
--      NULL / false stay NULL.
--
--   3. One UPDATE on "trailer_attachments", category `cert_xl` (the enum's
--      only value — i.e. every row): "expiresAt", "expiryNoticeStage",
--      "expiryNoticeFor" → NULL — the same three columns that
--      20261112150000_vehicle_attachment_expiry_cleared cleared for vehicle
--      files. Every status, soft-deleted rows included (a restored file must
--      not bring a date back). Runs AFTER step 2, which reads the dates.
--
--   4. CHECK "trailer_cert_xl_valid_when_cert_xl"
--        (("certXl" IS TRUE) = ("certXlValid" IS NOT NULL))
--      — `certXlValid` is set exactly when `certXl` is true. Added VALID: after
--      step 2 every row satisfies it (certXl true → set, else → still NULL).
--
-- `updatedAt` is NOT bumped on either table (a data-migration write, not a
-- user edit — same as 20261112150000); nothing goes to audit_log. The pre-check
-- output below is the only record of the cleared dates besides the backup.
--
-- KEPT on purpose: the columns "expiresAt" / "expiryNoticeStage" /
-- "expiryNoticeFor" on "trailer_attachments" and the partial index
-- "TrailerAttachment_live_approved_expiresAt_idx" — the shared document
-- lifecycle code reads the same columns on all four attachment tables. No
-- CHECK ("expiresAt" IS NULL): per docs/30 the date rule lives in code.
-- The docs/37 mark `certXlFile` in "trailers"."pendingFields" is not touched.
--
-- ── What the api must do from this release on ───────────────────────────────
-- Every write of "certXl" writes "certXlValid" in the SAME statement:
-- certXl = true → certXlValid true / false; certXl NULL / false → certXlValid
-- NULL. Otherwise Postgres rejects the row (23514 check_violation).
--
-- ── Deploy window / rollback of this release ────────────────────────────────
-- The previous api image does not know "certXlValid": once this migration has
-- run, its trailer create / edit with «Certyfikat XL: Tak» fails on the CHECK
-- (other trailer writes are fine). Window = old container still serving after
-- the new one migrated (seconds). Image rollback ⇒ first drop the CHECK; the
-- column may stay (the old Prisma client never selects it):
--   ALTER TABLE "trailers" DROP CONSTRAINT "trailer_cert_xl_valid_when_cert_xl";
-- The old image also has rule `required` for `cert_xl`: every XL file shows
-- «brak daty». The cleared dates come back only from the pre-deploy backup.
-- Full schema rollback (loses the ważny / nieważny answers):
--   ALTER TABLE "trailers" DROP CONSTRAINT "trailer_cert_xl_valid_when_cert_xl";
--   ALTER TABLE "trailers" DROP COLUMN "certXlValid";
--   + delete this row from "_prisma_migrations".
--
-- ── Pre-check on prod — read-only, BEFORE the deploy ────────────────────────
-- (via preprod-parity-agent, a row in docs/27). Save the output. Day-sensitive:
-- a certificate whose date passes between the pre-check and the deploy moves
-- from `will_be_valid` to `will_be_invalid_past`.
--
-- (a) What step 2 will write, per trailer with certXl = true:
--
--   WITH f AS (
--     SELECT (t."deletedAt" IS NOT NULL) AS deleted,
--            (SELECT max(a."expiresAt") FROM "trailer_attachments" a
--              WHERE a."trailerId" = t."id" AND a."category" = 'cert_xl'
--                AND a."status" = 'approved' AND a."deletedAt" IS NULL
--                AND a."expiresAt" IS NOT NULL)                 AS max_exp,
--            EXISTS (SELECT 1 FROM "trailer_attachments" a
--              WHERE a."trailerId" = t."id" AND a."category" = 'cert_xl'
--                AND a."status" = 'approved' AND a."deletedAt" IS NULL) AS has_approved
--       FROM "trailers" t
--      WHERE t."certXl" IS TRUE)
--   SELECT deleted,
--          count(*)                                                    AS cert_xl_true,
--          count(*) FILTER (WHERE max_exp >= (now() AT TIME ZONE 'Europe/Warsaw')::date) AS will_be_valid,
--          count(*) FILTER (WHERE max_exp <  (now() AT TIME ZONE 'Europe/Warsaw')::date) AS will_be_invalid_past,
--          count(*) FILTER (WHERE max_exp IS NULL AND has_approved)    AS will_be_invalid_undated,
--          count(*) FILTER (WHERE max_exp IS NULL AND NOT has_approved) AS will_be_invalid_no_file
--     FROM f GROUP BY 1 ORDER BY 1;
--
-- (b) What step 3 will clear (`with_date` / `with_notice` → 0, `files` same):
--
--   SELECT "status", ("deletedAt" IS NOT NULL)                      AS deleted,
--          count(*)                                                 AS files,
--          count(*) FILTER (WHERE "expiresAt" IS NOT NULL)          AS with_date,
--          count(*) FILTER (WHERE "expiryNoticeStage" IS NOT NULL
--                              OR "expiryNoticeFor" IS NOT NULL)    AS with_notice
--     FROM "trailer_attachments"
--    WHERE "category" = 'cert_xl'
--    GROUP BY 1, 2
--    ORDER BY 1, 2;
--
-- ── Post-deploy check (staging, then prod) ──────────────────────────────────
-- Expected: 0, 0, `t`; and the split = pre-check (a): valid = will_be_valid,
-- invalid = the three will_be_invalid_* together, per `deleted`.
--
--   SELECT count(*) FROM "trailers"
--    WHERE ("certXl" IS TRUE) <> ("certXlValid" IS NOT NULL);
--   SELECT count(*) FROM "trailer_attachments"
--    WHERE "expiresAt" IS NOT NULL
--       OR "expiryNoticeStage" IS NOT NULL
--       OR "expiryNoticeFor" IS NOT NULL;
--   SELECT convalidated FROM pg_constraint
--    WHERE conname = 'trailer_cert_xl_valid_when_cert_xl';
--   SELECT ("deletedAt" IS NOT NULL) AS deleted, "certXlValid", count(*)
--     FROM "trailers" WHERE "certXl" IS TRUE GROUP BY 1, 2 ORDER BY 1, 2;

-- ── 1. New column ───────────────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "trailers" ADD COLUMN     "certXlValid" BOOLEAN;

-- ── 2. Backfill from the newest live approved file date ─────────────────────
-- max() over no rows is NULL → `NULL >= today` is NULL → COALESCE → false.
UPDATE "trailers" t
   SET "certXlValid" = COALESCE(
         (SELECT max(a."expiresAt") >= (now() AT TIME ZONE 'Europe/Warsaw')::date
            FROM "trailer_attachments" a
           WHERE a."trailerId" = t."id"
             AND a."category" = 'cert_xl'
             AND a."status" = 'approved'
             AND a."deletedAt" IS NULL
             AND a."expiresAt" IS NOT NULL),
         false)
 WHERE t."certXl" IS TRUE
   AND t."certXlValid" IS NULL;

-- ── 3. The XL certificate file has no expiry any more ───────────────────────
UPDATE "trailer_attachments"
   SET "expiresAt" = NULL, "expiryNoticeStage" = NULL, "expiryNoticeFor" = NULL
 WHERE "category" = 'cert_xl'
   AND ("expiresAt" IS NOT NULL OR "expiryNoticeStage" IS NOT NULL OR "expiryNoticeFor" IS NOT NULL);

-- ── 4. certXlValid is set exactly when certXl is true ───────────────────────
ALTER TABLE "trailers"
  ADD CONSTRAINT "trailer_cert_xl_valid_when_cert_xl"
  CHECK (("certXl" IS TRUE) = ("certXlValid" IS NOT NULL));
