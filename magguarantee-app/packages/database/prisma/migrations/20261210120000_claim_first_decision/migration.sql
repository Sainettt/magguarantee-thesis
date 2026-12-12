-- claim_first_decision — the moment of the FIRST wniosek decision, kept apart
-- from `statusChangedAt` (docs/42 stage 2; docs/14 §27.7.1, §27.8, §27.18
-- items 4–5). docs/12 «Claim» + «Миграции», docs/04 «Claim».
--
-- Why: the carrier's claim history strip and «Zaakceptowane — {Warsaw month}»
-- need the moment of the first accept / reject decision, and whether it was
-- taken out of OCZEKUJE_NA_AUTORYZACJE (history step 2a «Autoryzacja»).
-- Today that is lost: `statusChangedAt` is re-stamped by the reklamacja
-- (filed AND decided), `_resetVerificationState` wipes the approverGate*
-- columns, and there is no status-history table.
--
-- 1. DDL (= `prisma migrate diff`, additive, metadata-only on PG >= 11):
--      "claims"."decidedAt"                TIMESTAMP(3) NULL
--      "claims"."decidedFromAuthorization" BOOLEAN NOT NULL DEFAULT false
--    No CHECK against "status": backfill gaps are legal (a decided claim may
--    keep NULL "decidedAt"). No index: summaries filter by carrier + status.
--    The api writes both columns on the decision edge
--    NA_WERYFIKACJI | OCZEKUJE_NA_AUTORYZACJE → ZAAKCEPTOWANO | ODRZUCONO and
--    never again (the reklamacja decision REKLAMACJA → … does not touch them).
--
-- 2. Backfill (only rows with status ZAAKCEPTOWANO / ODRZUCONO / REKLAMACJA;
--    soft-deleted rows included; "updatedAt" is not touched; both steps are
--    guarded by "decidedAt" IS NULL, so a re-run changes nothing it already
--    filled and never overwrites a value the new api wrote).
--
--    Step A — from audit_log. The only code path that decides a wniosek is
--    `PATCH /claims/:nrZgl` (`@Audit({ action: 'updateClaim', targetType:
--    'Claim', targetKey: req.params.nrZgl })`), so the source is the earliest
--    row with
--      action       = 'updateClaim'
--      "targetType" = 'Claim'
--      "targetKey"  = claims."nrZgl"            (raw nrZgl, slashes included —
--                                                 e.g. 'GWA/001/09/26')
--      "createdAt" >= claims."createdAt"         (guard against a reused nrZgl)
--      after  ->> 'status' IN ('ZAAKCEPTOWANO', 'ODRZUCONO')
--      before ->> 'status' IN ('NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE')
--    ordered by "createdAt", then id. `after` is the scrubbed ClaimDto
--    returned by the route, `before` is `_snapshotForAudit(existing)` trimmed
--    to the DTO keys — both carry `status` as the Prisma enum NAME
--    ('NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE'), NOT the DB label
--    ('NA WERYFIKACJI', 'OCZEKUJE NA AUTORYZACJĘ'). The three decided values
--    are the same in both spellings. The `before` filter drops the reklamacja
--    decisions, which log the same action with before.status = 'REKLAMACJA'.
--      "decidedAt"                := that row's "createdAt" (same request as
--                                    the decision; ~tens of ms after the
--                                    `statusChangedAt` the api stamped)
--      "decidedFromAuthorization" := before ->> 'status' = 'OCZEKUJE_NA_AUTORYZACJE'
--
--    Step B — fallback, no such audit row: "decidedAt" := "statusChangedAt"
--    when "reklamacjaSubmitted" = false (one-shot flag, never reset — with no
--    reklamacja nothing re-stamps "statusChangedAt" after the decision: the
--    verification checkpoint, limits refresh and delegation auto-recalc all
--    act only before the decision). Otherwise stays NULL (moment unknown).
--    "decidedFromAuthorization" stays false in the fallback.
--
--    Claims never decided (NA_WERYFIKACJI, OCZEKUJE_NA_AUTORYZACJE) stay
--    NULL / false.
--
-- ── Read-only checks ─────────────────────────────────────────────────────────
-- PD-1 (after deploy) — how the backfill went, by source:
--   SELECT c.status,
--          count(*)                                             AS decided,
--          count(*) FILTER (WHERE c."decidedAt" IS NULL)        AS still_null,
--          count(*) FILTER (WHERE c."decidedFromAuthorization") AS from_auth
--     FROM claims c
--    WHERE c.status IN ('ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA')
--    GROUP BY c.status ORDER BY c.status;
-- PD-2 (after deploy) — decided claims still NULL although a decision audit
--   row exists (= decided by the PREVIOUS api image in the deploy window).
--   Expected 0 rows; otherwise re-run steps A and B below as they are
--   (idempotent):
--   SELECT c."nrZgl", c.status, c."statusChangedAt"
--     FROM claims c
--    WHERE c.status IN ('ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA')
--      AND c."decidedAt" IS NULL
--      AND EXISTS (SELECT 1 FROM audit_log a
--                   WHERE a.action = 'updateClaim' AND a."targetType" = 'Claim'
--                     AND a."targetKey" = c."nrZgl"
--                     AND a."createdAt" >= c."createdAt"
--                     AND a.after  ->> 'status' IN ('ZAAKCEPTOWANO', 'ODRZUCONO')
--                     AND a.before ->> 'status' IN ('NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE'));
--
-- ── Rollback ────────────────────────────────────────────────────────────────
-- The previous api image never selects the two columns (Prisma lists columns
-- explicitly), so they can stay under it. A full revert, if ever wanted:
--   ALTER TABLE "claims" DROP COLUMN "decidedAt",
--                        DROP COLUMN "decidedFromAuthorization";
--   DELETE FROM "_prisma_migrations"
--    WHERE migration_name = '20261210120000_claim_first_decision';
-- Values the new api wrote are lost then; a later re-apply backfills again.

-- AlterTable
ALTER TABLE "claims" ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "decidedFromAuthorization" BOOLEAN NOT NULL DEFAULT false;

-- Backfill step A — the first decision recorded in audit_log.
WITH first_decision AS (
  SELECT DISTINCT ON (c."id")
         c."id"                                     AS claim_id,
         a."createdAt"                              AS decided_at,
         (a."before" ->> 'status') = 'OCZEKUJE_NA_AUTORYZACJE' AS from_authorization
    FROM "claims" c
    JOIN "audit_log" a
      ON a."targetType" = 'Claim'
     AND a."targetKey"  = c."nrZgl"
     AND a."action"     = 'updateClaim'
     AND a."createdAt" >= c."createdAt"
     AND (a."after"  ->> 'status') IN ('ZAAKCEPTOWANO', 'ODRZUCONO')
     AND (a."before" ->> 'status') IN ('NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE')
   WHERE c."status" IN ('ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA')
     AND c."decidedAt" IS NULL
   ORDER BY c."id", a."createdAt" ASC, a."id" ASC
)
UPDATE "claims" c
   SET "decidedAt"                = fd.decided_at,
       "decidedFromAuthorization" = fd.from_authorization
  FROM first_decision fd
 WHERE c."id" = fd.claim_id
   AND c."decidedAt" IS NULL;

-- Backfill step B — no audit row: statusChangedAt is still the decision
-- moment only when no reklamacja was ever filed.
UPDATE "claims"
   SET "decidedAt" = "statusChangedAt"
 WHERE "status" IN ('ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA')
   AND "decidedAt" IS NULL
   AND "reklamacjaSubmitted" = false;
