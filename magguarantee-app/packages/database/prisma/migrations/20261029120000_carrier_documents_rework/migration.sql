-- Carrier documents rework (docs/30 §3–§4, stage 2): every attachment file
-- gets its own expiry, a verification status and expiry-notice dedup columns;
-- kabotaż DE moves from the vehicle to the carrier; CEIDG / KRS become
-- company-registry documents of the carrier.
--
-- Pre-prod (docs/26) holds REAL carriers, so this migration MOVES data and
-- never resets it (docs/30 §3 row 8):
--   * carriers."insuranceExpiry" / "licenseExpiry" are copied onto the newest
--     live `insurance` / `license` file of the same carrier, then dropped.
--     Every other file stays without a date («brak daty»; staff fill it in).
--   * carriers."cabotageDe" is switched on for every carrier that has at least
--     one live vehicle with the former vehicles."cabotageDe" = true.
--   * every vehicle `cabotage_de_insurance` file is re-homed into
--     carrier_attachments of the vehicle's carrier (same id, same MinIO key,
--     soft-deleted rows included), then removed from vehicle_attachments.
--   * every existing file becomes `approved` (the column default): all of them
--     were uploaded by staff, nothing is waiting for verification.
-- Dropped without a successor, by decision: vehicles."cabotageFr" (kabotaż FR
-- goes away, docs/30 §3 row 6). MinIO objects are not touched.
--
-- Transaction: the whole script runs in Postgres' implicit transaction (one
-- multi-statement query, deliberately no BEGIN / COMMIT) — any failure rolls
-- ALL of it back, the data moves included.
--
-- Enum strategy — why there is no `ALTER TYPE … ADD VALUE`: a value added that
-- way cannot be USED in the same transaction ("unsafe use of new value"), and
-- step 4 inserts `cabotage_de_insurance` into carrier_attachments. Values of a
-- type CREATED in the current transaction are safe to use at once, so
-- CarrierAttachmentCategory is REBUILT (CREATE TYPE "_new" with all seven
-- values → ALTER COLUMN … USING cast → RENAME old → RENAME new → DROP old) —
-- the same recreate pattern as the value removals in 20260709120000 /
-- 20260710120000 — right before the insert. VehicleAttachmentCategory is
-- rebuilt the same way without `cabotage_de_insurance`, AFTER its rows have
-- been moved (a leftover row would make the cast fail). Postgres rebuilds the
-- dependent (…Id, category) indexes by itself when the column type changes;
-- neither category column has a DEFAULT.
--
-- Idempotent where cheap: types, columns, FKs and indexes are guarded
-- (IF NOT EXISTS / catalog checks), the data steps only touch rows that still
-- need it, and the steps that read a column dropped in step 6 are skipped once
-- that column is gone. `updatedAt` of migrated rows is NOT bumped — these are
-- data-migration writes, not user edits.
--
--   1. DDL: enums DocumentStatus / DocumentExpiryStage / CarrierRegistryKind;
--      seven document columns + reviewer FK + status index on each of the four
--      attachment tables; carriers."cabotageDe" / "registryKind".
--   2. Backfill carrier_attachments."expiresAt" from the carrier columns.
--   3. Backfill carriers."cabotageDe" from the vehicles.
--   4. Rebuild CarrierAttachmentCategory (+3 values), move the vehicle kabotaż
--      files, delete them from vehicle_attachments.
--   5. Rebuild VehicleAttachmentCategory (−cabotage_de_insurance).
--   6. Drop vehicles."cabotageDe" / "cabotageFr" and carriers."insuranceExpiry"
--      / "licenseExpiry".
--   7. Hand-added partial indexes (Prisma DSL cannot express them).
--
-- The RAISE NOTICE reports are printed by psql only — `prisma migrate deploy`
-- does not relay server NOTICEs. The post-deploy verification queries are in
-- docs/12 §«Миграции» (row 20261029120000_carrier_documents_rework).

-- ════════════════════════════════════════════════════════════════════════════
-- 1. DDL (same objects and names as `prisma migrate diff`, made re-runnable)
-- ════════════════════════════════════════════════════════════════════════════

-- CreateEnum ×3
DO $$
BEGIN
  IF to_regtype('"DocumentStatus"') IS NULL THEN
    CREATE TYPE "DocumentStatus" AS ENUM ('pending', 'approved', 'rejected');
  END IF;
  IF to_regtype('"DocumentExpiryStage"') IS NULL THEN
    CREATE TYPE "DocumentExpiryStage" AS ENUM ('upcoming', 'warning', 'critical', 'expired');
  END IF;
  IF to_regtype('"CarrierRegistryKind"') IS NULL THEN
    CREATE TYPE "CarrierRegistryKind" AS ENUM ('ceidg', 'krs');
  END IF;
END $$;

-- AlterTable — the document lifecycle columns, identical on all four tables.
-- `status` DEFAULT 'approved' is what marks every pre-existing file approved
-- (constant default → no table rewrite on PG 11+).
ALTER TABLE "carrier_attachments"
  ADD COLUMN IF NOT EXISTS "expiresAt" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeFor" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeStage" "DocumentExpiryStage",
  ADD COLUMN IF NOT EXISTS "rejectReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedById" UUID,
  ADD COLUMN IF NOT EXISTS "status" "DocumentStatus" NOT NULL DEFAULT 'approved';

ALTER TABLE "vehicle_attachments"
  ADD COLUMN IF NOT EXISTS "expiresAt" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeFor" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeStage" "DocumentExpiryStage",
  ADD COLUMN IF NOT EXISTS "rejectReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedById" UUID,
  ADD COLUMN IF NOT EXISTS "status" "DocumentStatus" NOT NULL DEFAULT 'approved';

ALTER TABLE "driver_attachments"
  ADD COLUMN IF NOT EXISTS "expiresAt" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeFor" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeStage" "DocumentExpiryStage",
  ADD COLUMN IF NOT EXISTS "rejectReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedById" UUID,
  ADD COLUMN IF NOT EXISTS "status" "DocumentStatus" NOT NULL DEFAULT 'approved';

ALTER TABLE "trailer_attachments"
  ADD COLUMN IF NOT EXISTS "expiresAt" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeFor" DATE,
  ADD COLUMN IF NOT EXISTS "expiryNoticeStage" "DocumentExpiryStage",
  ADD COLUMN IF NOT EXISTS "rejectReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedById" UUID,
  ADD COLUMN IF NOT EXISTS "status" "DocumentStatus" NOT NULL DEFAULT 'approved';

-- AlterTable — `registryKind` stays NULL on every existing carrier: which
-- registry a real carrier is in is not recorded anywhere, the UI shows «brak»
-- until staff pick it (docs/30 §3 row 5). `cabotageDe` is backfilled in step 3.
ALTER TABLE "carriers"
  ADD COLUMN IF NOT EXISTS "cabotageDe" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "registryKind" "CarrierRegistryKind";

-- CreateIndex — the verification queue (`status = 'pending'`).
CREATE INDEX IF NOT EXISTS "carrier_attachments_status_idx" ON "carrier_attachments"("status");
CREATE INDEX IF NOT EXISTS "vehicle_attachments_status_idx" ON "vehicle_attachments"("status");
CREATE INDEX IF NOT EXISTS "driver_attachments_status_idx" ON "driver_attachments"("status");
CREATE INDEX IF NOT EXISTS "trailer_attachments_status_idx" ON "trailer_attachments"("status");

-- AddForeignKey ×4 — reviewer → users, ON DELETE SET NULL (a hard-deleted user
-- must not take the decision history down with him). No index on
-- "reviewedById": nothing looks files up by reviewer, and users are
-- hard-deleted only inside a carrier hard-delete (same as claims.verifiedById).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['carrier_attachments', 'vehicle_attachments', 'driver_attachments', 'trailer_attachments'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = to_regclass(format('%I', t))
         AND conname = t || '_reviewedById_fkey'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE',
        t, t || '_reviewedById_fkey');
    END IF;
  END LOOP;
END $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 2. BACKFILL carrier_attachments."expiresAt" ← carriers (docs/30 §3 row 8)
-- ════════════════════════════════════════════════════════════════════════════
-- WHY: the expiry moves from the carrier onto the file, and the carrier columns
-- are dropped in step 6 — without this copy the real OCP / license dates of
-- pre-prod carriers would be lost. The date belongs to ONE file only: the
-- newest live one of its category (`createdAt` DESC, `id` as a stable
-- tie-break), which is the file the staff uploaded when they last typed the
-- date. Older and soft-deleted files of the same category stay without a date
-- — they are not the "effective" file anyway (docs/30 §3 row 4).
-- Soft-deleted carriers are included: the value would otherwise be lost.
-- A carrier date with NO live file of its category has nowhere to go and is
-- dropped with the column in step 6 (decision row 8 puts the date on a file
-- only). Each such carrier is listed by a NOTICE (psql only); run the
-- pre-deploy query from docs/12 §«Миграции» to keep that list — after the
-- deploy the dates exist only in the pre-migration backup (docs/30 stage 8).
-- Re-run safe: only files with no date yet are written, and the selection is
-- deterministic; skipped entirely once the carrier columns are gone.
DO $$
DECLARE
  v_insurance integer := 0;
  v_license   integer := 0;
  v_row       record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'carriers' AND column_name = 'insuranceExpiry'
  ) THEN
    WITH newest AS (
      SELECT DISTINCT ON (ca."carrierId") ca."id", c."insuranceExpiry" AS expiry
        FROM "carrier_attachments" AS ca
        JOIN "carriers" AS c ON c."id" = ca."carrierId"
       WHERE ca."category" = 'insurance'
         AND ca."deletedAt" IS NULL
       ORDER BY ca."carrierId", ca."createdAt" DESC, ca."id" DESC
    )
    UPDATE "carrier_attachments" AS ca
       SET "expiresAt" = n.expiry
      FROM newest AS n
     WHERE ca."id" = n."id"
       AND n.expiry IS NOT NULL
       AND ca."expiresAt" IS NULL;
    GET DIAGNOSTICS v_insurance = ROW_COUNT;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'carriers' AND column_name = 'licenseExpiry'
  ) THEN
    WITH newest AS (
      SELECT DISTINCT ON (ca."carrierId") ca."id", c."licenseExpiry" AS expiry
        FROM "carrier_attachments" AS ca
        JOIN "carriers" AS c ON c."id" = ca."carrierId"
       WHERE ca."category" = 'license'
         AND ca."deletedAt" IS NULL
       ORDER BY ca."carrierId", ca."createdAt" DESC, ca."id" DESC
    )
    UPDATE "carrier_attachments" AS ca
       SET "expiresAt" = n.expiry
      FROM newest AS n
     WHERE ca."id" = n."id"
       AND n.expiry IS NOT NULL
       AND ca."expiresAt" IS NULL;
    GET DIAGNOSTICS v_license = ROW_COUNT;
  END IF;

  RAISE NOTICE 'expiresAt backfill: % insurance file(s), % license file(s) dated from the carrier columns',
    v_insurance, v_license;

  -- Report the dates that found no live file (dropped in step 6).
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'carriers' AND column_name = 'insuranceExpiry'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'carriers' AND column_name = 'licenseExpiry'
  ) THEN
    FOR v_row IN
      SELECT c."id", c."company", d.kind, d.expiry
        FROM "carriers" AS c
       CROSS JOIN LATERAL (
         VALUES ('insurance', c."insuranceExpiry"), ('license', c."licenseExpiry")
       ) AS d(kind, expiry)
       WHERE d.expiry IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM "carrier_attachments" AS ca
            WHERE ca."carrierId" = c."id"
              AND ca."category"::text = d.kind
              AND ca."deletedAt" IS NULL
         )
       ORDER BY c."company", d.kind
    LOOP
      RAISE NOTICE 'expiresAt backfill: NO live % file for carrier % (%) — date % dropped',
        v_row.kind, v_row."id", v_row."company", v_row.expiry;
    END LOOP;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 3. BACKFILL carriers."cabotageDe" ← vehicles."cabotageDe" (docs/30 §3 rows 6, 8)
-- ════════════════════════════════════════════════════════════════════════════
-- WHY: kabotaż DE becomes a property of the carrier, and the vehicle flag is
-- dropped in step 6. A carrier that ran at least one kabotaż vehicle keeps the
-- permission, so the "kabotaż insurance is mandatory" rule now applies to it
-- at the company level. Only live vehicles (`deletedAt IS NULL`) count — a
-- removed vehicle no longer says anything about the carrier; deactivated
-- (`active = false`) but not removed vehicles do count.
-- Re-run safe: true stays true; skipped once the vehicle column is gone.
DO $$
DECLARE
  v_carriers integer := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'vehicles' AND column_name = 'cabotageDe'
  ) THEN
    UPDATE "carriers" AS c
       SET "cabotageDe" = true
     WHERE c."cabotageDe" = false
       AND EXISTS (
         SELECT 1
           FROM "vehicles" AS v
          WHERE v."carrierId" = c."id"
            AND v."cabotageDe" = true
            AND v."deletedAt" IS NULL
       );
    GET DIAGNOSTICS v_carriers = ROW_COUNT;
  END IF;

  RAISE NOTICE 'carriers.cabotageDe backfill: % carrier(s) switched on', v_carriers;
END $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 4. MOVE the kabotaż DE files from vehicles to their carrier (docs/30 §3 rows 6, 8)
-- ════════════════════════════════════════════════════════════════════════════

-- 4a. AlterEnum CarrierAttachmentCategory += cabotage_de_insurance, ceidg, krs.
-- Recreate pattern (not ADD VALUE) so that 4b may use the new value inside this
-- same transaction — see the header. Existing values cast 1:1 through text.
-- Re-run safe: skipped once all three values exist.
DO $$
BEGIN
  IF (
    SELECT count(*) FROM pg_enum
     WHERE enumtypid = to_regtype('"CarrierAttachmentCategory"')::oid
       AND enumlabel IN ('cabotage_de_insurance', 'ceidg', 'krs')
  ) < 3 THEN
    CREATE TYPE "CarrierAttachmentCategory_new" AS ENUM (
      'insurance', 'license', 'kreptd', 'cabotage_de_insurance', 'ceidg', 'krs', 'other');
    ALTER TABLE "carrier_attachments"
      ALTER COLUMN "category" TYPE "CarrierAttachmentCategory_new"
      USING ("category"::text::"CarrierAttachmentCategory_new");
    ALTER TYPE "CarrierAttachmentCategory" RENAME TO "CarrierAttachmentCategory_old";
    ALTER TYPE "CarrierAttachmentCategory_new" RENAME TO "CarrierAttachmentCategory";
    DROP TYPE "CarrierAttachmentCategory_old";
  END IF;
END $$;

-- 4b + 4c. Re-home the files, then delete the vehicle rows.
-- WHY: the kabotaż insurance is a company document now, and the vehicle enum
-- value has to be unused before step 5 can drop it. Moving (not deleting)
-- keeps every real scan reachable for the carrier and the staff.
--   * Same `id`: the row keeps its identity (audit_log entries keyed by it stay
--     meaningful) and ON CONFLICT (id) makes a re-run a no-op.
--   * Same `storageKey`: the MinIO key is opaque to the api, so the object
--     `vehicles/<vehicleId>/cabotage_de_insurance/…` is served as-is; nothing
--     is copied or renamed in the bucket.
--   * `fileName` / `mimeType` / `size` / `uploadedById` / `createdAt` /
--     `updatedAt` carried over; `expiresAt` NULL — vehicle kabotaż files never
--     had a date («brak daty», staff fill it in); `status` approved (row 8).
--   * Soft-deleted files move too (history). A file of a soft-deleted VEHICLE
--     is moved as soft-deleted (`deletedAt` = the vehicle's) — it was not
--     visible anywhere while its vehicle was gone, and resurrecting it as a
--     live company document would contradict step 3, which ignores removed
--     vehicles.
-- The delete only removes rows whose copy is verifiably in carrier_attachments
-- (same id AND same storageKey). If anything is left over — an id already
-- taken by a different carrier file — the script aborts and everything rolls
-- back rather than losing a file.
DO $$
DECLARE
  v_source  integer;
  v_moved   integer;
  v_deleted integer;
  v_left    integer;
BEGIN
  SELECT count(*) INTO v_source
    FROM "vehicle_attachments"
   WHERE "category"::text = 'cabotage_de_insurance';

  INSERT INTO "carrier_attachments" (
    "id", "carrierId", "category", "storageKey", "fileName", "mimeType", "size",
    "uploadedById", "createdAt", "updatedAt", "deletedAt", "status")
  SELECT va."id", v."carrierId", 'cabotage_de_insurance', va."storageKey", va."fileName", va."mimeType", va."size",
         va."uploadedById", va."createdAt", va."updatedAt", COALESCE(va."deletedAt", v."deletedAt"), 'approved'
    FROM "vehicle_attachments" AS va
    JOIN "vehicles" AS v ON v."id" = va."vehicleId"
   WHERE va."category"::text = 'cabotage_de_insurance'
  ON CONFLICT ("id") DO NOTHING;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  DELETE FROM "vehicle_attachments" AS va
   USING "carrier_attachments" AS ca
   WHERE va."category"::text = 'cabotage_de_insurance'
     AND ca."id" = va."id"
     AND ca."category" = 'cabotage_de_insurance'
     AND ca."storageKey" = va."storageKey";
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  SELECT count(*) INTO v_left
    FROM "vehicle_attachments"
   WHERE "category"::text = 'cabotage_de_insurance';
  IF v_left > 0 THEN
    RAISE EXCEPTION 'carrier_documents_rework: % vehicle kabotaż file(s) could not be moved to carrier_attachments (id already used by a different file) — nothing was applied', v_left;
  END IF;

  RAISE NOTICE 'kabotaż files: % on vehicles, % inserted into carrier_attachments, % removed from vehicle_attachments',
    v_source, v_moved, v_deleted;
END $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 5. AlterEnum VehicleAttachmentCategory −= cabotage_de_insurance
-- ════════════════════════════════════════════════════════════════════════════
-- Same recreate pattern as 20260710120000. Step 4 left no row with the value,
-- so the cast cannot fail; the explicit check gives a readable error instead
-- of an enum-cast one should that ever not hold.
-- Re-run safe: skipped once the value is gone.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_enum
     WHERE enumtypid = to_regtype('"VehicleAttachmentCategory"')::oid
       AND enumlabel = 'cabotage_de_insurance'
  ) THEN
    IF EXISTS (SELECT 1 FROM "vehicle_attachments" WHERE "category"::text = 'cabotage_de_insurance') THEN
      RAISE EXCEPTION 'carrier_documents_rework: vehicle_attachments still holds cabotage_de_insurance rows — nothing was applied';
    END IF;
    CREATE TYPE "VehicleAttachmentCategory_new" AS ENUM ('gps', 'agreement');
    ALTER TABLE "vehicle_attachments"
      ALTER COLUMN "category" TYPE "VehicleAttachmentCategory_new"
      USING ("category"::text::"VehicleAttachmentCategory_new");
    ALTER TYPE "VehicleAttachmentCategory" RENAME TO "VehicleAttachmentCategory_old";
    ALTER TYPE "VehicleAttachmentCategory_new" RENAME TO "VehicleAttachmentCategory";
    DROP TYPE "VehicleAttachmentCategory_old";
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 6. DROP the superseded columns (their data was carried over in steps 2–3)
-- ════════════════════════════════════════════════════════════════════════════
-- No CHECK, index or view references any of them.
ALTER TABLE "vehicles"
  DROP COLUMN IF EXISTS "cabotageDe",
  DROP COLUMN IF EXISTS "cabotageFr";

ALTER TABLE "carriers"
  DROP COLUMN IF EXISTS "insuranceExpiry",
  DROP COLUMN IF EXISTS "licenseExpiry";

-- ════════════════════════════════════════════════════════════════════════════
-- 7. HAND-ADDED — not producible by the Prisma schema DSL
-- ════════════════════════════════════════════════════════════════════════════
-- Partial indexes for the alerts (`GET /alerts`) and the daily
-- document-expiry cron: both scan only approved, live files by `expiresAt`
-- (docs/30 §3 rows 3, 4, 9). Kept out of schema.prisma (like the partial
-- uniques of 20260707130000 / 20260928120000) and documented in the model
-- comments and docs/12 «Индексы — стратегия»; Prisma does not introspect
-- partial indexes, so they cause no drift on `migrate dev`.
CREATE INDEX IF NOT EXISTS "CarrierAttachment_live_approved_expiresAt_idx"
  ON "carrier_attachments"("expiresAt") WHERE "status" = 'approved' AND "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "VehicleAttachment_live_approved_expiresAt_idx"
  ON "vehicle_attachments"("expiresAt") WHERE "status" = 'approved' AND "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "DriverAttachment_live_approved_expiresAt_idx"
  ON "driver_attachments"("expiresAt") WHERE "status" = 'approved' AND "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "TrailerAttachment_live_approved_expiresAt_idx"
  ON "trailer_attachments"("expiresAt") WHERE "status" = 'approved' AND "deletedAt" IS NULL;
