-- drop_users_lider_email_team_id — contract step (2026-11-17, user's go).
-- docs/12 «User», docs/04 «User» / «Team».
--
-- Drops two columns of "users" that the api has neither read nor written for
-- at least one release (expand → contract):
--   * "liderEmail" — superseded by "liderId" (docs/29 R8, migration
--     20260928120000_vehicle_planner_transfer copied the matches). Kept "one
--     more release" for inspection; prod's database was recreated on
--     2026-10-29, after that, so prod has never written it (pre-check 1).
--   * "teamId" (+ FK "users_teamId_fkey", index "users_teamId_idx", Prisma
--     relations User.team / Team.dispatchers) — the pre-T3 dispatcher roster.
--     T3 (20261113140000_team_members_dispatchers_backfill, deployed) copied
--     it into "team_members" and froze it; T3 is live and the rollback to the
--     T2 image it protected is no longer needed.
--
-- DDL only, no data rewrite. ALTER TABLE takes an ACCESS EXCLUSIVE lock on
-- "users" for the moment of the catalog change (DROP COLUMN does not rewrite
-- the table) — milliseconds on a table of a few hundred rows.
--
-- Deploy window: the previous api image's Prisma client still SELECTs both
-- columns on every full `user` read (the JWT strategy reads the user on each
-- request). If the old container is still serving after this DDL commits, its
-- authenticated requests fail until it is replaced — seconds, the same window
-- accepted for 20261105150000_drop_vehicle_gps_mobile_phone.
--
-- After this migration a rollback to an api image OLDER than T3 is impossible
-- (it reads "users"."teamId"). Rolling back to the previous image (T3 … stage B,
-- main db56223) is fine: it reads neither column.
--
-- ── Rollback ────────────────────────────────────────────────────────────────
-- The values are gone; only the empty columns can be restored:
--
--   ALTER TABLE "users" ADD COLUMN "liderEmail" TEXT, ADD COLUMN "teamId" UUID;
--   CREATE INDEX "users_teamId_idx" ON "users"("teamId");
--   ALTER TABLE "users" ADD CONSTRAINT "users_teamId_fkey" FOREIGN KEY ("teamId")
--     REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261117100000_drop_users_lider_email_team_id';
--
-- ── Pre-check on prod — read-only, BEFORE the deploy (optional) ─────────────
-- (via preprod-parity-agent, a row in docs/27). Nothing here blocks the
-- deploy; it only records what is being thrown away.
--
-- 1. "liderEmail" — expected 0 (prod never wrote it):
--
--   SELECT count(*) AS lider_email_set FROM "users" WHERE "liderEmail" IS NOT NULL;
--
-- 2. Frozen "teamId" values with no matching dispatcher row in "team_members".
--    Rows here are NORMAL when an admin removed a dispatcher from a team in the
--    T3 UI after the deploy (the frozen value stays behind); a row that is a
--    real member missing from the roster would be a T3 backfill gap — check
--    with the user before the deploy:
--
--   SELECT u."login", u."role", t."name" AS frozen_team
--     FROM "users" u
--     JOIN "teams" t ON t."id" = u."teamId"
--    WHERE NOT EXISTS (SELECT 1 FROM "team_members" m
--                       WHERE m."teamId" = u."teamId" AND m."userId" = u."id")
--    ORDER BY u."login";

-- DropForeignKey
ALTER TABLE "users" DROP CONSTRAINT "users_teamId_fkey";

-- DropIndex
DROP INDEX "users_teamId_idx";

-- AlterTable
ALTER TABLE "users" DROP COLUMN "liderEmail",
DROP COLUMN "teamId";
