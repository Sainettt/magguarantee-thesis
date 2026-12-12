-- «Urządzenia GPS» — the GPS device registry, stage 9 (docs/31 §6, §8; plan
-- approved 2026-11-04). Rules: docs/31 §3 п. 17, 18, 28, §6.1, §6.4; docs/12
-- «GpsDevice» and «Бэкфилл `gps_devices` из `vehicles.gpsMobilePhone`».
--
-- ADDITIVE and forward-only, written for a FILLED database. It runs in the CMD
-- of the `api` image, so a failure takes `magguarantee-prod` down: the backfill
-- is built to succeed on EVERY data shape of `vehicles.gpsMobilePhone` (no
-- casts that can fail, no length limits, constraints hold by construction).
-- Nothing existing is rewritten: `vehicles.gpsMobilePhone` is left untouched
-- (expand / contract — the api dual-writes it as a derived copy from stage 10,
-- stage 12 drops it).
--
--   1. enum "GpsDeviceStatus" {uzywany, wolny, serwis} and table "gps_devices"
--      (number, status, vehicleId UNIQUE → vehicles ON DELETE RESTRICT, notes,
--      statusChangedAt, statusChangedById → users ON DELETE SET NULL,
--      createdAt / updatedAt / deletedAt), index (status, deletedAt). DDL
--      identical to `prisma migrate dev --create-only`.
--
--   2. Hand-added (Prisma DSL cannot express them; Prisma does not introspect
--      CHECKs / partial indexes, so `migrate diff` stays empty):
--        PARTIAL UNIQUE "GpsDevice_live_number_key" ON ("number")
--                       WHERE "deletedAt" IS NULL — one LIVE device per number
--                       (a soft-deleted device frees its number); the api
--                       maps its P2002 to 409
--        CHECK gps_device_uzywany_iff_vehicle      (status = 'uzywany') = (vehicleId IS NOT NULL)
--        CHECK gps_device_deleted_unmounted        deletedAt IS NULL OR vehicleId IS NULL
--        CHECK gps_device_number_trimmed_not_blank number <> '' AND number = btrim(number, WS)
--        CHECK gps_device_number_not_placeholder   number <> 'UNKNOWN'
--      WS = the ASCII whitespace set E' \t\n\r\f\x0B' (space, TAB, LF, CR, FF,
--      VT) — all ASCII, so the literal is valid in any server encoding; it is a
--      subset of what JS `String.prototype.trim` strips, so a number trimmed
--      by the api always passes. No trigger: every rule is a same-row CHECK;
--      transitions (mount / unmount / serwis ↔ wolny / release on vehicle
--      soft-delete) are the api's job (stage 10).
--
--   3. Backfill from `vehicles.gpsMobilePhone` (docs/31 §3 п. 28, §6.4):
--      - key = btrim("gpsMobilePhone", WS). Skipped (no device): NULL, '',
--        whitespace-only (key = '') and key = 'UNKNOWN' — exact, case-
--        sensitive, after the trim: the placeholder of migration
--        20260617130000, the same rule as shared `hasGpsDeviceNumber`
--        (`.trim()` then `!== 'UNKNOWN'`), so Kontrola A2 does not jump when
--        stage 10 switches it to the registry. ' 123 ' and '123' are one key.
--      - ONE device per distinct key, number = key.
--      - If at least one NOT soft-deleted vehicle has the key: status
--        'uzywany', vehicleId = the NEWEST such vehicle (vehicles."createdAt"
--        DESC, then "id" DESC as the tie-break). `active = false` counts and
--        keeps the device (the tracker is physically in it); the carrier's
--        state is not consulted. Every other vehicle with the same key stays
--        WITHOUT a device — pre-flight PF-1 lists them, staff resolve by hand.
--      - If the key exists ONLY on soft-deleted vehicles: status 'wolny',
--        vehicleId NULL (a deleted vehicle releases its device, п. 28).
--      - notes NULL, statusChangedById NULL (= «system»), statusChangedAt =
--        createdAt = updatedAt = now() AT TIME ZONE 'UTC' (Prisma stores
--        TIMESTAMP(3) as UTC; with an explicit UTC the stamp does not depend
--        on the session TimeZone). The selection uses no dates at all.
--      One `INSERT … SELECT DISTINCT ON (key) … ORDER BY key, (deletedAt IS
--      NULL) DESC, createdAt DESC, id DESC`.
--
--      Why every shape passes (constraints hold by construction):
--        - NULL / '' / whitespace / 'UNKNOWN' never reach the INSERT;
--        - number = key is trimmed with the same WS set, non-empty and not
--          'UNKNOWN' → both number CHECKs;
--        - DISTINCT ON (key) → one row per number → "GpsDevice_live_number_key"
--          (all inserted rows are live);
--        - each vehicle has one gpsMobilePhone → one key → a vehicle wins at
--          most one key → "gps_devices_vehicleId_key";
--        - status and vehicleId come from the SAME condition (winner live?) →
--          gps_device_uzywany_iff_vehicle; deletedAt is NULL on every inserted
--          row → gps_device_deleted_unmounted;
--        - vehicleId is the id of a row just read from "vehicles" → FK;
--          statusChangedById NULL → FK;
--        - the enum is created in this same script (CREATE TYPE, not ALTER TYPE
--          … ADD VALUE), so using its values in the same transaction is legal;
--        - no length limit on number (Zod caps it at 32 today, older rows may
--          not), no regex, no cast of user data.
--      Idempotent: keys that already have a device row (live or soft-deleted)
--      are skipped (NOT EXISTS), and `ON CONFLICT DO NOTHING` (no target —
--      covers the partial unique and the vehicleId unique) absorbs anything
--      else; re-running step 3 by hand inserts 0 rows and never overwrites a
--      device. Postgres runs the whole script in one implicit transaction: if
--      anything fails, nothing of steps 1–3 is applied.
--
-- Deploy order: nothing reads "gps_devices" before stage 10. If stage 9 goes
-- to prod before stage 10, the old api keeps editing gpsMobilePhone without
-- touching the registry — deploy stages 9–11 together (owner decision
-- 2026-11-04) or re-run step 3 by hand right before stage 10 (it only adds
-- numbers that are new since; a CHANGED number of an already linked vehicle
-- shows up in PD-4 and is resolved by hand).
--
-- ── Pre-flight on prod — read-only, BEFORE deploying stages 9–11 ───────────
-- (owner decision 2026-11-04; via preprod-parity-agent, rows in docs/27). The
-- migration does not need clean data to succeed — these queries tell staff
-- what it WILL do. Both also work after the deploy (they read only
-- "vehicles"), as long as nobody edited vehicles in between.
--
-- PF-1. Duplicate keys with their vehicles and the outcome of each row
-- ('STAYS WITHOUT DEVICE' = a live vehicle that loses the device — resolve
-- by hand after the deploy):
--
--   WITH src AS (
--     SELECT v.id, v."plateNumber", v."sideNumber", c.company, v.active,
--            v."deletedAt", v."createdAt", v."gpsMobilePhone" AS raw,
--            btrim(v."gpsMobilePhone", E' \t\n\r\f\x0B') AS key
--       FROM "vehicles" v JOIN "carriers" c ON c.id = v."carrierId"
--      WHERE v."gpsMobilePhone" IS NOT NULL
--   ), ranked AS (
--     SELECT src.*,
--            row_number() OVER (PARTITION BY key ORDER BY ("deletedAt" IS NULL) DESC,
--                               "createdAt" DESC, id DESC) AS rn,
--            count(*) OVER (PARTITION BY key) AS n
--       FROM src WHERE key <> '' AND key <> 'UNKNOWN'
--   )
--   SELECT key, n AS vehicles_with_key, "plateNumber", "sideNumber", company,
--          active, "deletedAt" IS NOT NULL AS deleted, "createdAt",
--          CASE WHEN rn = 1 AND "deletedAt" IS NULL THEN 'GETS DEVICE (uzywany)'
--               WHEN rn = 1 THEN 'device wolny (deleted vehicles only)'
--               WHEN "deletedAt" IS NULL THEN 'STAYS WITHOUT DEVICE'
--               ELSE 'deleted, no device' END AS outcome
--     FROM ranked WHERE n > 1 ORDER BY key, rn;
--
-- PF-2. Counters — expected_devices / expected_uzywany / expected_wolny are
-- what PD-1 must show after the deploy; the rest are the shapes that are
-- skipped or need a human look:
--
--   WITH src AS (
--     SELECT v."deletedAt", v.active, u.active AS carrier_user_active,
--            c."deletedAt" AS carrier_deleted_at, v."gpsMobilePhone" AS raw,
--            btrim(v."gpsMobilePhone", E' \t\n\r\f\x0B') AS key
--       FROM "vehicles" v JOIN "carriers" c ON c.id = v."carrierId"
--       JOIN "users" u ON u.id = c."userId"
--   ), k AS (
--     SELECT *, (key <> '' AND key <> 'UNKNOWN') AS real_key FROM src
--   )
--   SELECT count(*)                                              AS vehicles_total,
--          count(*) FILTER (WHERE raw IS NULL)                   AS skip_null,
--          count(*) FILTER (WHERE raw = '')                      AS skip_empty,
--          count(*) FILTER (WHERE raw <> '' AND key = '')        AS skip_whitespace_only,
--          count(*) FILTER (WHERE key = 'UNKNOWN')               AS skip_unknown,
--          count(DISTINCT key) FILTER (WHERE real_key)           AS expected_devices,
--          count(DISTINCT key) FILTER (WHERE real_key AND "deletedAt" IS NULL)
--                                                                AS expected_uzywany,
--          count(DISTINCT key) FILTER (WHERE real_key)
--            - count(DISTINCT key) FILTER (WHERE real_key AND "deletedAt" IS NULL)
--                                                                AS expected_wolny,
--          count(*) FILTER (WHERE real_key AND "deletedAt" IS NULL)
--            - count(DISTINCT key) FILTER (WHERE real_key AND "deletedAt" IS NULL)
--                                                                AS live_vehicles_left_without_device,
--          count(*) FILTER (WHERE real_key AND "deletedAt" IS NOT NULL)
--                                                                AS deleted_vehicles_with_key,
--          count(*) FILTER (WHERE real_key AND "deletedAt" IS NULL AND NOT active)
--                                                                AS inactive_vehicles_with_key,
--          count(*) FILTER (WHERE real_key AND "deletedAt" IS NULL
--                             AND (NOT carrier_user_active OR carrier_deleted_at IS NOT NULL))
--                                                                AS vehicles_of_inactive_carrier_with_key,
--          count(*) FILTER (WHERE real_key AND key <> raw)       AS values_trimmed,
--          count(*) FILTER (WHERE real_key AND upper(key) = 'UNKNOWN')
--                                                                AS unknown_case_variants_become_devices,
--          count(*) FILTER (WHERE real_key AND key ~ '[^\x20-\x7E]')
--                                                                AS non_ascii_or_control_chars
--     FROM k;
--
-- `unknown_case_variants_become_devices` ('unknown', 'Unknown') and
-- `non_ascii_or_control_chars` (e.g. a non-breaking space, which the api's
-- `.trim()` would strip but WS does not) become devices as they are — list
-- them with `… WHERE upper(key) = 'UNKNOWN' AND key <> 'UNKNOWN'` /
-- `… WHERE key ~ '[^\x20-\x7E]'` on the same CTE and fix by hand if needed.
--
-- ── Post-deploy checks (staging, then prod) ─────────────────────────────────
--
-- PD-1. Devices per status = expected_* of PF-2 (all rows are live right after
-- the deploy; no 'serwis' row is created):
--
--   SELECT status, count(*) FROM "gps_devices" WHERE "deletedAt" IS NULL
--    GROUP BY 1 ORDER BY 1;
--
-- PD-2. Every 'uzywany' row is linked and no other row is — 0 rows (the CHECK
-- guarantees it; the query is cheap):
--
--   SELECT id, number, status, "vehicleId" FROM "gps_devices"
--    WHERE (status = 'uzywany') <> ("vehicleId" IS NOT NULL);
--
-- PD-3. No device on a soft-deleted vehicle — 0 rows:
--
--   SELECT d.number, v."plateNumber", v."deletedAt"
--     FROM "gps_devices" d JOIN "vehicles" v ON v.id = d."vehicleId"
--    WHERE v."deletedAt" IS NOT NULL;
--
-- PD-4. A linked device carries the vehicle's own number — 0 rows (stays 0
-- from stage 10 on, the api dual-writes gpsMobilePhone):
--
--   SELECT d.number, v."plateNumber", v."gpsMobilePhone"
--     FROM "gps_devices" d JOIN "vehicles" v ON v.id = d."vehicleId"
--    WHERE d.number IS DISTINCT FROM btrim(v."gpsMobilePhone", E' \t\n\r\f\x0B');
--
-- PD-5. Live vehicles with a real number but no device = the
-- 'STAYS WITHOUT DEVICE' rows of PF-1 (count = live_vehicles_left_without_device):
--
--   SELECT v."plateNumber", c.company, v."gpsMobilePhone"
--     FROM "vehicles" v JOIN "carriers" c ON c.id = v."carrierId"
--    WHERE v."deletedAt" IS NULL
--      AND btrim(v."gpsMobilePhone", E' \t\n\r\f\x0B') NOT IN ('', 'UNKNOWN')
--      AND NOT EXISTS (SELECT 1 FROM "gps_devices" d WHERE d."vehicleId" = v.id)
--    ORDER BY 3, 1;

-- ── 1. Enum, table, indexes, foreign keys (= prisma migrate diff) ───────────
-- CreateEnum
CREATE TYPE "GpsDeviceStatus" AS ENUM ('uzywany', 'wolny', 'serwis');

-- CreateTable
CREATE TABLE "gps_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "number" TEXT NOT NULL,
    "status" "GpsDeviceStatus" NOT NULL,
    "vehicleId" UUID,
    "notes" TEXT,
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "statusChangedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "gps_devices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gps_devices_vehicleId_key" ON "gps_devices"("vehicleId");

-- CreateIndex
CREATE INDEX "gps_devices_status_deletedAt_idx" ON "gps_devices"("status", "deletedAt");

-- AddForeignKey
ALTER TABLE "gps_devices" ADD CONSTRAINT "gps_devices_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_devices" ADD CONSTRAINT "gps_devices_statusChangedById_fkey" FOREIGN KEY ("statusChangedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 2. Hand-added invariants ────────────────────────────────────────────────
-- One live device per number; a soft-deleted device frees its number.
CREATE UNIQUE INDEX "GpsDevice_live_number_key"
  ON "gps_devices" ("number")
  WHERE "deletedAt" IS NULL;

-- uzywany ⇔ mounted. `status` is NOT NULL, so both sides are plain booleans.
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_uzywany_iff_vehicle"
  CHECK (("status" = 'uzywany') = ("vehicleId" IS NOT NULL));

-- A soft-deleted device is never mounted (with the CHECK above: never uzywany).
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_deleted_unmounted"
  CHECK ("deletedAt" IS NULL OR "vehicleId" IS NULL);

-- The number is stored trimmed (ASCII whitespace, see WS in the header) and
-- is never blank — so ' 123 ' and '123' cannot be two live devices.
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_number_trimmed_not_blank"
  CHECK ("number" <> '' AND "number" = btrim("number", E' \t\n\r\f\x0B'));

-- 'UNKNOWN' is the "no device" placeholder of migration 20260617130000.
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_number_not_placeholder"
  CHECK ("number" <> 'UNKNOWN');

-- ── 3. Backfill from vehicles.gpsMobilePhone (rules in the header) ──────────
INSERT INTO "gps_devices"
  ("number", "status", "vehicleId", "notes",
   "statusChangedAt", "statusChangedById", "createdAt", "updatedAt")
SELECT DISTINCT ON (src."key")
       src."key",
       (CASE WHEN src."deletedAt" IS NULL THEN 'uzywany' ELSE 'wolny' END)::"GpsDeviceStatus",
       CASE WHEN src."deletedAt" IS NULL THEN src."id" END,
       NULL,
       now() AT TIME ZONE 'UTC',
       NULL,
       now() AT TIME ZONE 'UTC',
       now() AT TIME ZONE 'UTC'
  FROM (
        SELECT v."id", v."createdAt", v."deletedAt",
               btrim(v."gpsMobilePhone", E' \t\n\r\f\x0B') AS "key"
          FROM "vehicles" AS v
         WHERE v."gpsMobilePhone" IS NOT NULL
       ) AS src
 WHERE src."key" <> ''
   AND src."key" <> 'UNKNOWN'
   AND NOT EXISTS (SELECT 1 FROM "gps_devices" AS d WHERE d."number" = src."key")
 ORDER BY src."key",
          (src."deletedAt" IS NULL) DESC,
          src."createdAt" DESC,
          src."id" DESC
ON CONFLICT DO NOTHING;
