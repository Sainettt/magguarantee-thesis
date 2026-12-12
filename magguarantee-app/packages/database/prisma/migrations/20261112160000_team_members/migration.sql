-- team_members — company-wide team rosters, stage T1 «Teams — общефирменные
-- команды» (package of 2026-11-12). docs/12 «TeamMember», docs/04 «Team»
-- («Пересмотрено 2026-11-12»).
--
-- User decisions 2026-11-12 (they cancel the 2026-10-29 decision "the team
-- catalog holds dispatch teams only"): a Team is a company-wide entity with two
-- rosters — dyspozytorzy and planiści. A planista is in exactly ONE team; a
-- dyspozytor is usually in one but may be in two (stage T3). This migration
-- creates the membership table that will hold both rosters:
--   * enum "TeamMemberKind" ('planista', 'dyspozytor') — which roster; the
--     values equal the role names;
--   * table "team_members" — PK ("teamId", "userId") (one row per team and
--     user), "kind", "createdAt"; no id / updatedAt / deletedAt — leaving a
--     team is a physical DELETE (the api writes the audit row);
--   * index "team_members_userId_idx" — "which team(s) is this user in";
--   * FK "teamId" → "teams" ON DELETE RESTRICT — a team with members cannot be
--     hard-deleted (the api pre-check answers 409; the DB backs it up);
--   * FK "userId" → "users" ON DELETE CASCADE — membership is part of the
--     user's record (like refresh_tokens / push_subscriptions);
--   * hand-added PARTIAL UNIQUE "TeamMember_planista_one_team_key" ON
--     ("userId") WHERE "kind" = 'planista' — a planista is in at most one team.
--     Prisma DSL cannot express a partial index and does not introspect it, so
--     `prisma migrate diff` stays empty. A violation reaches the api as P2002.
--     No plain unique on "userId": a dyspozytor may be in two teams (T3).
--
-- In T1 ONLY 'planista' rows are written (by the api — admin team management).
-- The table starts EMPTY: no backfill — no planista has a team on prod today.
-- dyspozytor rows appear in T3 (backfill from "users"."teamId"); until then the
-- dispatcher roster stays "users"."teamId".
--
-- NOT touched (the teams and dispatchers already set up on prod must survive
-- unchanged): table "teams" and its rows; "users"."teamId" with its FK
-- "users_teamId_fkey" and index "users_teamId_idx"; "vehicles"."dispatchTeamId"
-- with its FK "vehicles_dispatchTeamId_fkey" and index
-- "vehicles_dispatchTeamId_idx". No existing table, column, type or row
-- changes.
--
-- ADDITIVE, FORWARD-ONLY, DDL ONLY, NO BACKFILL. Safe on a filled database and
-- safe to deploy before the api code that writes the table: it runs in the CMD
-- of the `api` image, and an older api image simply ignores the table (Prisma
-- only touches the models it was generated with). Adding the two FKs to an
-- empty table takes a brief SHARE ROW EXCLUSIVE lock on "teams" and "users"
-- (writes wait for milliseconds, reads are not blocked). Runs in Postgres'
-- implicit transaction (no BEGIN / COMMIT) — any failure rolls everything back.
-- DDL below identical to `prisma migrate diff`; the partial unique at the end
-- is hand-added.
--
-- ── Rollback ────────────────────────────────────────────────────────────────
-- Rolling the api back needs no DB step (the old image ignores the table).
-- Removing the schema itself (only if really needed — it also drops every
-- planista membership entered since the deploy; the admin re-enters them):
--
--   DROP TABLE "team_members";
--   DROP TYPE "TeamMemberKind";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261112160000_team_members';
--
-- ── Pre-check on prod — read-only, BEFORE the deploy ────────────────────────
-- (via preprod-parity-agent, a row in docs/27). Save both outputs: the
-- post-deploy check must return exactly the same numbers.
--
--   SELECT (SELECT count(*) FROM "teams")                                      AS teams,
--          (SELECT count(*) FROM "teams" WHERE "active")                       AS teams_active,
--          (SELECT count(*) FROM "users" WHERE "teamId" IS NOT NULL)            AS users_with_team,
--          (SELECT count(*) FROM "vehicles" WHERE "dispatchTeamId" IS NOT NULL) AS vehicles_with_team;
--
--   SELECT t."name", t."active",
--          (SELECT count(*) FROM "users" u WHERE u."teamId" = t."id")            AS dispatchers,
--          (SELECT count(*) FROM "vehicles" v WHERE v."dispatchTeamId" = t."id") AS vehicles
--     FROM "teams" t
--    ORDER BY t."name";
--
-- ── Post-deploy check (staging, then prod) ──────────────────────────────────
-- 1. Re-run both pre-check queries: identical output (teams, dispatchers per
--    team, vehicles per team).
-- 2. The new table is there, empty, with its three indexes:
--
--   SELECT count(*) FROM "team_members";                     -- expected 0
--
--   SELECT "indexname" FROM pg_indexes
--    WHERE "schemaname" = 'public' AND "tablename" = 'team_members'
--    ORDER BY 1;
--   -- expected: TeamMember_planista_one_team_key, team_members_pkey,
--   --           team_members_userId_idx

-- CreateEnum
CREATE TYPE "TeamMemberKind" AS ENUM ('planista', 'dyspozytor');

-- CreateTable
CREATE TABLE "team_members" (
    "teamId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "TeamMemberKind" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("teamId","userId")
);

-- CreateIndex
CREATE INDEX "team_members_userId_idx" ON "team_members"("userId");

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Hand-added partial unique ─────────────────────────────────────────────
-- A planista is in at most one team. dyspozytor rows (T3) are not covered —
-- a dispatcher may sit in two teams. "Exactly one team per active planista"
-- is a process goal (admin UI / api), not a DB rule: the table starts empty.
CREATE UNIQUE INDEX "TeamMember_planista_one_team_key" ON "team_members" ("userId") WHERE "kind" = 'planista';
