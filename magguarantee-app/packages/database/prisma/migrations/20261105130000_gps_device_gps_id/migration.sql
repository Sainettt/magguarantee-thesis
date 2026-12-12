-- «ID urządzenia» of a GPS device — stage 15 (docs/31 follow-up, 2026-11-05);
-- docs/12 «GpsDevice», docs/04 «GpsDevice», UI contract docs/14 §20.9 (stage 13
-- note B). User decisions 2026-11-05: free text, trimmed, ≤ 64 characters,
-- UNIQUE among live devices, REQUIRED only in the registry «Dodaj urządzenie»
-- dialog (Zod / api), editable later.
--
-- `gps_devices."number"` (since 20261104130000_gps_devices) stays the device's
-- identity and is not edited. `"gpsId"` is the device's OWN ID, a separate
-- free-text attribute. The column is NULLABLE on purpose: the devices of the
-- stage-9 backfill and the ones auto-created from the vehicle form (by number)
-- have no ID, and NULL = "no ID yet" (never ''). "Required on create" and
-- "a set ID cannot be cleared" are api rules, not DB ones.
--
-- ADDITIVE, PURE DDL on a new empty column — nothing to backfill, NO pre-flight
-- needed. It runs in the CMD of the `api` image in the same deploy as
-- 20261104130000_gps_devices (which creates the table) and
-- 20261105120000_trailer_side_clearance_metres; `migrate deploy` applies them
-- in timestamp order. Every statement succeeds on ANY content of "gps_devices":
-- the new column is NULL on every existing row, and NULL passes both CHECKs and
-- never enters the partial unique. `ADD COLUMN` without a DEFAULT is
-- metadata-only (no table rewrite); the partial index is built over zero rows.
-- An older api image ignores the column (Prisma selects named columns) and
-- leaves it NULL on insert — allowed by every constraint below.
--
--   1. ADD "gpsId" TEXT (nullable, no default) — DDL identical to `prisma
--      migrate diff`.
--
--   2. Hand-added (Prisma DSL cannot express them; Prisma does not introspect
--      CHECKs / partial indexes, so `migrate diff` stays empty):
--        PARTIAL UNIQUE "GpsDevice_live_gps_id_key" ON ("gpsId")
--                       WHERE "deletedAt" IS NULL AND "gpsId" IS NOT NULL
--          — one LIVE device per ID; a soft-deleted device frees its ID, any
--          number of devices may have none. (NULLs never collide in a unique
--          index anyway; the `IS NOT NULL` predicate keeps them out of the
--          index and states the intent.) Case-sensitive, like the number's
--          "GpsDevice_live_number_key": 'abc' and 'ABC' are two IDs. A
--          duplicate surfaces as Prisma P2002 with `meta.target = ["gpsId"]`
--          (parsed from the Postgres DETAIL `Key ("gpsId")=(…)`) — the api
--          maps it to 409 GPS_DEVICE_GPS_ID_TAKEN.
--        CHECK gps_device_gps_id_trimmed_not_blank
--          "gpsId" IS NULL OR ("gpsId" <> '' AND "gpsId" = btrim("gpsId", WS))
--          — the twin of gps_device_number_trimmed_not_blank: ' A1 ' and 'A1'
--          cannot be two live IDs, and '' is not a second spelling of "no ID".
--        CHECK gps_device_gps_id_length
--          "gpsId" IS NULL OR char_length("gpsId") <= 64
--      WS = the ASCII whitespace set E' \t\n\r\f\x0B' (space, TAB, LF, CR, FF,
--      VT), the same literal as the number CHECK — all ASCII, valid in any
--      server encoding, a subset of what JS `String.prototype.trim` strips, so
--      an ID trimmed by the api always passes.
--
--      Why a length CHECK here when "number" has none: the number column was
--      filled by the stage-9 backfill from legacy `vehicles.gpsMobilePhone`
--      values of unknown length, and that migration had to succeed on any data
--      — a length CHECK there could have failed the deploy. "gpsId" is new and
--      empty, so this CHECK cannot fail; and 64 is a storage / format bound
--      fixed by the owner, not a tunable product threshold (unlike the trailer
--      5.00 m cap, which stays Zod-only). The DB is never STRICTER than Zod:
--      `char_length` counts code points, Zod `.max(64)` counts UTF-16 code
--      units (≥ code points), so every value Zod accepts passes. Raising the
--      limit later = one DROP / ADD CONSTRAINT migration on a small table.
--
-- Not re-runnable by hand (ADD COLUMN would fail) and not needed: Prisma
-- records it once. Postgres runs the whole script in one implicit transaction
-- (no BEGIN / COMMIT in it): if anything fails, nothing of steps 1–2 applies.
--
-- ── Post-deploy checks (staging, then prod) ─────────────────────────────────
--
-- PD-G.1. Right after the deploy, before anyone edits the registry: every
-- device has no ID — with_gps_id = 0, devices = PD-1 of 20261104130000 summed
-- (live + soft-deleted):
--
--   SELECT count(*) AS devices, count("gpsId") AS with_gps_id FROM "gps_devices";
--
-- PD-G.2. The column — one row `gpsId | text | YES | NULL`:
--
--   SELECT column_name, data_type, is_nullable, column_default
--     FROM information_schema.columns
--    WHERE table_schema = current_schema() AND table_name = 'gps_devices'
--      AND column_name = 'gpsId';
--
-- PD-G.3. The partial unique and both CHECKs — three rows: the index
-- definition `CREATE UNIQUE INDEX "GpsDevice_live_gps_id_key" … WHERE
-- (("deletedAt" IS NULL) AND ("gpsId" IS NOT NULL))`, and the two CHECKs with
-- convalidated = t:
--
--   SELECT indexname AS name, indexdef AS definition, NULL::boolean AS convalidated
--     FROM pg_indexes
--    WHERE schemaname = current_schema() AND tablename = 'gps_devices'
--      AND indexname = 'GpsDevice_live_gps_id_key'
--   UNION ALL
--   SELECT conname, pg_get_constraintdef(oid), convalidated
--     FROM pg_constraint
--    WHERE conrelid = '"gps_devices"'::regclass
--      AND conname IN ('gps_device_gps_id_trimmed_not_blank', 'gps_device_gps_id_length')
--    ORDER BY 1;

-- ── 1. New column (= prisma migrate diff) ───────────────────────────────────
-- AlterTable
ALTER TABLE "gps_devices" ADD COLUMN "gpsId" TEXT;

-- ── 2. Hand-added invariants ────────────────────────────────────────────────
-- One live device per ID; a soft-deleted device frees its ID; NULL = no ID.
CREATE UNIQUE INDEX "GpsDevice_live_gps_id_key"
  ON "gps_devices" ("gpsId")
  WHERE "deletedAt" IS NULL AND "gpsId" IS NOT NULL;

-- The ID is stored trimmed (ASCII whitespace, see WS in the header) and is
-- never blank — "no ID" is NULL only.
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_gps_id_trimmed_not_blank"
  CHECK ("gpsId" IS NULL OR ("gpsId" <> '' AND "gpsId" = btrim("gpsId", E' \t\n\r\f\x0B')));

-- ≤ 64 characters (owner decision 2026-11-05; Zod caps it at the same 64).
ALTER TABLE "gps_devices"
  ADD CONSTRAINT "gps_device_gps_id_length"
  CHECK ("gpsId" IS NULL OR char_length("gpsId") <= 64);
