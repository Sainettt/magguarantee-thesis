-- Kontrola opiekuna / dni poniżej progu — stage 1 (docs/31 §8, plan approved
-- 2026-11-04). Rules: docs/31 §4.4 (AppConfig thresholds), §5.1 (`drove 0`),
-- §5.3 (planista's explanation); docs/12 «VehicleDailyKm» and «AppConfig».
--
-- ADDITIVE and forward-only, written for a FILLED database (prod has real
-- `vehicle_daily_km` rows since the go-live on 2026-10-29). Nothing is
-- rewritten or deleted:
--
--   1. `vehicle_daily_km` gets the explanation of a low-km day: `explanation`
--      (TEXT), `explainedById` (UUID, FK → users ON DELETE SET NULL, the text
--      outlives a hard-deleted author — same as `notedById`) and `explainedAt`
--      (TIMESTAMP(3), like every other DateTime column). All three are NULL on
--      every existing row; ADD COLUMN without a default is metadata-only (no
--      table rewrite). Separate from the weryfikator's `notes`. No index on
--      `explainedById` — like `notedById` / `reviewedById`, nothing looks rows
--      up by the author. DDL identical to `prisma migrate dev --create-only`.
--
--   2. CHECK `vehicle_daily_km_state_km` — the state↔km pair (docs/31 §2):
--        idle  ⇒ km IS NULL                ("nie jeździ", the carrier's fault)
--        drove ⇒ km IS NULL OR km >= 0     (`0` = w trasie without a load,
--                                           myfloat's fault, the guarantee pays;
--                                           NULL kept open for future GPS rows)
--      Why every existing row passes: since the table was created
--      (20260612130000_phase7_vehicle_daily_km) its ONLY writer is
--      `VehicleDailyKmRepository.upsert`, fed by
--      `VehicleDailyKmService._normalizeStateKm`, which returns 422 for drove
--      with km missing or <= 0 and for idle with any km, and writes `state` and
--      `km` TOGETHER on both the create and the update branch. No seed, import
--      or GPS path inserts rows. The current api writes drove ⇒ km > 0, a strict
--      subset of the CHECK; stage 3 (api) opens drove ⇒ km >= 0, still inside
--      it. Read-only pre-flight on prod — must return 0 rows; if it does not,
--      do NOT deploy, fix the rows by hand first:
--
--        SELECT id, "vehicleId", "date", "state", "km"
--          FROM "vehicle_daily_km"
--         WHERE NOT (("state" = 'idle' AND "km" IS NULL)
--                 OR ("state" = 'drove' AND ("km" IS NULL OR "km" >= 0)));
--
--   3. Four `app_config` rows — the Kontrola thresholds (docs/31 §4.4), the
--      same keys / values / descriptions as APP_CONFIG_ENTRIES in
--      prisma/seed-data.ts (the seed is create-only since this release):
--        kontrola_obsadzenie_min_pct = 70   (A1)
--        kontrola_gps_min_pct        = 100  (A2)
--        kontrola_postoj_days        = 7    (A4, A5)
--        km_low_threshold            = 500  (dni poniżej progu, A6, e-mail)
--      `value` is a string column. `updatedAt` has no DB default (Prisma
--      `@updatedAt`), so it is set to CURRENT_TIMESTAMP like earlier backfills.
--      `ON CONFLICT ("key") DO NOTHING`: a key that already exists (seeded
--      earlier, or changed by an operator) is never overwritten.
--
-- Safe to re-run step 3 by hand (inserts 0 rows the second time). The whole
-- script runs in Postgres' implicit transaction: if the CHECK fails, nothing
-- of steps 1–3 is applied.
--
-- Post-migration check (staging, then prod) — 4 rows with the values above
-- unless an operator already changed one:
--
--   SELECT "key", "value" FROM "app_config"
--    WHERE "key" IN ('kontrola_obsadzenie_min_pct', 'kontrola_gps_min_pct',
--                    'kontrola_postoj_days', 'km_low_threshold')
--    ORDER BY "key";

-- ── 1. Explanation columns ──────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "vehicle_daily_km" ADD COLUMN     "explainedAt" TIMESTAMP(3),
ADD COLUMN     "explainedById" UUID,
ADD COLUMN     "explanation" TEXT;

-- AddForeignKey
ALTER TABLE "vehicle_daily_km" ADD CONSTRAINT "vehicle_daily_km_explainedById_fkey" FOREIGN KEY ("explainedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 2. state ↔ km CHECK ─────────────────────────────────────────────────────
-- Explicit `km IS NULL` on the drove branch documents the intent (a CHECK that
-- evaluates to NULL passes anyway).
ALTER TABLE "vehicle_daily_km"
  ADD CONSTRAINT "vehicle_daily_km_state_km"
  CHECK (
    ("state" = 'idle' AND "km" IS NULL)
    OR ("state" = 'drove' AND ("km" IS NULL OR "km" >= 0))
  );

-- ── 3. Kontrola thresholds in app_config ────────────────────────────────────
INSERT INTO "app_config" ("key", "value", "description", "updatedAt")
VALUES
  ('kontrola_obsadzenie_min_pct', '70',
   'Kontrola (docs/31 A1), % — minimalne obsadzenie: auta z wyjazdem w statusie w_trasie / włączone auta. Poniżej progu — alarm na kafelku „Obsadzenie”.',
   CURRENT_TIMESTAMP),
  ('kontrola_gps_min_pct', '100',
   'Kontrola (docs/31 A2), % — minimalny udział włączonych aut z GPS (urządzenie + zatwierdzona umowa GPS). Poniżej progu — alarm na kafelku „Auta z GPS”.',
   CURRENT_TIMESTAMP),
  ('kontrola_postoj_days', '7',
   'Kontrola (docs/31 A4, A5), dni kalendarzowe (Europe/Warsaw) od ostatniego zjazdu — auto stojące dłużej niż N dni trafia na listę „Postój > N dni”, a auto na porozumieniu także na listę A5.',
   CURRENT_TIMESTAMP),
  ('km_low_threshold', '500',
   'Tablica km (docs/31 §5.2), km — dzień „jechał” z przebiegiem poniżej N w dniu gwarancyjnym to dzień poniżej progu: podświetlenie na tablicach wewnętrznych, wyjaśnienie planisty, kafelek A6 i codzienny e-mail do planisty.',
   CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
