// Live topic → the query keys a staff screen re-reads (docs/35 §4.3, the
// «что перечитывает клиент» column; this file is the final word on it).
//
// Invalidation matches by PREFIX, so a key here covers every query under it:
//   * `VEHICLES_KEY` (['vehicles']) covers `VEHICLE_KM_KEY`
//     (['vehicles','daily-km'] — km board, report, history), vehicle detail /
//     attachments and `plannerHistoryKey` (['vehicles','planner-history',…]);
//   * `OPIEKUN_KEY` (['opiekun']) covers the opiekun fleet (inline
//     ['opiekun','fleet']), `/opiekun/carriers` and `KONTROLA_KEY`;
//   * `CLAIMS_KEY` (['claims']) covers `CLAIMS_PREVIEW_KEY` — POST previews with
//     a 30/min/user throttle; the client's 500 ms window bounds their refetch;
//   * `LOOKUPS_KEY` (['lookups']) covers every people / team picker:
//     `LOOKUP_USERS_KEY`, `TEAM_LOOKUPS_KEY`, `PLANISCI_LOOKUP_KEY` and the
//     inline dyspozytor / opiekuni / teams lookups — and the carriers picker
//     `CARRIERS_LOOKUP_KEY` (docs/41), which `carrier` / `vehicle` name alone;
//   * `SETTINGS_KEY` holds `KONTROLA_SETTINGS_KEY` and (docs/37)
//     `DATA_FILL_MODE_SETTINGS_KEY` — the admin's sections; the mode every
//     creator acts on is its own key `DATA_FILL_MODE_KEY` (the banner and the
//     four create forms, docs/14 §19.12.1), outside `SETTINGS_KEY`;
//   * `DOCUMENT_VERIFICATION_KEY` covers the queue and the nav pill
//     (`DOCUMENT_VERIFICATION_DECIDE_KEY` is a mutation key, nothing to read).
// Rows still name the covered keys the plan lists, so a key that later moves
// out from under its prefix keeps working; `keysForTopics` drops the overlap.
// `topics.test.ts` pins every prefix relation this comment relies on.
//
// Not mapped on purpose: `AUDIT_KEY`, `DIAGNOSTICS_KEY` — the invalidate-all
// after every reconnect re-reads them at least once per access token lifetime
// (≤ 15 min). `MY_FLEET_KEY` / `MY_CARRIER_ID_KEY` belong to the carrier, who
// has no stream (docs/35 п. 2).
//
// `ME_QUERY_KEY` is mapped to `user` ONLY (Teams T3, 2026-11-13): `/auth/me`
// carries the dyspozytor's own teams (`teams` — the km-board subtitle and the
// «Zespół» column follow their count), and a team save publishes `user`. Before
// T3 the session was re-read only on reconnect; an admin's roster change would
// have left the dispatcher's screens on the old team count for up to 15 min.
// The same re-read also brings a changed permission set (`user` covers grants)
// on screen at once. One small GET per staff tab per `user` burst.

import type { QueryKey } from '@tanstack/react-query';
import type { LiveTopic } from '@magguarantee/shared';

import { DOCUMENT_VERIFICATION_KEY } from '@/lib/hooks/documentVerificationKeys';
import { GPS_DEVICES_KEY } from '@/lib/hooks/gpsDeviceKeys';
import { PLANNER_TRANSFERS_KEY } from '@/lib/hooks/plannerTransferKeys';
import { ALERTS_KEY } from '@/lib/hooks/useAlerts';
import { ME_QUERY_KEY } from '@/lib/hooks/useAuth';
import {
  CARRIERS_KEY,
  CARRIER_ATTACHMENTS_KEY,
  CARRIER_DOCUMENTS_OVERVIEW_KEY,
} from '@/lib/hooks/useCarriers';
import { CLAIMS_KEY } from '@/lib/hooks/useClaims';
import { DASHBOARD_KEY } from '@/lib/hooks/useDashboard';
import { DATA_FILL_MODE_KEY } from '@/lib/hooks/useDataFillMode';
import { DELEGATIONS_KEY } from '@/lib/hooks/useDelegations';
import { DRIVERS_KEY } from '@/lib/hooks/useDrivers';
import { DYSPOZYTOR_FLEET_KEY } from '@/lib/hooks/useDyspozytorFleet';
import { GUARANTEE_KEY } from '@/lib/hooks/useGuarantee';
import { KONTROLA_KEY } from '@/lib/hooks/useKontrola';
import { LIMITS_KEY } from '@/lib/hooks/useLimits';
import { CARRIERS_LOOKUP_KEY, LOOKUPS_KEY, PLANISCI_LOOKUP_KEY } from '@/lib/hooks/useLookups';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';
import { PLANISTA_FLEET_KEY } from '@/lib/hooks/usePlanistaFleet';
import { DATA_FILL_MODE_SETTINGS_KEY, KONTROLA_SETTINGS_KEY } from '@/lib/hooks/useSettings';
import { SSO_KEY } from '@/lib/hooks/useSso';
import { TEAMS_KEY } from '@/lib/hooks/useTeams';
import { TRAILER_TYPES_KEY } from '@/lib/hooks/useTrailerTypes';
import { TRAILERS_KEY } from '@/lib/hooks/useTrailers';
import { USERS_KEY } from '@/lib/hooks/useUsers';
import { CLAIMS_PREVIEW_KEY, VEHICLE_KM_KEY } from '@/lib/hooks/useVehicleKm';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';

/** The staff fleet boards (the opiekun's sits under `OPIEKUN_KEY`). */
const STAFF_FLEETS: readonly QueryKey[] = [
  PLANISTA_FLEET_KEY,
  DYSPOZYTOR_FLEET_KEY,
  OPIEKUN_KEY,
];

/**
 * Every topic must be present (the mapped type fails the build otherwise) and
 * map to at least one key (`topics.test.ts`).
 */
export const LIVE_TOPIC_KEYS: { readonly [T in LiveTopic]: readonly QueryKey[] } = {
  // Wyjazdy and everything derived from them. `CLAIMS_KEY`: «W trasie» /
  // «Zjechał» auto-recalc the linked wniosek server-side, and the route
  // publishes only `delegation` (the own mutations drop ['claims'] too).
  delegation: [
    DELEGATIONS_KEY,
    ...STAFF_FLEETS,
    VEHICLES_KEY, // «W trasie» and the vehicle lifecycle are derived from outings
    VEHICLE_KM_KEY,
    GUARANTEE_KEY,
    DASHBOARD_KEY,
    CLAIMS_KEY,
  ],
  claim: [CLAIMS_KEY, CLAIMS_PREVIEW_KEY, DASHBOARD_KEY, OPIEKUN_KEY],
  // Every view fed by daily km or `Vehicle.lastDroveAt` — the same families
  // as `FRAME_IMPORT_INVALIDATE_KEYS` (useFrameImport) minus the carrier's
  // `MY_FLEET_KEY`, plus the opiekun board.
  vehicle_km: [
    VEHICLE_KM_KEY,
    VEHICLES_KEY,
    CLAIMS_PREVIEW_KEY,
    KONTROLA_KEY,
    PLANISTA_FLEET_KEY,
    DYSPOZYTOR_FLEET_KEY,
    OPIEKUN_KEY,
  ],
  vehicle: [
    VEHICLES_KEY,
    TRAILERS_KEY,
    GPS_DEVICES_KEY,
    ...STAFF_FLEETS,
    GUARANTEE_KEY, // the porozumienie flag and activity set the watchdog's scope
    KONTROLA_KEY,
    // A GPS mount / unmount publishes `vehicle` alone and adds / drops the
    // vehicle's umowa GPS mark — the carrier's «Do uzupełnienia» in the picker.
    CARRIERS_LOOKUP_KEY,
  ],
  // The same fan-out as `invalidateAfterApproval` (usePlannerTransfers).
  planner_transfer: [
    PLANNER_TRANSFERS_KEY,
    VEHICLES_KEY,
    PLANISTA_FLEET_KEY,
    DELEGATIONS_KEY,
    OPIEKUN_KEY,
    PLANISCI_LOOKUP_KEY,
  ],
  carrier: [
    CARRIERS_KEY,
    DRIVERS_KEY,
    CARRIER_ATTACHMENTS_KEY,
    CARRIER_DOCUMENTS_OVERVIEW_KEY,
    ALERTS_KEY,
    OPIEKUN_KEY, // `/opiekun/carriers`
    // The «Przewoźnik» picker (docs/41): a carrier created / edited /
    // archived, and its «Do uzupełnienia» — own marks or the fleet's (every
    // vehicle / trailer / driver save publishes `carrier` too).
    CARRIERS_LOOKUP_KEY,
  ],
  document_verification: [DOCUMENT_VERIFICATION_KEY],
  guarantee: [GUARANTEE_KEY, OPIEKUN_KEY],
  // `ME_QUERY_KEY`: the dyspozytor's own `teams` (T3) — see the header.
  // `DELEGATIONS_KEY`: a team save changes which outings a dyspozytor sees —
  // his roster (T3) or the team of a planista's vehicles (T2) — and it
  // publishes `user` (+ `vehicle`, which does not cover the outings lists).
  user: [USERS_KEY, TEAMS_KEY, SSO_KEY, LOOKUPS_KEY, ME_QUERY_KEY, DELEGATIONS_KEY],
  // docs/37 — `PUT /settings/data-fill-mode` publishes `settings`: every open
  // tab re-reads the mode (banner, create forms) and the admin's section.
  settings: [
    LIMITS_KEY,
    KONTROLA_SETTINGS_KEY,
    TRAILER_TYPES_KEY,
    DATA_FILL_MODE_SETTINGS_KEY,
    DATA_FILL_MODE_KEY,
  ],
};

/** True when `prefix` is a (non-strict) prefix of `key` — TanStack's match for string keys. */
export function isKeyPrefix(prefix: QueryKey, key: QueryKey): boolean {
  return prefix.length <= key.length && prefix.every((part, i) => part === key[i]);
}

/**
 * The union of the keys of `topics`, minus every key another one already
 * covers by prefix (and minus duplicates). Invalidating overlapping keys is
 * not free: each `invalidateQueries` cancels and restarts the active fetch of
 * the same query.
 */
export function keysForTopics(topics: Iterable<LiveTopic>): QueryKey[] {
  const all: QueryKey[] = [];
  for (const topic of topics) all.push(...LIVE_TOPIC_KEYS[topic]);
  all.sort((a, b) => a.length - b.length);
  const kept: QueryKey[] = [];
  for (const key of all) {
    if (!kept.some((k) => isKeyPrefix(k, key))) kept.push(key);
  }
  return kept;
}
