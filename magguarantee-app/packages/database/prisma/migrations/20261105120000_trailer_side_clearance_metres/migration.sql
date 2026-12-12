-- Trailer «Boczny prześwit ładunkowy» in metres instead of centimetres — stage
-- 14 (docs/31 follow-up, 2026-11-05); docs/12 «Trailer», docs/04 «Trailer».
-- `trailers."sideClearanceCm" INTEGER NOT NULL` (since
-- 20260708140000_fleet_resources_rework) becomes `"sideClearance" DECIMAL(8,2)
-- NOT NULL`, metres — the same unit and type as innerLength / innerWidth /
-- innerHeight, so the trailer form speaks one unit. Value = cm / 100.
--
-- ONE-SHOT REPLACE, NOT expand / contract (owner decision 2026-11-05): the cm
-- column is dropped in this same script. The api image before this release
-- (`cdf3feb`) reads and writes `sideClearanceCm`; after this migration every
-- query of it that loads a trailer row fails (column does not exist). A
-- ROLLBACK OF THIS RELEASE TO `cdf3feb` THEREFORE REQUIRES A DATABASE RESTORE
-- from the pre-deploy backup — accepted by the owner.
--
-- Written for a FILLED database. It runs in the CMD of the `api` image, so a
-- failure takes `magguarantee-prod` down: every step succeeds on EVERY value an
-- INTEGER NOT NULL column can hold.
--
--   1. ADD "sideClearance" DECIMAL(8,2) (nullable for the moment).
--   2. Backfill EVERY row, soft-deleted ones included:
--        "sideClearance" = "sideClearanceCm" / 100.0
--      Exact: an integer / 100 has at most two decimals, DECIMAL(8,2) keeps
--      them all — 270 → 2.70, 0 → 0.00, 999 → 9.99, -5 → -0.05. Lossless for
--      every |cm| ≤ 99 999 999 (= 999 999.99 m, the DECIMAL(8,2) maximum). A
--      larger magnitude (≥ 1 000 km — only a typo can produce it: the old Zod
--      had no upper bound, INTEGER goes to 2 147 483 647) would overflow
--      DECIMAL(8,2) and abort the deploy, so it is clamped to ±999 999.99
--      instead; PF-T.1 `overflow_clamped` counts such rows (expected 0) and
--      PF-T.2 prints their original value before the deploy.
--      `updatedAt` is NOT touched (a unit change, not an edit; Prisma's
--      @updatedAt is client-side, no trigger); nothing goes to audit_log.
--   3. SET NOT NULL — holds by construction (source NOT NULL, CASE total).
--   4. DROP "sideClearanceCm". The old column had NO CHECK and no index —
--      nothing to carry over or drop besides the column.
--   Steps 1–4 leave the table exactly as `prisma migrate diff` expects
--   (DECIMAL(8,2) NOT NULL, no default) — `migrate diff` stays empty.
--
--   5. Hand-added (Prisma does not introspect CHECKs, no drift):
--        CHECK trailer_side_clearance_non_negative  ("sideClearance" >= 0)
--      The old column never had it (only Zod `min(0)`), so a negative value
--      is possible in theory (hand-written SQL). The constraint is added NOT
--      VALID — that never scans, never fails — and then VALIDATED in the same
--      transaction only if no row is negative (expected, PF-T.1 `negative` =
--      0). Otherwise it stays NOT VALID with a WARNING: still enforced on
--      every INSERT / UPDATE (an UPDATE of a negative row — even a
--      soft-delete — fails until the value is fixed), and after fixing the
--      rows by hand: ALTER TABLE "trailers" VALIDATE CONSTRAINT
--      "trailer_side_clearance_non_negative";  PD-T.3 shows which state the
--      constraint is in.
--      NO upper-bound CHECK (≤ 5.00 m is Zod-only): existing rows may hold
--      more (PF-T.1 `above_5_m`) — a validated CHECK would fail this deploy,
--      a NOT VALID one would block every later UPDATE of such a row (incl.
--      soft-delete and the carrier soft-delete cascade) with a 500; and 5 m
--      is a product sanity limit that may be tuned, while >= 0 is physics.
--
-- Not re-runnable by hand (the source column is gone) and not needed: Prisma
-- records it once. Postgres runs the whole script in one implicit transaction
-- (no BEGIN / COMMIT in it): if anything fails, nothing of steps 1–5 applies.
--
-- ── Pre-flight on prod — read-only, BEFORE the deploy ───────────────────────
-- (via preprod-parity-agent, a row in docs/27). PF-T works ONLY on the old
-- schema — the deploy drops "sideClearanceCm" — so SAVE ITS OUTPUT: PD-T is
-- compared against it. The migration does not need clean data; PF-T tells
-- staff what it WILL do and which rows to fix by hand after it.
--
-- PF-T.1. Counters:
--   trailers_total / trailers_live / above_5_m → PD-T.1 must show the same;
--   negative          > 0 → the CHECK stays NOT VALID (step 5), fix by hand;
--   below_10_cm       → probably typed in metres (3 → becomes 0.03 m);
--   above_10_m        → probably typed in mm or another wrong unit;
--   above_5_m         → above the new form limit: the edit form refuses to
--                       save such a trailer until the value is corrected;
--   overflow_clamped  → must be 0 (else ±999 999.99, step 2);
--   null_impossible   → always 0 (the column is NOT NULL).
--
--   SELECT count(*)                                                  AS trailers_total,
--          count(*) FILTER (WHERE "deletedAt" IS NULL)               AS trailers_live,
--          min("sideClearanceCm")                                    AS min_cm,
--          max("sideClearanceCm")                                    AS max_cm,
--          count(*) FILTER (WHERE "sideClearanceCm" IS NULL)         AS null_impossible,
--          count(*) FILTER (WHERE "sideClearanceCm" < 0)             AS negative,
--          count(*) FILTER (WHERE "sideClearanceCm" BETWEEN 0 AND 9) AS below_10_cm,
--          count(*) FILTER (WHERE "sideClearanceCm" > 500)           AS above_5_m,
--          count(*) FILTER (WHERE "sideClearanceCm" > 1000)          AS above_10_m,
--          count(*) FILTER (WHERE "sideClearanceCm"
--                             NOT BETWEEN -99999999 AND 99999999)    AS overflow_clamped
--     FROM "trailers";
--
-- PF-T.2. Every trailer with its value before and after (prod has a handful;
-- `will_be_m` is the expression of step 2, `flag` — rows to look at):
--
--   SELECT t.id, t."plateNumber", c.company, t."deletedAt" IS NOT NULL AS deleted,
--          t."sideClearanceCm" AS cm,
--          (CASE WHEN t."sideClearanceCm" BETWEEN -99999999 AND 99999999
--                THEN t."sideClearanceCm" / 100.0
--                WHEN t."sideClearanceCm" > 0 THEN 999999.99
--                ELSE -999999.99 END)::numeric(8,2)                AS will_be_m,
--          CASE WHEN t."sideClearanceCm" < 0    THEN 'NEGATIVE — CHECK stays NOT VALID'
--               WHEN t."sideClearanceCm" < 10   THEN 'below 10 cm — typed in metres?'
--               WHEN t."sideClearanceCm" > 99999999 THEN 'OVERFLOW — clamped'
--               WHEN t."sideClearanceCm" > 1000 THEN 'above 10 m — wrong unit?'
--               WHEN t."sideClearanceCm" > 500  THEN 'above the 5.00 m form limit'
--          END                                                      AS flag
--     FROM "trailers" t JOIN "carriers" c ON c.id = t."carrierId"
--    ORDER BY t.id;
--
-- ── Post-deploy checks (staging, then prod) ─────────────────────────────────
--
-- PD-T.1. trailers_total, trailers_live and above_5_m = PF-T.1; min_m / max_m
-- = min_cm / 100 and max_cm / 100 of PF-T.1; null_must_be_0 = 0:
--
--   SELECT count(*)                                            AS trailers_total,
--          count(*) FILTER (WHERE "deletedAt" IS NULL)         AS trailers_live,
--          min("sideClearance")                                AS min_m,
--          max("sideClearance")                                AS max_m,
--          count(*) FILTER (WHERE "sideClearance" IS NULL)     AS null_must_be_0,
--          count(*) FILTER (WHERE "sideClearance" > 5)         AS above_5_m
--     FROM "trailers";
--
-- PD-T.2. Row by row: `m` = `will_be_m` of PF-T.2 for the same id (same order):
--
--   SELECT t.id, t."plateNumber", t."sideClearance" AS m
--     FROM "trailers" t ORDER BY t.id;
--
-- PD-T.3. The schema: one column `sideClearance | numeric | 8 | 2 | NO` (no
-- `sideClearanceCm` row), and the CHECK with convalidated = t (f only if
-- PF-T.1 `negative` > 0):
--
--   SELECT column_name, data_type, numeric_precision, numeric_scale, is_nullable
--     FROM information_schema.columns
--    WHERE table_schema = current_schema() AND table_name = 'trailers'
--      AND column_name LIKE 'sideClearance%';
--
--   SELECT conname, convalidated FROM pg_constraint
--    WHERE conrelid = '"trailers"'::regclass
--      AND conname = 'trailer_side_clearance_non_negative';

-- ── 1. New column, metres ───────────────────────────────────────────────────
ALTER TABLE "trailers" ADD COLUMN "sideClearance" DECIMAL(8,2);

-- ── 2. Backfill cm → m (exact; clamp only past the DECIMAL(8,2) range) ──────
UPDATE "trailers"
   SET "sideClearance" = CASE
         WHEN "sideClearanceCm" BETWEEN -99999999 AND 99999999
           THEN "sideClearanceCm" / 100.0
         WHEN "sideClearanceCm" > 0 THEN 999999.99
         ELSE -999999.99
       END;

-- ── 3. Strict, like the column it replaces ──────────────────────────────────
ALTER TABLE "trailers" ALTER COLUMN "sideClearance" SET NOT NULL;

-- ── 4. Drop the centimetre column ───────────────────────────────────────────
ALTER TABLE "trailers" DROP COLUMN "sideClearanceCm";

-- ── 5. sideClearance >= 0 — validated unless a legacy row is negative ───────
ALTER TABLE "trailers"
  ADD CONSTRAINT "trailer_side_clearance_non_negative"
  CHECK ("sideClearance" >= 0) NOT VALID;

DO $$
DECLARE
  negative_rows bigint;
BEGIN
  SELECT count(*) INTO negative_rows FROM "trailers" WHERE "sideClearance" < 0;
  IF negative_rows = 0 THEN
    ALTER TABLE "trailers" VALIDATE CONSTRAINT "trailer_side_clearance_non_negative";
  ELSE
    RAISE WARNING 'trailer_side_clearance_non_negative left NOT VALID: % trailer(s) with a negative "sideClearance" — fix them, then VALIDATE CONSTRAINT by hand', negative_rows;
  END IF;
END
$$;
