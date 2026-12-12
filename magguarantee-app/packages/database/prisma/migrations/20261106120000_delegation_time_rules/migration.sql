-- Porozumienie time rules — stage 1 (docs/33 §5, §4.9, §7; plan approved
-- 2026-11-06, decisions 18, 19, 21, 22). Rules: docs/33 §4.1 (stale
-- auto-cancel), §4.2 («Przywróć»), §4.4 (break before the trip), §4.5 (48 h),
-- §4.6 (GPS at departure); docs/12 «Delegation» and «AppConfig».
--
-- ADDITIVE and forward-only, written for a FILLED database (staging has demo
-- delegations; prod has none until this release — docs/33 decision 6). Nothing
-- is dropped, renamed or rewritten except the NEW columns:
--
--   1. enum "DelegationCancelReason" (manual, auto_stale) and nine columns on
--      "delegations" — DDL identical to `prisma migrate diff`:
--        cancelledAt   TIMESTAMP(3), cancelledById UUID (FK → users ON DELETE
--        SET NULL), cancelReason — the cancel stamp, written on every
--        transition to `anulowany` (manual or the stale cron);
--        restoredAt    TIMESTAMP(3), restoredById UUID (FK → users ON DELETE
--        SET NULL) — the «Przywróć» stamp (admin, auto_stale rows only);
--        gpsDeviceNumberAtDeparture TEXT — GpsDevice.number at `w_trasie`;
--        breakAnchorAt / breakDeadlineAt DATE — the break snapshot at
--        `w_trasie`;
--        lateNotice BOOLEAN NOT NULL DEFAULT false — "< 48 h notice" snapshot
--        taken on create.
--      ADD COLUMN with no default / a constant default is metadata-only on
--      PG 11+ (no table rewrite). No index on the two new FKs — like
--      reportedById / verifiedById / readyById, nothing looks delegations up
--      by these actors. No new index for the stale cron either:
--      "delegations_status_departureAt_idx" (status, departureAt) covers
--      `status = 'zgloszony' AND "departureAt" < cut-off`.
--
--   2. Backfill (soft-deleted rows included, `updatedAt` NOT touched — it has
--      no DB default/trigger, so a raw UPDATE leaves it as is):
--      a. every `anulowany` row → cancelReason = 'manual', cancelledAt =
--         "updatedAt" (the last write before this release is the cancel in
--         practice — there is no edit path on a cancelled row).
--         cancelledById stays NULL = unknown actor (decision 19).
--      b. every `w_trasie` / `zjechal` row → gpsDeviceNumberAtDeparture = the
--         number of the vehicle's LIVE device NOW ("deletedAt" IS NULL AND
--         status = 'uzywany' AND "vehicleId" = the delegation's vehicle). The
--         device history is not kept anywhere, so "now" is the best proxy for
--         "at departure"; `gps_devices."vehicleId"` is UNIQUE, so at most one
--         device matches. A vehicle without a device → NULL → its wniosek will
--         be refused by the GPS gate (stage 3b). ⇒ fill the «Urządzenia GPS»
--         registry BEFORE this deploy (docs/33 §4.6, ops via docs/27).
--      c. every row → lateNotice = ("departureAt" − "reportedAt") < 48 h, the
--         default of AppConfig `delegation_min_notice_hours` (step 4). Both
--         columns are real UTC in `timestamp without time zone`, so the
--         interval does not depend on the session TimeZone. A reportedAt after
--         departureAt (negative interval) is late as well.
--      d. breakAnchorAt / breakDeadlineAt stay NULL — no «Po terminie
--         przerwy» marks for trips that departed before this release.
--
--   3. Two CHECKs, added AFTER the backfill so they validate it:
--        delegation_cancel_reason_with_cancelled_at
--          ("cancelReason" IS NULL) = ("cancelledAt" IS NULL)
--        delegation_restored_at_with_restored_by
--          ("restoredAt" IS NULL) = ("restoredById" IS NULL)
--      Deliberately NOT checked:
--        - cancelledById — NULL = the system (auto_stale) or an unknown actor
--          (pre-migration manual rows), and its FK SET NULL must always fire;
--        - any tie to `status` — «Przywróć» puts the row back to `zgloszony`
--          and KEEPS the cancel stamp as history (decision 18).
--      Consequence: restoredById's FK SET NULL is rejected by the CHECK, i.e. a
--      user who restored a delegation cannot be hard-deleted. Unreachable
--      today (only admins restore; the only physical user DELETE is a
--      carrier's shadow login inside the carrier hard-delete).
--
--   4. Two `app_config` rows — the same keys / values / descriptions as
--      APP_CONFIG_ENTRIES in prisma/seed-data.ts (the seed is create-only):
--        delegation_min_notice_hours         = 48  (docs/33 §4.5)
--        delegation_stale_grace_working_days = 1   (docs/33 §4.1)
--      `value` is a string column; `updatedAt` has no DB default (Prisma
--      `@updatedAt`) and is set to CURRENT_TIMESTAMP like earlier inserts.
--      `ON CONFLICT ("key") DO NOTHING` — an existing key is never overwritten.
--      Not on the «Ustawienia» screen (edited by SQL — docs/33 §4.9).
--
-- Steps 2 and 4 are idempotent (guarded by `IS NULL` / `NOT "lateNotice"` /
-- ON CONFLICT) and safe to re-run by hand. The whole script runs in Postgres'
-- implicit transaction: if a CHECK fails, nothing is applied. The enum is
-- created by CREATE TYPE in the same transaction, so step 2a may use its
-- values (unlike ALTER TYPE … ADD VALUE).
--
-- ── Pre-flight on staging / prod — read-only, before the deploy ───────────
-- (via preprod-parity-agent, docs/27). Save the output; the post-deploy checks
-- compare against it.
--
-- PF-33.1 — rows per status (the backfill touches anulowany / w_trasie /
-- zjechal / all):
--
--   SELECT status, count(*) AS total,
--          count(*) FILTER (WHERE "deletedAt" IS NOT NULL) AS soft_deleted
--     FROM "delegations" GROUP BY 1 ORDER BY 1;
--
-- PF-33.2 — departed trips that will get NO GPS snapshot (the vehicle has no
-- live device right now). Every row listed here is a trip whose wniosek the
-- GPS gate will refuse; mount the device in the registry first if it was
-- physically there:
--
--   SELECT d.id, v."plateNumber", d.status, d."actualDepartureAt"
--     FROM "delegations" d JOIN "vehicles" v ON v.id = d."vehicleId"
--    WHERE d.status IN ('w_trasie', 'zjechal')
--      AND NOT EXISTS (SELECT 1 FROM "gps_devices" g
--                       WHERE g."vehicleId" = d."vehicleId"
--                         AND g."deletedAt" IS NULL AND g.status = 'uzywany')
--    ORDER BY 2, 4;
--
-- ── Post-deploy checks — right after the deploy, before new writes ─────────
--
-- PD-33.1 — cancel stamp: `stamped` = PF-33.1 anulowany total, `mismatched` = 0:
--
--   SELECT count(*) FILTER (WHERE "cancelReason" = 'manual') AS stamped,
--          count(*) FILTER (WHERE status = 'anulowany'
--                             AND ("cancelReason" IS NULL
--                                  OR "cancelledAt" IS DISTINCT FROM "updatedAt"))
--                                                            AS mismatched
--     FROM "delegations";
--
-- PD-33.2 — GPS snapshot: `without_snapshot` = PF-33.2 row count:
--
--   SELECT count(*) FILTER (WHERE "gpsDeviceNumberAtDeparture" IS NOT NULL) AS with_snapshot,
--          count(*) FILTER (WHERE "gpsDeviceNumberAtDeparture" IS NULL)     AS without_snapshot
--     FROM "delegations" WHERE status IN ('w_trasie', 'zjechal');
--
-- PD-33.3 — lateNotice matches the 48 h rule on every row — 0:
--
--   SELECT count(*) FROM "delegations"
--    WHERE "lateNotice" <> (("departureAt" - "reportedAt") < interval '48 hours');
--
-- PD-33.4 — both CHECKs present and validated (plus the two older ones):
--
--   SELECT conname, convalidated FROM pg_constraint
--    WHERE conrelid = '"delegations"'::regclass AND contype = 'c' ORDER BY 1;
--
-- PD-33.5 — the AppConfig rows:
--
--   SELECT "key", "value" FROM "app_config"
--    WHERE "key" IN ('delegation_min_notice_hours',
--                    'delegation_stale_grace_working_days')
--    ORDER BY "key";

-- ── 1. Enum + columns + FKs ─────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "DelegationCancelReason" AS ENUM ('manual', 'auto_stale');

-- AlterTable
ALTER TABLE "delegations" ADD COLUMN     "breakAnchorAt" DATE,
ADD COLUMN     "breakDeadlineAt" DATE,
ADD COLUMN     "cancelReason" "DelegationCancelReason",
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "cancelledById" UUID,
ADD COLUMN     "gpsDeviceNumberAtDeparture" TEXT,
ADD COLUMN     "lateNotice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "restoredAt" TIMESTAMP(3),
ADD COLUMN     "restoredById" UUID;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_restoredById_fkey" FOREIGN KEY ("restoredById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 2. Backfill ─────────────────────────────────────────────────────────────
-- 2a. Cancel stamp of the rows cancelled before this release (decision 19).
UPDATE "delegations"
   SET "cancelReason" = 'manual',
       "cancelledAt"  = "updatedAt"
 WHERE "status" = 'anulowany'
   AND "cancelReason" IS NULL;

-- 2b. GPS snapshot of the departed rows — the vehicle's live device now.
UPDATE "delegations" AS d
   SET "gpsDeviceNumberAtDeparture" = g."number"
  FROM "gps_devices" AS g
 WHERE g."vehicleId" = d."vehicleId"
   AND g."deletedAt" IS NULL
   AND g."status" = 'uzywany'
   AND d."status" IN ('w_trasie', 'zjechal')
   AND d."gpsDeviceNumberAtDeparture" IS NULL;

-- 2c. "< 48 h notice" snapshot (default threshold of step 4).
UPDATE "delegations"
   SET "lateNotice" = true
 WHERE ("departureAt" - "reportedAt") < interval '48 hours'
   AND NOT "lateNotice";

-- 2d. breakAnchorAt / breakDeadlineAt — intentionally left NULL.

-- ── 3. Same-row pairs ───────────────────────────────────────────────────────
ALTER TABLE "delegations"
  ADD CONSTRAINT "delegation_cancel_reason_with_cancelled_at"
  CHECK (("cancelReason" IS NULL) = ("cancelledAt" IS NULL));

ALTER TABLE "delegations"
  ADD CONSTRAINT "delegation_restored_at_with_restored_by"
  CHECK (("restoredAt" IS NULL) = ("restoredById" IS NULL));

-- ── 4. Time-rule thresholds in app_config ───────────────────────────────────
INSERT INTO "app_config" ("key", "value", "description", "updatedAt")
VALUES
  ('delegation_min_notice_hours', '48',
   'Wyjazdy (docs/33 §4.5, porozumienie §3.4), godziny — minimalne wyprzedzenie zgłoszenia wyjazdu: wyjazd zgłoszony mniej niż N godzin przed planowanym wyjazdem (departureAt − reportedAt < N) nie jest objęty gwarancją — formularz wyjazdu ostrzega, wniosek jest zablokowany. Wynik zapisywany na wyjeździe przy zgłoszeniu (lateNotice): zmiana progu działa tylko na nowe wyjazdy.',
   CURRENT_TIMESTAMP),
  ('delegation_stale_grace_working_days', '1',
   'Wyjazdy (docs/33 §4.1), dni robocze (kalendarz polski) — wyjazd „zgłoszony”, który nie ruszył, jest anulowany automatycznie (zadanie codzienne, rano), gdy po planowanym dniu wyjazdu minie N pełnych dni roboczych (N = 1: wyjazd w piątek → anulowanie we wtorek rano). Nie dotyczy wyjazdów „Załadowany” ani przywróconych przez admina.',
   CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
