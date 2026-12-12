// «Wymaga uwagi» of the carrier «Start» (docs/14 §27.5.1, docs/42 stage 5):
// which items the carrier sees, in which order, with which action. The web
// decides nothing about the guarantee — every item reads a ready-made fact of
// a query the portal already makes:
//
//   1. companyPending — own `pendingFields` (`GET /carriers/me`,
//      `isCarrierBlocked`); «Zobacz» → «Moja firma» only once that page exists
//      (`companyReady`, docs/42 stage 7), until then text without a button;
//   2. violated       — watchdog `violated` (`GET /guarantee-compliance/me`);
//   3. returnOverdue  — a `w_trasie` trip with `returnOverdue` (api, P5a);
//   4. dueSoon        — watchdog `dueSoon` (`daysLeft ≤ 3`);
//   5. claimable      — `GET /delegations?claimable=true` with no
//      `claimIneligibleReason` and no `claimId`; hidden while the carrier is
//      blocked (a claim cannot be filed — §6.5.13 «remove, don't disable»);
//   6. fleetPending   — `pendingFleet` (one row, the first «Flota» tab with marks);
//   7. docsExpired / docsExpiring — only with the «Dokumenty» right; the
//      threshold of the tab's chip (`countAlertingDocuments`), split in two
//      rows because «wygasa wkrótce» is wrong for an already expired file.
//
// Items 2 and 4 take the action of the Porozumienie row (`guaranteeRowCta`,
// shared — not a copy): «Zgłoś wyjazd» → the form with the tractor; any other
// outcome (an earlier report, «czeka na przypisanie», «czeka na uzupełnienie»)
// and any blocked carrier → «Zobacz» → the Porozumienie tab.
//
// At most 3 rows of one kind, then a «+ {count} więcej» row to the full list.
// The header badge counts every item (before the caps), `danger` with any
// violated tractor.
//
// Pure, framework-free, unit-tested (`startAttention.test.ts`).

import {
  formatVehicleLabel,
  type CarrierPendingFleet,
  type DelegationClaimIneligibleReason,
  type GuaranteeComplianceItem,
} from '@magguarantee/shared';

import { isCarrierBlocked, newClaimForDelegationHref } from '@/lib/carrier/delegationClaimCell';
import { FLEET_TAB_PARAM, FLEET_TABS, fleetTabParam, type FleetTab } from '@/lib/carrier/fleetUrl';
import { delegationOpenHref } from '@/lib/delegations/openParam';
import { compareByUrgency, guaranteeCardGroup, guaranteeRowCta } from '@/lib/guarantee';

import { dayMonthOfDate, dayMonthOfInstant } from './startDates';

// ─── Kinds, order, caps ──────────────────────────────────────────────────

export type StartAttentionKind =
  | 'companyPending'
  | 'violated'
  | 'returnOverdue'
  | 'dueSoon'
  | 'claimable'
  | 'fleetPending'
  | 'docsExpired'
  | 'docsExpiring';

/** The §27.5.1 order — the order of importance. */
export const START_ATTENTION_ORDER: readonly StartAttentionKind[] = [
  'companyPending',
  'violated',
  'returnOverdue',
  'dueSoon',
  'claimable',
  'fleetPending',
  'docsExpired',
  'docsExpiring',
];

/** Rows of one kind before «+ {count} więcej». */
export const START_ATTENTION_CAP = 3;

export const CARRIER_POROZUMIENIE_PATH = '/carrier/porozumienie';
export const CARRIER_COMPANY_PATH = '/carrier/company';
export const CARRIER_DOCUMENTS_PATH = '/carrier/dokumenty';
export const CARRIER_FLEET_PATH = '/carrier/fleet';
export const CARRIER_IN_TRANSIT_LIST_HREF = '/carrier/delegations?status=w_trasie';
export const CARRIER_RETURNED_LIST_HREF = '/carrier/delegations?status=zjechal';

/** Where «+ {count} więcej» of a kind leads (§27.5.1); single-row kinds have none. */
const MORE_HREF: Partial<Record<StartAttentionKind, string>> = {
  violated: CARRIER_POROZUMIENIE_PATH,
  dueSoon: CARRIER_POROZUMIENIE_PATH,
  returnOverdue: CARRIER_IN_TRANSIT_LIST_HREF,
  claimable: CARRIER_RETURNED_LIST_HREF,
};

/** The tone of a kind — shown by the icon only (§27.5.1). */
export type StartAttentionTone = 'danger' | 'warning' | 'muted';

const TONE: Record<StartAttentionKind, StartAttentionTone> = {
  companyPending: 'warning',
  violated: 'danger',
  returnOverdue: 'warning',
  dueSoon: 'warning',
  claimable: 'muted',
  fleetPending: 'warning',
  docsExpired: 'warning',
  docsExpiring: 'warning',
};

// ─── Items ───────────────────────────────────────────────────────────────

export type StartAttentionAction =
  /** «Zgłoś wyjazd». */
  | { kind: 'reportTrip'; href: string }
  /** «Złóż wniosek». */
  | { kind: 'fileClaim'; href: string }
  /** «Zobacz». */
  | { kind: 'view'; href: string };

interface ItemBase {
  /** Stable, unique across the list (`<kind>:<id>`). */
  id: string;
  tone: StartAttentionTone;
  /** `null` — the row is text only (item 1 until «Moja firma» exists). */
  action: StartAttentionAction | null;
}

/** One row; `vehicle` is the plain «WGM1234 · 117» label, dates are «DD.MM». */
export type StartAttentionItem =
  | (ItemBase & { kind: 'companyPending' })
  | (ItemBase & { kind: 'violated' | 'dueSoon' | 'returnOverdue'; vehicle: string; date: string })
  | (ItemBase & { kind: 'claimable'; vehicle: string; from: string; to: string })
  | (ItemBase & { kind: 'fleetPending' | 'docsExpired' | 'docsExpiring'; count: number });

export type StartAttentionRow =
  | { type: 'item'; item: StartAttentionItem }
  /** «+ {count} więcej» — `count` = the rows of `kind` past the cap. */
  | { type: 'more'; kind: StartAttentionKind; count: number; href: string };

export interface StartAttention {
  rows: StartAttentionRow[];
  /** Every item, before the caps — the header badge. */
  total: number;
  /** `danger` with any violated tractor, else `warning`; `null` with no item. */
  badgeTone: 'danger' | 'warning' | null;
}

// ─── Sources ─────────────────────────────────────────────────────────────

/** The tractor part of a trip — `DelegationDto.vehicle`. */
export interface StartVehicleFacts {
  plateNumber: string;
  sideNumber: string | null;
}

/** A `w_trasie` trip (`DelegationDto`). */
export interface StartInTransitFacts {
  id: string;
  vehicle: StartVehicleFacts | null;
  plannedReturnAt: string;
  returnOverdue?: boolean;
}

/** A trip of `GET /delegations?claimable=true` (`DelegationDto`). */
export interface StartClaimableFacts {
  id: string;
  vehicle: StartVehicleFacts | null;
  claimId: string | null;
  claimIneligibleReason?: DelegationClaimIneligibleReason | null;
  departureAt: string;
  actualDepartureAt: string | null;
  actualReturnAt: string | null;
  plannedReturnAt: string;
}

/** A tractor of `GET /fleet/my` — the two flags `guaranteeRowCta` reads. */
export interface StartFleetVehicleFacts {
  id: string;
  awaitingAssignment: boolean;
  departureBlocked: boolean;
}

export interface StartAttentionSources {
  /** `GET /carriers/me`. */
  carrier: { pendingFields: readonly string[]; pendingFleet: CarrierPendingFleet };
  /** `GET /guarantee-compliance/me` items. */
  compliance: readonly GuaranteeComplianceItem[];
  /** `GET /fleet/my` tractors; `undefined` while unknown (failed) — rows keep «Zgłoś wyjazd». */
  fleetVehicles?: readonly StartFleetVehicleFacts[];
  /** `GET /delegations?status=w_trasie` items. */
  inTransit: readonly StartInTransitFacts[];
  /** `GET /delegations?claimable=true` items. */
  claimable: readonly StartClaimableFacts[];
  /** Item 7 — `null` without the «Dokumenty» right or while unknown. */
  documents: { expired: number; expiring: number } | null;
}

export interface StartAttentionOptions {
  /** The «Moja firma» page exists (`CARRIER_COMPANY_READY`) — item 1 gets «Zobacz». */
  companyReady: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────

const view = (href: string): StartAttentionAction => ({ kind: 'view', href });

function vehicleText(vehicle: StartVehicleFacts | null): string {
  return vehicle ? formatVehicleLabel(vehicle) : '—';
}

/** The pending-fleet count behind a «Flota» tab. */
const PENDING_OF_TAB: Record<FleetTab, keyof CarrierPendingFleet> = {
  vehicles: 'vehicles',
  drivers: 'drivers',
  trailers: 'trailers',
};

/** «Flota» on a given tab (`?tab=`; «Ciągniki» is the bare path). */
export function fleetTabHref(tab: FleetTab): string {
  const param = fleetTabParam(tab);
  return param ? `${CARRIER_FLEET_PATH}?${FLEET_TAB_PARAM}=${param}` : CARRIER_FLEET_PATH;
}

/** Item 6's target — the first tab (in the «Flota» order) that holds a marked record. */
export function fleetPendingHref(pending: CarrierPendingFleet): string {
  const tab = FLEET_TABS.find((t) => pending[PENDING_OF_TAB[t]] > 0) ?? 'vehicles';
  return fleetTabHref(tab);
}

/** «{from} – {to}» of a returned trip: the actual days, the plan as a fallback. */
export function claimableTripSpan(d: StartClaimableFacts): { from: string; to: string } {
  return {
    from: d.actualDepartureAt ? dayMonthOfDate(d.actualDepartureAt) : dayMonthOfInstant(d.departureAt),
    to: d.actualReturnAt ? dayMonthOfDate(d.actualReturnAt) : dayMonthOfDate(d.plannedReturnAt),
  };
}

// ─── The model ───────────────────────────────────────────────────────────

export function buildStartAttention(
  sources: StartAttentionSources,
  options: StartAttentionOptions,
): StartAttention {
  const blocked = isCarrierBlocked(sources.carrier);
  const byKind: Record<StartAttentionKind, StartAttentionItem[]> = {
    companyPending: [],
    violated: [],
    returnOverdue: [],
    dueSoon: [],
    claimable: [],
    fleetPending: [],
    docsExpired: [],
    docsExpiring: [],
  };

  // 1 — the company's own data waits for myfloat.
  if (blocked) {
    byKind.companyPending.push({
      kind: 'companyPending',
      id: 'companyPending',
      tone: TONE.companyPending,
      action: options.companyReady ? view(CARRIER_COMPANY_PATH) : null,
    });
  }

  // 2, 4 — the watchdog, worst first; the action of the Porozumienie row.
  const vehicles = sources.fleetVehicles ?? [];
  const awaiting = new Set(vehicles.filter((v) => v.awaitingAssignment).map((v) => v.id));
  const departureBlocked = new Set(vehicles.filter((v) => v.departureBlocked).map((v) => v.id));
  const watchdogAction = (item: GuaranteeComplianceItem): StartAttentionAction => {
    if (blocked) return view(CARRIER_POROZUMIENIE_PATH);
    const cta = guaranteeRowCta(item, {
      awaitingAssignment: awaiting.has(item.vehicleId),
      departureBlocked: departureBlocked.has(item.vehicleId),
    });
    return cta.kind === 'report'
      ? { kind: 'reportTrip', href: cta.href }
      : view(CARRIER_POROZUMIENIE_PATH);
  };
  for (const item of [...sources.compliance].sort(compareByUrgency)) {
    const group = guaranteeCardGroup(item);
    if (group !== 'violated' && group !== 'dueSoon') continue;
    byKind[group].push({
      kind: group,
      id: `${group}:${item.vehicleId}`,
      tone: TONE[group],
      vehicle: vehicleText(item),
      date: item.deadlineAt ? dayMonthOfDate(item.deadlineAt) : '—',
      action: watchdogAction(item),
    });
  }

  // 3 — late returns, the longest overdue first.
  const overdue = sources.inTransit
    .filter((d) => d.returnOverdue === true)
    .sort((a, b) => a.plannedReturnAt.localeCompare(b.plannedReturnAt));
  for (const d of overdue) {
    byKind.returnOverdue.push({
      kind: 'returnOverdue',
      id: `returnOverdue:${d.id}`,
      tone: TONE.returnOverdue,
      vehicle: vehicleText(d.vehicle),
      date: dayMonthOfDate(d.plannedReturnAt),
      action: view(delegationOpenHref(d.id)),
    });
  }

  // 5 — returned trips a claim can be filed for (api order: newest first).
  if (!blocked) {
    for (const d of sources.claimable) {
      if (d.claimIneligibleReason != null || d.claimId != null) continue;
      byKind.claimable.push({
        kind: 'claimable',
        id: `claimable:${d.id}`,
        tone: TONE.claimable,
        vehicle: vehicleText(d.vehicle),
        ...claimableTripSpan(d),
        action: { kind: 'fileClaim', href: newClaimForDelegationHref(d.id) },
      });
    }
  }

  // 6 — fleet records waiting for myfloat (one row).
  const pending = sources.carrier.pendingFleet;
  const fleetCount = pending.vehicles + pending.trailers + pending.drivers;
  if (fleetCount > 0) {
    byKind.fleetPending.push({
      kind: 'fleetPending',
      id: 'fleetPending',
      tone: TONE.fleetPending,
      count: fleetCount,
      action: view(fleetPendingHref(pending)),
    });
  }

  // 7 — documents (only with the right): expired first, then expiring.
  const docs = sources.documents;
  if (docs && docs.expired > 0) {
    byKind.docsExpired.push({
      kind: 'docsExpired',
      id: 'docsExpired',
      tone: TONE.docsExpired,
      count: docs.expired,
      action: view(CARRIER_DOCUMENTS_PATH),
    });
  }
  if (docs && docs.expiring > 0) {
    byKind.docsExpiring.push({
      kind: 'docsExpiring',
      id: 'docsExpiring',
      tone: TONE.docsExpiring,
      count: docs.expiring,
      action: view(CARRIER_DOCUMENTS_PATH),
    });
  }

  const rows: StartAttentionRow[] = [];
  let total = 0;
  for (const kind of START_ATTENTION_ORDER) {
    const items = byKind[kind];
    total += items.length;
    for (const item of items.slice(0, START_ATTENTION_CAP)) rows.push({ type: 'item', item });
    const more = MORE_HREF[kind];
    if (items.length > START_ATTENTION_CAP && more) {
      rows.push({ type: 'more', kind, count: items.length - START_ATTENTION_CAP, href: more });
    }
  }

  return {
    rows,
    total,
    badgeTone: total === 0 ? null : byKind.violated.length > 0 ? 'danger' : 'warning',
  };
}
