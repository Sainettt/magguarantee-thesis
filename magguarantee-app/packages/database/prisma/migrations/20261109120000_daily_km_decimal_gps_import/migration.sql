-- Frame km import — stage 1, database part (docs/34 §6, §8 row 1; plan
-- approved 2026-11-09, decisions 3, 10, 11). docs/12 «VehicleDailyKm».
--
-- Written for a FILLED database (prod has real `vehicle_daily_km` rows since
-- the go-live on 2026-10-29). It runs in the CMD of the `api` image, so a
-- failure takes the stack down: every step either succeeds on every value the
-- old column can hold, or stops at step 1 with a readable message.
--
--   1. GUARD — refuse to run if any row has |km| ≥ 1 000 000. Such a value
--      does not fit DECIMAL(7,1) (max 999 999.9) and step 2 would fail with a
--      bare "numeric field overflow". Only a typo can produce it (no truck
--      drives 1 000 km a day, let alone a million; the old Zod had no upper
--      bound). Negative values cannot exist (CHECK vehicle_daily_km_state_km,
--      validated since 20261104120000) — the guard covers them anyway, it
--      costs nothing. Expected: 0 rows (pre-flight PF-34.1).
--
--   2. `vehicle_daily_km."km"` INTEGER → DECIMAL(7,1) (docs/34 decisions 3,
--      10 — fractional km, one decimal like the Frame report `632.7`).
--      Lossless: every integer with |km| ≤ 999 999 is exact in NUMERIC(7,1)
--      (800 → 800.0). NULLs stay NULL. Table rewrite under ACCESS EXCLUSIVE —
--      a few thousand rows, milliseconds. DDL identical to `prisma migrate
--      diff`. `updatedAt` is NOT touched (a type change, not an edit; Prisma's
--      @updatedAt is client-side, no trigger); nothing goes to audit_log.
--
--      CHECK `vehicle_daily_km_state_km` (20261104120000) is NOT dropped or
--      recreated by hand: on ALTER COLUMN … TYPE Postgres re-parses the
--      CHECK's original expression against the new type and re-validates it
--      during the rewrite, keeping its name. Semantics unchanged:
--        idle  ⇒ km IS NULL
--        drove ⇒ km IS NULL OR km >= 0      (now `km >= (0)::numeric`)
--      No CHECK "at most one decimal place": NUMERIC(7,1) ROUNDS on every
--      write (632.75 → 632.8, 0.04 → 0.0), so a stored value never has more
--      than one decimal. A value that ROUNDS to ≥ 1 000 000 (999 999.95 and
--      up) is a numeric-overflow error — the api's Zod caps input at
--      999 999.9 with step 0.1 (docs/34 decision 10), otherwise it is a 500.
--      Indexes are unaffected (none covers "km").
--
--   3. enum "VehicleStatusSource" += 'gps_import' (docs/34 decision 11: the
--      «Importuj z Frame» file import, notedById = the importer; the existing
--      `gps` stays for the future Frame API feed without a user). Appended
--      after `gps` — same order as schema.prisma. `ALTER TYPE … ADD VALUE`
--      inside the implicit transaction is legal on PG ≥ 12 (prod/staging/dev
--      run 16), but the new value cannot be USED in the same transaction —
--      nothing in this script uses it. `IF NOT EXISTS` makes the step
--      re-runnable.
--
-- Re-runnable by hand: step 1 reads the column in either type, step 2 on an
-- already-DECIMAL(7,1) column is a no-op, step 3 has IF NOT EXISTS. Postgres
-- runs the whole script in one implicit transaction (no BEGIN / COMMIT in it):
-- if anything fails, nothing of steps 1–3 is applied.
--
-- ── If the guard fires on deploy ────────────────────────────────────────────
-- The api container restarts in a loop with
--   "daily_km_decimal_gps_import: N vehicle_daily_km row(s) have km ≥ 1 000 000 …"
-- (the DETAIL lists up to 20 rows: id, vehicle, date, km). Nothing was
-- applied. Prisma marks the migration as failed (P3009 on the next deploy),
-- so, with the database still on the old schema:
--   a. fix each listed row by hand (the right km from SpedTrans/GPS, or
--      DELETE the cell — the weryfikator re-enters it), e.g.
--        UPDATE "vehicle_daily_km" SET "km" = <correct> WHERE "id" = '<id>';
--   b. npx prisma migrate resolve --rolled-back 20261109120000_daily_km_decimal_gps_import
--   c. redeploy (the api CMD runs `migrate deploy` again).
--
-- ── Rollback of this release ────────────────────────────────────────────────
-- The previous api image maps "km" as Int; reading a NUMERIC column through
-- it is not guaranteed to work, and new fractional values / `gps_import` rows
-- cannot be represented there. A rollback to the previous image therefore
-- needs the pre-deploy backup (or a hand-written lossy
-- `ALTER COLUMN "km" TYPE INTEGER USING round("km")` plus deleting / re-sourcing
-- `gps_import` rows — an enum value cannot be dropped in place).
--
-- ── Pre-flight on prod — read-only, BEFORE the deploy ───────────────────────
-- (via preprod-parity-agent, a row in docs/27). Save the output: PD-34.4 is
-- compared against it.
--
-- PF-34.1. Counters — `overflow` must be 0 (else step 1 stops the deploy):
--
--   SELECT count(*)                                           AS rows_total,
--          count(*) FILTER (WHERE "km" IS NOT NULL)           AS rows_with_km,
--          min("km") AS min_km, max("km") AS max_km, sum("km") AS sum_km,
--          count(*) FILTER (WHERE "km" >= 1000000
--                              OR "km" <= -1000000)           AS overflow
--     FROM "vehicle_daily_km";
--
-- ── Post-deploy checks (staging, then prod) ─────────────────────────────────
-- PD-34.1. numeric | 7 | 1
--   SELECT data_type, numeric_precision, numeric_scale
--     FROM information_schema.columns
--    WHERE table_name = 'vehicle_daily_km' AND column_name = 'km';
-- PD-34.2. t | CHECK (((state = 'idle'…) AND (km IS NULL)) OR ((state =
--          'drove'…) AND ((km IS NULL) OR (km >= (0)::numeric))))
--   SELECT convalidated, pg_get_constraintdef(oid)
--     FROM pg_constraint
--    WHERE conrelid = '"vehicle_daily_km"'::regclass
--      AND conname = 'vehicle_daily_km_state_km';
-- PD-34.3. {manual,gps,gps_import}
--   SELECT enum_range(NULL::"VehicleStatusSource");
-- PD-34.4. Same rows_total / rows_with_km / min / max / sum as PF-34.1
--          (values now printed with `.0`): re-run the PF-34.1 query.

-- ── 1. Guard: no km that DECIMAL(7,1) cannot hold ───────────────────────────
DO $$
DECLARE
  v_count bigint;
  v_rows  text;
BEGIN
  SELECT count(*) INTO v_count
    FROM "vehicle_daily_km"
   WHERE "km" >= 1000000 OR "km" <= -1000000;

  IF v_count > 0 THEN
    SELECT string_agg(format('%s (vehicle %s, %s): km %s', b."id", b."vehicleId", b."date", b."km"), '; ')
      INTO v_rows
      FROM (SELECT "id", "vehicleId", "date", "km"
              FROM "vehicle_daily_km"
             WHERE "km" >= 1000000 OR "km" <= -1000000
             ORDER BY "km" DESC, "date", "id"
             LIMIT 20) AS b;

    RAISE EXCEPTION 'daily_km_decimal_gps_import: % vehicle_daily_km row(s) have km >= 1 000 000 (or <= -1 000 000), which does not fit DECIMAL(7,1) (max 999 999.9) — nothing was applied. Fix or delete these rows by hand, then `prisma migrate resolve --rolled-back 20261109120000_daily_km_decimal_gps_import` and redeploy (see the migration header).', v_count
      USING DETAIL = 'First rows, id (vehicle, date): km — ' || v_rows;
  END IF;
END $$;

-- ── 2. km INTEGER → DECIMAL(7,1) ────────────────────────────────────────────
-- AlterTable
ALTER TABLE "vehicle_daily_km" ALTER COLUMN "km" SET DATA TYPE DECIMAL(7,1);

-- ── 3. VehicleStatusSource += gps_import ────────────────────────────────────
-- AlterEnum
ALTER TYPE "VehicleStatusSource" ADD VALUE IF NOT EXISTS 'gps_import';
