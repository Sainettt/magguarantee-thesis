-- «+ opłaty drogowe» on the vehicle rates (2026-11-05); docs/12 «Vehicle»,
-- UI contract docs/14 §6.15 / §6.4.1. ONE boolean for all four EUR/km rates
-- (rateDe / rateUe / rateExport / rateImport): true = road tolls are charged
-- on top of the rate. Informational only — the claim calculation never reads
-- the vehicle rates. User decision 2026-11-05: every existing vehicle starts
-- UNTICKED (false); an admin ticks the ones that need it by hand.
--
-- ADDITIVE, PURE DDL — nothing to backfill, NO pre-flight needed. `ADD COLUMN
-- … NOT NULL DEFAULT false` with a constant default is metadata-only on
-- PostgreSQL ≥ 11 (no table rewrite); every existing row reads false. An older
-- api image ignores the column (Prisma selects named columns) and gets the
-- default on insert. Rollback = the image rollback; the column can stay.

-- AlterTable
ALTER TABLE "vehicles" ADD COLUMN     "ratesPlusTolls" BOOLEAN NOT NULL DEFAULT false;
