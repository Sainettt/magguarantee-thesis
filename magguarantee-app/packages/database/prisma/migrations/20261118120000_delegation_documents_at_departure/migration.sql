-- Document snapshots at departure (user decision 2026-11-18): «wherever a
-- document gates a function, if it WAS there for the moment that matters, the
-- function stays allowed even if the document is gone now». For the wniosek /
-- reklamacja that moment is the trip's DEPARTURE (`w_trasie`) — the same idea
-- as `gpsDeviceNumberAtDeparture` (docs/33 §4.6, §5, decisions 11, 12, 24;
-- migration 20261106120000_delegation_time_rules). Rules: docs/12
-- «Delegation», docs/04 «Delegation».
--
-- ADDITIVE and forward-only, written for a FILLED database (staging has demo
-- delegations). Nothing is dropped, renamed or rewritten except the two NEW
-- columns:
--
--   1. Two nullable columns on "delegations" — DDL identical to
--      `prisma migrate dev --create-only`:
--        agreementEffectiveAtDeparture  BOOLEAN — the vehicle was «na
--          porozumieniu» at departure: shared `isAgreementEffective` (flag
--          `agreement` + an approved live `agreement` scan);
--        carrierDocsCompleteAtDeparture BOOLEAN — shared
--          `missingCarrierDocuments(...)` was empty at departure (approved
--          live `insurance`; the `ceidg` / `krs` file of `registryKind`; the
--          `cabotage_de_insurance` file while `cabotageDe`).
--      NULL = no snapshot (never departed, or departed before this release
--      and unknown). From this release on the api writes true / false in
--      `markInTransit`, in the same update as `status`. No DEFAULT, no index
--      (nothing filters by them), no CHECK (like the GPS snapshot; «departed
--      ⇒ set» does not hold for history rows the backfill leaves NULL).
--      ADD COLUMN without a default is metadata-only (no table rewrite).
--
--   2. Backfill of the DEPARTED rows from the attachment history.
--      "Departed" = the row passed through `w_trasie`: status `w_trasie` /
--      `zjechal`, or `anulowany` cancelled from `w_trasie` (the state machine
--      allows w_trasie → anulowany, and the cancel keeps `actualDepartureAt`).
--      Only `markInTransit` writes `actualDepartureAt`, nothing clears it, the
--      rollback gotowy → zgloszony exists only before `w_trasie`, and
--      «Przywróć» revives only `auto_stale` rows (cancelled from `zgloszony`).
--      So the scope is exactly
--        status IN ('w_trasie', 'zjechal', 'anulowany')
--        AND "actualDepartureAt" IS NOT NULL.
--      A `w_trasie` / `zjechal` row WITHOUT `actualDepartureAt` (unreachable
--      through the api) has no known departure instant and stays NULL in both
--      columns — PF-SNAP.1 counts them (`departed_no_actual`). Soft-deleted
--      rows are included. `updatedAt` is not touched (it has no DB
--      default/trigger, so a raw UPDATE leaves it as is).
--
--      The departure instant t. `actualDepartureAt` is Warsaw wall-clock
--      LABELLED UTC (docs/19 #16: a typed 14:20 is stored `…14:20`, which is
--      13:20Z in CET / 12:20Z in CEST), while the attachment `createdAt` /
--      `reviewedAt` / `deletedAt` are real UTC (`timestamp without time
--      zone`). So
--        t   = ("actualDepartureAt" AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC'
--              — the wall-clock read as Warsaw time, turned back into a UTC
--              timestamp. Both steps name their zone, so the result does not
--              depend on the session TimeZone;
--        day = "actualDepartureAt"::date
--              — the raw date part IS the Warsaw calendar day (docs/19 #16,
--              shared `startOfWallClockDayUtc`). Compared with
--              `agreementSince`, which the api writes as the Warsaw business
--              date (`startOfBusinessTodayUtc`).
--      A wall-clock inside the autumn DST overlap (02:00–02:59 on the last
--      Sunday of October) is ambiguous; Postgres picks one reading — at most
--      one hour off.
--
--      A file COUNTS at t when
--        status = 'approved'
--        AND COALESCE("reviewedAt", "createdAt") <= t
--        AND ("deletedAt" IS NULL OR "deletedAt" > t).
--      `approved` is final (only the soft delete takes a file out of play).
--      A staff upload is approved on upload with `reviewedAt` NULL, so it
--      counts from `createdAt`; a carrier upload counts from its approval
--      (`reviewedAt`). `pending` / `rejected` never count. Expiry plays no
--      part (shared `effectiveDocument` ignores it in both predicates). Files
--      moved by 20261029120000_carrier_documents_rework kept their original
--      `createdAt`, so they count from their real upload.
--
--      a. agreementEffectiveAtDeparture := true when BOTH
--           - an `agreement` scan of the delegation's vehicle counts at t, and
--           - the vehicle's CURRENT flag `agreement` = true AND
--             "agreementSince" <= day.
--         The flag has no history. The api sets `agreementSince` to the day
--         the flag goes false/NULL → true and clears it when the flag goes
--         off, so "on now AND on since a day ≤ the departure day" means it
--         was on that day. Otherwise the column is left NULL (unknown) —
--         NEVER false from guesswork: a flag that is off now may have been on
--         then, and an `agreementSince` that is NULL or later than the day
--         says nothing about the day itself (e.g. the 20260707130000 rollout
--         stamped CURRENT_DATE on every vehicle already on porozumienie).
--      b. carrierDocsCompleteAtDeparture := true / false — the
--         `missingCarrierDocuments` rule over the files counted at t, judged
--         with the carrier's CURRENT `registryKind` / `cabotageDe` (no
--         history for them):
--           insurance counts
--           AND "registryKind" IS NOT NULL AND a file of that kind counts
--           AND (NOT "cabotageDe" OR a cabotage_de_insurance file counts).
--         Carrier = the delegation's own "carrierId" (= its vehicle's).
--         Known approximation: a carrier that switched CEIDG ↔ KRS after the
--         trip is judged by the new kind (the api soft-deletes the old-kind
--         files on the switch), so it may come out false although the old
--         file was there; one that turned `cabotageDe` on after the trip may
--         come out false as well. PF-SNAP.2 shows every row with the reason.
--
--      ONE statement for both columns. Idempotent: it fills only columns
--      that are still NULL (`COALESCE(existing, computed)`) and skips rows
--      where that would change nothing, so a value the api already wrote is
--      never overwritten and a re-run by hand is `UPDATE 0` (or fills only
--      new NULLs). ⇒ If this migration ships BEFORE the api that writes
--      the snapshots in `markInTransit`, trips departing in between are NULL;
--      re-running step 2 by hand once the api is out fills them the same way.
--      The whole script runs in Postgres' implicit transaction.
--
-- Rollback: the old api image does not know the columns (Prisma selects
-- named columns; inserts leave them NULL) — rolling the image back needs no
-- DB step. To remove the columns:
--   ALTER TABLE "delegations" DROP COLUMN "agreementEffectiveAtDeparture",
--                             DROP COLUMN "carrierDocsCompleteAtDeparture";
--   DELETE FROM "_prisma_migrations"
--    WHERE migration_name = '20261118120000_delegation_documents_at_departure';
--
-- ── Pre-flight / dry run on staging / prod — read-only, BEFORE the deploy ──
-- (via preprod-parity-agent, docs/27). The CTE `calc` is the SAME as in step
-- 2 below; the columns do not exist yet, so nothing references them. Save the
-- output — PD-SNAP.1 must match PF-SNAP.1.
--
-- PF-SNAP.1 — what the backfill will write (TRUE / FALSE / NULL per column):
--
--   WITH dep AS (
--     SELECT d.id, d."vehicleId", d."carrierId",
--            (d."actualDepartureAt" AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' AS t,
--            d."actualDepartureAt"::date AS day
--       FROM "delegations" AS d
--      WHERE d.status IN ('w_trasie', 'zjechal', 'anulowany')
--        AND d."actualDepartureAt" IS NOT NULL
--   ), calc AS (
--     SELECT dep.id, dep.t, dep.day, v."agreement", v."agreementSince",
--            COALESCE(vf.scan, false)      AS scan_at_t,
--            c."registryKind", c."cabotageDe",
--            COALESCE(cf.insurance, false) AS insurance_at_t,
--            COALESCE(cf.registry, false)  AS registry_at_t,
--            COALESCE(cf.cabotage, false)  AS cabotage_at_t,
--            CASE WHEN v."agreement" AND v."agreementSince" <= dep.day
--                      AND COALESCE(vf.scan, false)
--                 THEN true END            AS agreement_at_departure,
--            (COALESCE(cf.insurance, false)
--             AND c."registryKind" IS NOT NULL AND COALESCE(cf.registry, false)
--             AND (NOT c."cabotageDe" OR COALESCE(cf.cabotage, false)))
--                                          AS docs_at_departure
--       FROM dep
--       JOIN "vehicles" AS v ON v.id = dep."vehicleId"
--       JOIN "carriers" AS c ON c.id = dep."carrierId"
--       CROSS JOIN LATERAL (
--         SELECT bool_or(a.category = 'agreement') AS scan
--           FROM "vehicle_attachments" AS a
--          WHERE a."vehicleId" = dep."vehicleId"
--            AND a.status = 'approved'
--            AND COALESCE(a."reviewedAt", a."createdAt") <= dep.t
--            AND (a."deletedAt" IS NULL OR a."deletedAt" > dep.t)
--       ) AS vf
--       CROSS JOIN LATERAL (
--         SELECT bool_or(f.category = 'insurance')                     AS insurance,
--                bool_or(f.category::text = c."registryKind"::text)    AS registry,
--                bool_or(f.category = 'cabotage_de_insurance')         AS cabotage
--           FROM "carrier_attachments" AS f
--          WHERE f."carrierId" = dep."carrierId"
--            AND f.status = 'approved'
--            AND COALESCE(f."reviewedAt", f."createdAt") <= dep.t
--            AND (f."deletedAt" IS NULL OR f."deletedAt" > dep.t)
--       ) AS cf
--   )
--   SELECT count(*)                                                  AS departed,
--          count(*) FILTER (WHERE agreement_at_departure)            AS agreement_true,
--          count(*) FILTER (WHERE agreement_at_departure IS NULL)    AS agreement_null,
--          count(*) FILTER (WHERE docs_at_departure)                 AS docs_true,
--          count(*) FILTER (WHERE NOT docs_at_departure)             AS docs_false,
--          (SELECT count(*) FROM "delegations"
--            WHERE status IN ('w_trasie', 'zjechal')
--              AND "actualDepartureAt" IS NULL)                      AS departed_no_actual
--     FROM calc;
--
--   `agreement_false` is always 0 (never written by the backfill) and
--   `docs_null` is always 0 inside the scope; every row outside the scope
--   (zgloszony / gotowy / anulowany that never departed, plus
--   `departed_no_actual`) stays NULL in both columns.
--
-- PF-SNAP.2 — per row, why (same `WITH dep AS (…), calc AS (…)` as above,
-- only the final SELECT differs). A docs_at_departure = false row is a trip
-- whose wniosek / reklamacja the snapshot gate will judge as «documents
-- missing at departure»; check it before the deploy:
--
--   SELECT v."plateNumber", d.status, d."actualDepartureAt", calc.t AS departure_utc,
--          calc."agreement", calc."agreementSince", calc.scan_at_t,
--          calc."registryKind", calc."cabotageDe",
--          calc.insurance_at_t, calc.registry_at_t, calc.cabotage_at_t,
--          calc.agreement_at_departure, calc.docs_at_departure
--     FROM calc
--     JOIN "delegations" AS d ON d.id = calc.id
--     JOIN "vehicles" AS v ON v.id = d."vehicleId"
--    ORDER BY calc.docs_at_departure, calc.agreement_at_departure NULLS FIRST, 1, 3;
--
-- ── Post-deploy checks — right after the deploy ─────────────────────────────
--
-- PD-SNAP.1 — the written values; must equal PF-SNAP.1 (agreement_false = 0,
-- docs_null = 0 unless the scope grew between the two runs):
--
--   SELECT count(*)                                                                  AS departed,
--          count(*) FILTER (WHERE "agreementEffectiveAtDeparture")                   AS agreement_true,
--          count(*) FILTER (WHERE NOT "agreementEffectiveAtDeparture")               AS agreement_false,
--          count(*) FILTER (WHERE "agreementEffectiveAtDeparture" IS NULL)           AS agreement_null,
--          count(*) FILTER (WHERE "carrierDocsCompleteAtDeparture")                  AS docs_true,
--          count(*) FILTER (WHERE NOT "carrierDocsCompleteAtDeparture")              AS docs_false,
--          count(*) FILTER (WHERE "carrierDocsCompleteAtDeparture" IS NULL)          AS docs_null
--     FROM "delegations"
--    WHERE status IN ('w_trasie', 'zjechal', 'anulowany')
--      AND "actualDepartureAt" IS NOT NULL;
--
-- PD-SNAP.2 — no snapshot outside the scope — 0:
--
--   SELECT count(*) FROM "delegations"
--    WHERE NOT (status IN ('w_trasie', 'zjechal', 'anulowany')
--               AND "actualDepartureAt" IS NOT NULL)
--      AND ("agreementEffectiveAtDeparture" IS NOT NULL
--           OR "carrierDocsCompleteAtDeparture" IS NOT NULL);

-- ── 1. Columns ──────────────────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "delegations" ADD COLUMN     "agreementEffectiveAtDeparture" BOOLEAN,
ADD COLUMN     "carrierDocsCompleteAtDeparture" BOOLEAN;

-- ── 2. Backfill of the departed rows (attachment history at departure) ──────
WITH dep AS (
  SELECT d.id, d."vehicleId", d."carrierId",
         (d."actualDepartureAt" AT TIME ZONE 'Europe/Warsaw') AT TIME ZONE 'UTC' AS t,
         d."actualDepartureAt"::date AS day
    FROM "delegations" AS d
   WHERE d.status IN ('w_trasie', 'zjechal', 'anulowany')
     AND d."actualDepartureAt" IS NOT NULL
), calc AS (
  SELECT dep.id, dep.t, dep.day, v."agreement", v."agreementSince",
         COALESCE(vf.scan, false)      AS scan_at_t,
         c."registryKind", c."cabotageDe",
         COALESCE(cf.insurance, false) AS insurance_at_t,
         COALESCE(cf.registry, false)  AS registry_at_t,
         COALESCE(cf.cabotage, false)  AS cabotage_at_t,
         CASE WHEN v."agreement" AND v."agreementSince" <= dep.day
                   AND COALESCE(vf.scan, false)
              THEN true END            AS agreement_at_departure,
         (COALESCE(cf.insurance, false)
          AND c."registryKind" IS NOT NULL AND COALESCE(cf.registry, false)
          AND (NOT c."cabotageDe" OR COALESCE(cf.cabotage, false)))
                                       AS docs_at_departure
    FROM dep
    JOIN "vehicles" AS v ON v.id = dep."vehicleId"
    JOIN "carriers" AS c ON c.id = dep."carrierId"
    CROSS JOIN LATERAL (
      SELECT bool_or(a.category = 'agreement') AS scan
        FROM "vehicle_attachments" AS a
       WHERE a."vehicleId" = dep."vehicleId"
         AND a.status = 'approved'
         AND COALESCE(a."reviewedAt", a."createdAt") <= dep.t
         AND (a."deletedAt" IS NULL OR a."deletedAt" > dep.t)
    ) AS vf
    CROSS JOIN LATERAL (
      SELECT bool_or(f.category = 'insurance')                     AS insurance,
             bool_or(f.category::text = c."registryKind"::text)    AS registry,
             bool_or(f.category = 'cabotage_de_insurance')         AS cabotage
        FROM "carrier_attachments" AS f
       WHERE f."carrierId" = dep."carrierId"
         AND f.status = 'approved'
         AND COALESCE(f."reviewedAt", f."createdAt") <= dep.t
         AND (f."deletedAt" IS NULL OR f."deletedAt" > dep.t)
    ) AS cf
)
UPDATE "delegations" AS d
   SET "agreementEffectiveAtDeparture"  = COALESCE(d."agreementEffectiveAtDeparture", calc.agreement_at_departure),
       "carrierDocsCompleteAtDeparture" = COALESCE(d."carrierDocsCompleteAtDeparture", calc.docs_at_departure)
  FROM calc
 WHERE calc.id = d.id
   AND ((d."agreementEffectiveAtDeparture" IS NULL AND calc.agreement_at_departure IS NOT NULL)
        OR (d."carrierDocsCompleteAtDeparture" IS NULL AND calc.docs_at_departure IS NOT NULL));
