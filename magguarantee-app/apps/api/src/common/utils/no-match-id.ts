/**
 * An id that matches no row — the "0 rows, never all" filter for an empty
 * scope: a dyspozytor with no team, an opiekun supervising no carrier.
 *
 * It must be a VALID uuid. Every id / FK column is Postgres `uuid`
 * (`@db.Uuid`), and Prisma rejects a non-uuid string before the query runs
 * (P2023 «Inconsistent column data: Error creating UUID» → HTTP 500). The old
 * `'__no_dispatch_team__'`-style sentinels did exactly that in prod
 * (2026-11-06, `GET /delegations` for a dyspozytor without a team).
 *
 * The nil UUID never collides with a real row: ids are `gen_random_uuid()`
 * (v4), which never yields it.
 */
export const NO_MATCH_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Prisma filter "the uuid column is one of `ids`" that matches NOTHING for an
 * empty list — Postgres rejects `IN ()`, and an absent filter would mean
 * "all". Used for the dyspozytor's team scope (`dispatchTeamId IN teamIds`,
 * T3 2026-11-13).
 */
export function idInOrNoMatch(ids: readonly string[]): string | { in: string[] } {
  return ids.length === 0 ? NO_MATCH_ID : { in: [...ids] };
}
