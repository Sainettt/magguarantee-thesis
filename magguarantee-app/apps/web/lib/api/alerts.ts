// Typed API wrapper for the Phase 5.2 document-expiry alerts surface.
//
// One endpoint backs the whole «Alerty» page:
//   * `GET /alerts` — every expiring/expired document the caller may see:
//     the effective approved file of every dated category of the carrier /
//     vehicle / trailer / driver attachments (docs/30 §3 rows 1, 4) plus the
//     vehicle fuel card and the driver licence fields — pre-grouped by
//     category and pre-classified into severity buckets.
//
// Role-gated server-side to admin (all) + opiekun (their carriers). The e-mail
// side is the separate daily `document-expiry-alert` digest cron (docs/16).
// The client does not re-enforce ownership; the route-group layout gates by
// role and the API scopes by `Carrier.opiekunId`.

import type { AlertsResponse } from '@magguarantee/shared';

import { apiJson } from './client';

export function getAlerts(): Promise<AlertsResponse> {
  return apiJson<AlertsResponse>('/alerts', { method: 'GET' });
}
