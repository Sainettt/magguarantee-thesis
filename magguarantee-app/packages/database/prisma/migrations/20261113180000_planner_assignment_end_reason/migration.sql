-- planner_assignment_end_reason — «Машина без planisty и команды», stage B:
-- removing the planista from a vehicle (decisions of 2026-11-13). docs/12
-- «VehiclePlannerAssignment» / «Vehicle» («Пересмотрено 2026-11-13, стадия B»),
-- docs/04 «Vehicle» / «VehiclePlannerAssignment».
--
-- User decisions (2026-11-13):
--   * the planista can be REMOVED from a vehicle (e.g. he gave it up): the
--     vehicle becomes «bez planisty», delegations on it are blocked (stage-A
--     gate: planista AND team) until a new planista is set the stage-A way
--     (edit form while "plannerId" IS NULL → a new 'assign' journal row);
--   * an admin or the lider of that planista may remove him, an opiekun may
--     not; never while the vehicle has an unfinished delegation (zgloszony /
--     gotowy / w_trasie); the reason is mandatory — all checked by the api;
--   * the vehicle's team ("dispatchTeamId") stays as it is.
--
-- The api does the removal in one transaction: "vehicles"."plannerId" = NULL
-- and the open journal row is closed with "validTo" = now, "endedById" = the
-- remover, "endReason" = the reason (one UPDATE). The journal must remember who
-- removed the planista and why — hence the two new nullable columns. A row
-- closed by a TRANSFER (the next row is 'transfer') and an open row keep both
-- NULL. "endReason" IS NOT NULL is the durable marker of «closed by removal»:
-- "endedById" can be nulled by its FK, the reason cannot.
--
--   1. Generated DDL (identical to `prisma migrate diff` from the previous
--      schema): ADD COLUMN "endReason" TEXT, "endedById" UUID (both nullable,
--      no default); FK "endedById" → "users" ON DELETE SET NULL (like
--      "actorId": the journal outlives the user row).
--
--   2. Hand-added (Prisma DSL cannot express them; Prisma does not introspect
--      CHECKs, so `migrate diff` stays empty):
--        CHECK vehicle_planner_assignment_end_reason_closed
--          "endReason" IS NULL OR "validTo" IS NOT NULL
--          — a reason exists only on a CLOSED row.
--        CHECK vehicle_planner_assignment_ended_by_has_reason
--          "endedById" IS NULL OR "endReason" IS NOT NULL
--          — whoever removed the planista said why; with the CHECK above it
--          also keeps "endedById" off open rows. ONE direction only: ON
--          DELETE SET NULL nulls "endedById" and must stay able to fire, so
--          "both or neither" is deliberately NOT a rule.
--        CHECK vehicle_planner_assignment_end_reason_not_blank
--          "endReason" IS NULL OR btrim("endReason", WS) <> ''
--        CHECK vehicle_planner_assignment_end_reason_length
--          "endReason" IS NULL OR char_length("endReason") <= 500
--      WS = the ASCII whitespace set E' \t\n\r\f\x0B' (space, TAB, LF, CR, FF,
--      VT) — the literal of gps_device_number_trimmed_not_blank; a subset of
--      what JS `String.prototype.trim` strips, so any reason the api accepts
--      after `.trim()` passes. Stricter than vehicle_planner_transfer_reason_
--      not_blank (plain btrim = spaces only) on purpose: a tab / newline-only
--      reason is blank too. The stored value is NOT required to be trimmed
--      (the api trims it; a reason is free text, not an identifier).
--      500 = PLANNER_TRANSFER_REASON_MAX, the bound of every planista-related
--      reason in shared; like gps_device_gps_id_length it is a CHECK because
--      the column is new (the CHECK cannot fail on deploy). The DB is never
--      STRICTER than Zod: `char_length` counts code points, JS `.length`
--      counts UTF-16 code units (≥ code points). Raising it later = one
--      DROP / ADD CONSTRAINT migration.
--      No "removal-closed row is not followed by a 'transfer' row" rule — it is
--      cross-row; the api writes both kinds of closing.
--
-- Untouched: every existing row gets NULL in both columns, and NULL passes all
-- four CHECKs (the closed-row CHECK reads only "endReason"); existing rows
-- closed by transfers stay «closed by transfer». No backfill — before stage B
-- no planista was ever removed. The partial unique
-- "VehiclePlannerAssignment_open_vehicle_key" (≤1 open row per vehicle),
-- vehicle_planner_assignment_valid_range / _transfer_link, the enum
-- "PlannerAssignmentSource" and "vehicles" are not changed: after a removal
-- the vehicle simply has no open row, and a later 'assign' row opens one.
--
-- `ADD COLUMN` without a DEFAULT is metadata-only (no table rewrite); each ADD
-- CONSTRAINT … CHECK scans the small journal table once under ACCESS
-- EXCLUSIVE (milliseconds); the FK validation scans the new all-NULL column.
-- An older api image ignores the columns (Prisma selects named columns) and
-- never writes them — allowed by every constraint. Postgres runs the whole
-- script in one implicit transaction (no BEGIN / COMMIT in it): if anything
-- fails, nothing applies. Not re-runnable by hand (ADD COLUMN would fail) and
-- not needed: Prisma records it once.
--
-- ── Rollback ────────────────────────────────────────────────────────────────
-- * Rolling the api back to the previous image needs NO DB step: it neither
--   reads nor writes the columns. Removals made by the new api stay correct
--   data for the old image (closed row + vehicle without a planista — the
--   stage-A state); it just cannot show who removed and why.
-- * Dropping the columns (only together with removing stage B for good; loses
--   the removal history):
--
--     ALTER TABLE "vehicle_planner_assignments"
--       DROP CONSTRAINT "vehicle_planner_assignment_end_reason_length",
--       DROP CONSTRAINT "vehicle_planner_assignment_end_reason_not_blank",
--       DROP CONSTRAINT "vehicle_planner_assignment_ended_by_has_reason",
--       DROP CONSTRAINT "vehicle_planner_assignment_end_reason_closed",
--       DROP CONSTRAINT "vehicle_planner_assignments_endedById_fkey",
--       DROP COLUMN "endedById",
--       DROP COLUMN "endReason";
--     DELETE FROM "_prisma_migrations"
--      WHERE "migration_name" = '20261113180000_planner_assignment_end_reason';
--
-- ── Post-deploy checks (staging, then prod) ─────────────────────────────────
--
-- PD-B.1. Right after the deploy nothing was removed yet — 0 / 0:
--
--   SELECT count("endedById") AS ended_by, count("endReason") AS end_reason
--     FROM "vehicle_planner_assignments";
--
-- PD-B.2. The columns — two rows `endReason | text | YES | NULL`,
-- `endedById | uuid | YES | NULL`:
--
--   SELECT column_name, data_type, is_nullable, column_default
--     FROM information_schema.columns
--    WHERE table_schema = current_schema()
--      AND table_name = 'vehicle_planner_assignments'
--      AND column_name IN ('endedById', 'endReason')
--    ORDER BY 1;
--
-- PD-B.3. Constraints of the journal — six CHECKs (end_reason_closed,
-- end_reason_length, end_reason_not_blank, ended_by_has_reason, transfer_link,
-- valid_range), all convalidated = t, and the FK
-- "vehicle_planner_assignments_endedById_fkey" … ON DELETE SET NULL:
--
--   SELECT conname, contype, convalidated, pg_get_constraintdef(oid)
--     FROM pg_constraint
--    WHERE conrelid = '"vehicle_planner_assignments"'::regclass
--      AND (contype = 'c' OR conname = 'vehicle_planner_assignments_endedById_fkey')
--    ORDER BY conname;
--
-- PD-B.4 (any time later). «Open row ⇔ planista» still holds after removals —
-- 0 rows:
--
--   SELECT v."id", v."plateNumber", v."plannerId", a."plannerId" AS open_row_planner
--     FROM "vehicles" v
--     LEFT JOIN "vehicle_planner_assignments" a
--       ON a."vehicleId" = v."id" AND a."validTo" IS NULL
--    WHERE v."plannerId" IS DISTINCT FROM a."plannerId";

-- ── 1. New columns + FK (= prisma migrate diff) ─────────────────────────────
-- AlterTable
ALTER TABLE "vehicle_planner_assignments" ADD COLUMN     "endReason" TEXT,
ADD COLUMN     "endedById" UUID;

-- AddForeignKey
ALTER TABLE "vehicle_planner_assignments" ADD CONSTRAINT "vehicle_planner_assignments_endedById_fkey" FOREIGN KEY ("endedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── 2. Hand-added invariants ────────────────────────────────────────────────
-- A removal reason exists only on a closed row.
ALTER TABLE "vehicle_planner_assignments"
  ADD CONSTRAINT "vehicle_planner_assignment_end_reason_closed"
  CHECK ("endReason" IS NULL OR "validTo" IS NOT NULL);

-- Who removed the planista ⇒ why. One direction only: the FK's SET NULL on
-- "endedById" must keep working (see the header).
ALTER TABLE "vehicle_planner_assignments"
  ADD CONSTRAINT "vehicle_planner_assignment_ended_by_has_reason"
  CHECK ("endedById" IS NULL OR "endReason" IS NOT NULL);

-- The reason is never blank (ASCII whitespace, see WS in the header).
ALTER TABLE "vehicle_planner_assignments"
  ADD CONSTRAINT "vehicle_planner_assignment_end_reason_not_blank"
  CHECK ("endReason" IS NULL OR btrim("endReason", E' \t\n\r\f\x0B') <> '');

-- ≤ 500 characters (PLANNER_TRANSFER_REASON_MAX; Zod caps it at the same 500).
ALTER TABLE "vehicle_planner_assignments"
  ADD CONSTRAINT "vehicle_planner_assignment_end_reason_length"
  CHECK ("endReason" IS NULL OR char_length("endReason") <= 500);
