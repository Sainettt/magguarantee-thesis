-- The external employee directory is gone: accounts, roles and the leader flag
-- are set only by an admin in the app («Użytkownicy»). Google sign-in stays and
-- keeps "authProvider" and "googleSub".
--
-- "role", "lider" and "active" keep the values they have today, so nobody gains
-- or loses access by this migration. A "roleOverride" that had not been copied
-- into "role" yet is discarded — it never granted anything until it was.
--
-- Forward-only. Dropping the table and the columns takes their indexes and CHECK
-- constraints ("stanowisko_role_mapping_*", "user_role_override_not_privileged")
-- with them; "user_lider_requires_lider_role" stays.

-- DropIndex
DROP INDEX "users_magspaceEmployeeId_key";

-- DropIndex
DROP INDEX "users_managedBy_idx";

-- AlterTable
ALTER TABLE "users" DROP COLUMN "directorySyncedAt",
DROP COLUMN "magspaceEmployeeId",
DROP COLUMN "managedBy",
DROP COLUMN "roleOverride";

-- DropTable
DROP TABLE "stanowisko_role_mappings";

-- DropEnum
DROP TYPE "UserManagedBy";
