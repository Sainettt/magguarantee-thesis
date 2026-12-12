// Typed API wrappers for the Phase 5 opiekun-scoped surface.
//
// Three endpoints back the opieka panel:
//   * `GET /fleet/opiekun`     — per-carrier fleet aggregates (4-bucket
//     vehicle classification + totals strip). Backs the main `/employee/opieka`
//     dashboard table.
//   * `GET /opiekun/carriers`  — lighter identity + active-child counts only.
//     Kept for nav / sidebar use-cases where the heavier classification isn't
//     needed.
//   * `GET /opiekun/kontrola`  — docs/31 §4 (2026-11-04): the «Kontrola» read
//     model (thresholds, A1–A6 totals, per-carrier comparison, the A4–A6
//     lists, the planista rating, filter options). Backs the «Kontrola» strip
//     on the landing, the alarm dot of its tab and `/employee/opieka/kontrola`.
//     STRICT query (`KontrolaQuerySchema`): only `carrier`, `planista`,
//     `opiekun` (admin only — 403 otherwise) and `week`; the search box and
//     the comparison sort are web-local and must never be sent (400).
//
// All three are role-gated server-side to `admin` (sees every carrier) and
// `opiekun` (sees only carriers where `Carrier.opiekunId === user.sub`). The
// client does not re-enforce ownership — the route-group layout already
// gates by role and the API filters by ownership.

import type {
  KontrolaQuery,
  KontrolaResponse,
  OpiekunCarriersResponse,
  OpiekunFleetResponse,
} from '@magguarantee/shared';

import { apiJson } from './client';
import { toQuery } from './query';

export function getOpiekunFleet(): Promise<OpiekunFleetResponse> {
  return apiJson<OpiekunFleetResponse>('/fleet/opiekun', { method: 'GET' });
}

export function getOpiekunCarriers(): Promise<OpiekunCarriersResponse> {
  return apiJson<OpiekunCarriersResponse>('/opiekun/carriers', {
    method: 'GET',
  });
}

/**
 * `GET /opiekun/kontrola` — the Kontrola read model of the caller's scope
 * (opiekun → his carriers, admin → all). Only the four `KontrolaQuery` keys
 * are serialised; an empty query = the whole scope, the current ISO week.
 */
export function getOpiekunKontrola(
  query: KontrolaQuery = {},
): Promise<KontrolaResponse> {
  return apiJson<KontrolaResponse>(
    `/opiekun/kontrola${toQuery({
      carrier: query.carrier,
      planista: query.planista,
      opiekun: query.opiekun,
      week: query.week,
    })}`,
    { method: 'GET' },
  );
}
