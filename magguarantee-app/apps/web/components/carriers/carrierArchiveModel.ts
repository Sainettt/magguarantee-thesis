// The carrier archive (docs/39, docs/14 §19.17) — the framework-free decisions
// behind <CarrierArchiveDialogs>, the «Robocze / Archiwum» switch of
// `/employee/carriers` and the archived carrier card. Pinned by
// `carrierArchiveModel.test.ts`.
//
// <CarrierArchiveDialogs> is ONE flow, one dialog open at a time:
//   archive   — «Zarchiwizować przewoźnika?» (optional reason ≤ 500)
//     └─ 409 CARRIER_HAS_OPEN_WORK → openWork (the same <Dialog>, the lists)
//   restore   — «Przywrócić przewoźnika?»
//   hardDelete — <ConfirmDeleteWithReasonDialog> (reason required)
//     └─ 409 CARRIER_HAS_REFERENCES → history (the counts)
//          └─ a working carrier: «Archiwizuj» → archive, the reason carried over (D8)

import type {
  CarrierDto,
  CarrierHistory,
  CarrierOpenClaim,
  CarrierOpenDelegation,
  CarrierOpenWork,
} from '@magguarantee/shared';

// ─── The flow ────────────────────────────────────────────────────────────────

/** The carrier a flow acts on — a list row or the card. */
export interface CarrierArchiveTarget {
  id: string;
  login: string;
  name: string | null;
  /** In the archive (`archivedAt` set) — decides the «historia» footer (§19.17.3). */
  archived: boolean;
}

/** What a host asks for (a row menu, a card button). */
export type CarrierLifecycleAction = 'archive' | 'restore' | 'hardDelete';

export interface CarrierArchiveRequest {
  action: CarrierLifecycleAction;
  carrier: CarrierArchiveTarget;
}

/** The 409 «niezakończone sprawy» body: the lists, or the api's message when they cannot be read. */
export type CarrierOpenWorkView =
  | { kind: 'lists'; delegations: CarrierOpenDelegation[]; claims: CarrierOpenClaim[] }
  | { kind: 'message'; message: string };

export type CarrierHistoryCountKey = 'delegations' | 'claims' | 'episodes';

/** The 409 «historia» body: the non-zero counts, or the api's message. */
export type CarrierHistoryView =
  | { kind: 'counts'; lines: { key: CarrierHistoryCountKey; count: number }[] }
  | { kind: 'message'; message: string };

export type CarrierArchiveFlow =
  | { step: 'closed' }
  | { step: 'archive'; carrier: CarrierArchiveTarget; reason: string }
  | { step: 'openWork'; carrier: CarrierArchiveTarget; openWork: CarrierOpenWorkView }
  | { step: 'restore'; carrier: CarrierArchiveTarget }
  | { step: 'hardDelete'; carrier: CarrierArchiveTarget }
  | {
      step: 'history';
      carrier: CarrierArchiveTarget;
      history: CarrierHistoryView;
      /** The reason typed for the delete — the archive's «Powód» if it follows (D8). */
      reason: string;
    };

export type CarrierArchiveFlowEvent =
  | { type: 'start'; request: CarrierArchiveRequest | null }
  | { type: 'openWork'; openWork: CarrierOpenWorkView }
  | { type: 'history'; history: CarrierHistoryView; reason: string }
  | { type: 'archiveFromHistory' }
  | { type: 'close' };

export const CARRIER_ARCHIVE_FLOW_CLOSED: CarrierArchiveFlow = { step: 'closed' };

/** The first step of a request; `null` — closed. */
export function carrierArchiveFlowStart(
  request: CarrierArchiveRequest | null,
): CarrierArchiveFlow {
  if (request === null) return CARRIER_ARCHIVE_FLOW_CLOSED;
  const { action, carrier } = request;
  switch (action) {
    case 'archive':
      return { step: 'archive', carrier, reason: '' };
    case 'restore':
      return { step: 'restore', carrier };
    case 'hardDelete':
      return { step: 'hardDelete', carrier };
  }
}

/** One step of the flow. An event that does not fit the current step leaves it unchanged. */
export function carrierArchiveFlowReducer(
  state: CarrierArchiveFlow,
  event: CarrierArchiveFlowEvent,
): CarrierArchiveFlow {
  switch (event.type) {
    case 'start':
      return carrierArchiveFlowStart(event.request);
    case 'close':
      return CARRIER_ARCHIVE_FLOW_CLOSED;
    case 'openWork':
      return state.step === 'archive'
        ? { step: 'openWork', carrier: state.carrier, openWork: event.openWork }
        : state;
    case 'history':
      return state.step === 'hardDelete'
        ? { step: 'history', carrier: state.carrier, history: event.history, reason: event.reason }
        : state;
    case 'archiveFromHistory':
      // D8 — only a WORKING carrier can still be archived; the delete's reason
      // becomes the archive's (editable) «Powód».
      return state.step === 'history' && !state.carrier.archived
        ? { step: 'archive', carrier: state.carrier, reason: state.reason }
        : state;
  }
}

/** The carrier text of the dialogs: `login — name` (as the wizard and the fleet forms). */
export function carrierArchiveLabel(carrier: Pick<CarrierArchiveTarget, 'login' | 'name'>): string {
  return carrier.login + (carrier.name ? ` — ${carrier.name}` : '');
}

/** A row / the card as the target of a flow. */
export function carrierArchiveTarget(
  carrier: Pick<CarrierDto, 'id' | 'login' | 'name' | 'archivedAt'>,
): CarrierArchiveTarget {
  return {
    id: carrier.id,
    login: carrier.login,
    name: carrier.name,
    archived: carrier.archivedAt != null,
  };
}

/**
 * The «openWork» body from the 409's `extensions` (parsed) or — absent,
 * unreadable or with both lists empty — its message.
 */
export function carrierOpenWorkView(
  openWork: CarrierOpenWork | null,
  message: string,
): CarrierOpenWorkView {
  return openWork && openWork.delegations.length + openWork.claims.length > 0
    ? { kind: 'lists', delegations: openWork.delegations, claims: openWork.claims }
    : { kind: 'message', message };
}

const HISTORY_ORDER: readonly CarrierHistoryCountKey[] = ['delegations', 'claims', 'episodes'];

/**
 * The «historia» body (§19.17.3): only the NON-zero counts, in a fixed order;
 * no `extensions` (or all zero — nothing to list) → the api's message.
 */
export function carrierHistoryView(
  history: CarrierHistory | null,
  message: string,
): CarrierHistoryView {
  if (history) {
    const lines = HISTORY_ORDER.filter((key) => history[key] > 0).map((key) => ({
      key,
      count: history[key],
    }));
    if (lines.length > 0) return { kind: 'counts', lines };
  }
  return { kind: 'message', message };
}

// ─── «Przywróć» — the fleet line (§19.17.4) ──────────────────────────────────

/**
 * What the «fleet» point of the restore dialog says: the counts of
 * `archivedFleet` (`count`), the generic line (no fleet data, an error, or
 * nothing at all to bring back), or `loading` while the card is fetched.
 */
export type RestoreFleetLine =
  | { kind: 'loading' }
  | { kind: 'generic' }
  | { kind: 'count'; vehicles: number; trailers: number; drivers: number };

export function restoreFleetLine(card: {
  isLoading: boolean;
  carrier: Pick<CarrierDto, 'archivedFleet'> | undefined;
}): RestoreFleetLine {
  if (card.isLoading) return { kind: 'loading' };
  const fleet = card.carrier?.archivedFleet;
  if (!fleet) return { kind: 'generic' };
  const vehicles = fleet.vehicles.length;
  const trailers = fleet.trailers.length;
  const drivers = fleet.drivers.length;
  return vehicles + trailers + drivers === 0
    ? { kind: 'generic' }
    : { kind: 'count', vehicles, trailers, drivers };
}

// ─── «Robocze / Archiwum» (§19.17.1, D1) ─────────────────────────────────────

export type CarriersView = 'working' | 'archive';

/** The URL param of the switch; absent = «Robocze». */
export const CARRIERS_VIEW_PARAM = 'view';
export const CARRIERS_VIEW_ARCHIVE = 'archive';

/** `?view=archive` → the archive; anything else (or none) → «Robocze». */
export function carriersViewFromParam(raw: string | null | undefined): CarriersView {
  return raw === CARRIERS_VIEW_ARCHIVE ? 'archive' : 'working';
}

/** The page URL of a view: the other params kept, `view` set (archive) or dropped (working). */
export function carriersViewHref(pathname: string, search: string, view: CarriersView): string {
  const params = new URLSearchParams(search);
  if (view === 'archive') params.set(CARRIERS_VIEW_PARAM, CARRIERS_VIEW_ARCHIVE);
  else params.delete(CARRIERS_VIEW_PARAM);
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/** «Wróć do archiwum» of the archived card, and where «Usuń trwale» leaves it. */
export const CARRIERS_ARCHIVE_HREF = `/employee/carriers?${CARRIERS_VIEW_PARAM}=${CARRIERS_VIEW_ARCHIVE}`;

/** The card page of a carrier; `id` — the archived card's key (D2: `/fleet/opiekun` has no archived ones). */
export function carrierCardHref(login: string, id?: string): string {
  const path = `/employee/opieka/carriers/${encodeURIComponent(login)}`;
  return id ? `${path}?id=${encodeURIComponent(id)}` : path;
}

// ─── The archived card (§19.17.5) ────────────────────────────────────────────

export type ArchivedCardTab =
  | 'company'
  | 'vehicles'
  | 'drivers'
  | 'trailers'
  | 'delegations'
  | 'claims';

/** The tabs in order — «Wnioski» only with `claims.read` (D10); no «Dokumenty» / «Porozumienia». */
export function archivedCardTabs(canReadClaims: boolean): ArchivedCardTab[] {
  const tabs: ArchivedCardTab[] = ['company', 'vehicles', 'drivers', 'trailers', 'delegations'];
  if (canReadClaims) tabs.push('claims');
  return tabs;
}

/** `?tab=` of the archived card: one of its tabs, otherwise «Dane firmy». */
export function archivedCardTabFromParam(
  raw: string | null | undefined,
  canReadClaims: boolean,
): ArchivedCardTab {
  const tabs = archivedCardTabs(canReadClaims);
  return tabs.find((tab) => tab === raw) ?? 'company';
}

/**
 * Which card `/employee/opieka/carriers/[login]` shows: without `?id=` — the
 * working card, as before; with it — `loading` until `GET /carriers/:id`
 * answers, then `archived` (when `archivedAt` is set) or `working`; a refused
 * read (403 / 404) — `notFound`.
 */
export type CarrierCardMode = 'working' | 'loading' | 'archived' | 'notFound';

export function carrierCardMode(input: {
  idParam: string | null;
  carrier: Pick<CarrierDto, 'archivedAt'> | undefined;
  /** The read failed and is not being retried. */
  failed: boolean;
}): CarrierCardMode {
  if (!input.idParam) return 'working';
  if (input.failed) return 'notFound';
  if (!input.carrier) return 'loading';
  return input.carrier.archivedAt != null ? 'archived' : 'working';
}

// ─── The create form (§19.17.7) ──────────────────────────────────────────────

/** The text under «Login» for a login held by an archived carrier — by the viewer's right. */
export function loginArchivedMessageKey(
  canDelete: boolean,
): 'form.loginArchivedAdmin' | 'form.loginArchivedOpiekun' {
  return canDelete ? 'form.loginArchivedAdmin' : 'form.loginArchivedOpiekun';
}
