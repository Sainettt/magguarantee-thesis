// docs/33 §4.5–4.8 / docs/14 §22.5 (stage 5b) — the carrier new-wniosek form
// and the three wniosek guarantee gates: porozumienie → GPS at departure →
// 48 h notice.
//
// The api decides everything: `GET /delegations?claimable=true` stamps each
// finished wyjazd with `claimIneligibleReason` (the FIRST failing gate, or
// `null`), and `POST /claims/preview` / `POST /claims` answer 422 with the same
// value in `extensions.code`. The web never re-derives a gate — it only:
//   - splits the picker into «Można złożyć wniosek» and the disabled
//     «Bez gwarancji — nie można złożyć wniosku» group, one reason per trip;
//   - drops a restored draft's `delegationId` that is no longer selectable;
//   - picks the block screen of the right column (the 422 fallback);
//   - docs/42 stage 6 (§27.9): picks the page's screen (form / error / «no
//     trips» / «all outside the guarantee») and the picker's first value for
//     `?delegation={id}`.
//
// docs/36 decision 10 (2026-11-18) adds a FOURTH block code that is not a
// guarantee gate: `CARRIER_DATA_INCOMPLETE` — «braki danych» of the carrier or
// of this trip's vehicle / trailer / driver. It never rides
// `claimIneligibleReason` (the picker does not know it), only the 422 of the
// preview / submit, so it joins the BLOCK codes (`ClaimBlockCode`) and not the
// picker reasons (`CLAIM_GATE_REASON_KEY`). Its copy never says what is
// missing — the carrier is sent to his opiekun (decision 11, docs/14 §19.10.3).
//
// Pure, framework-free, unit-tested (`claimGate.test.ts`).

import {
  CARRIER_DATA_INCOMPLETE,
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  VEHICLE_NOT_GUARANTEED,
  type DelegationClaimIneligibleReason,
  type DelegationDto,
} from '@magguarantee/shared';

/**
 * A 422 of `POST /claims/preview` / `POST /claims` that replaces the live
 * preview with a block screen: one of the three guarantee gates, or the
 * carrier's / trip's incomplete data.
 */
export type ClaimBlockCode = DelegationClaimIneligibleReason | typeof CARRIER_DATA_INCOMPLETE;

/** `carrier.claims.wyjazdPicker.reason.*` — the short reason in the option. */
export const CLAIM_GATE_REASON_KEY = {
  [VEHICLE_NOT_GUARANTEED]: 'notGuaranteed',
  [DELEGATION_NO_GPS_AT_DEPARTURE]: 'noGps',
  [DELEGATION_LATE_NOTICE]: 'lateNotice',
} as const satisfies Record<DelegationClaimIneligibleReason, string>;

/**
 * `carrier.claims.{noGuarantee|noGps|lateNotice|dataIncomplete}` — the
 * namespace holding the block screen's `title` / `message` and the submit
 * `toast` of each code. `VEHICLE_NOT_GUARANTEED` speaks of the TRIP, not the
 * vehicle: since 2026-11-18 it means «not na porozumieniu AT DEPARTURE»
 * (docs/33 decision 9, docs/36 decision 16), so a tractor guaranteed today can
 * still hit it for an older trip.
 */
export const CLAIM_GATE_BLOCK_NAMESPACE = {
  [VEHICLE_NOT_GUARANTEED]: 'noGuarantee',
  [DELEGATION_NO_GPS_AT_DEPARTURE]: 'noGps',
  [DELEGATION_LATE_NOTICE]: 'lateNotice',
  [CARRIER_DATA_INCOMPLETE]: 'dataIncomplete',
} as const satisfies Record<ClaimBlockCode, string>;

/** `true` for the block code that is about the carrier's data, not a guarantee gate. */
export function isDataIncompleteBlock(code: ClaimBlockCode | null): boolean {
  return code === CARRIER_DATA_INCOMPLETE;
}

/**
 * docs/42 stage 7 (docs/14 §27.13) — the block screens whose text ends with
 * «skontaktuj się ze swoim opiekunem» and so get <ContactOpiekunLink> under
 * it: «Wyjazd bez gwarancji» (`VEHICLE_NOT_GUARANTEED` — «Jeśli uważasz, że to
 * pomyłka…») and «braki danych» (`CARRIER_DATA_INCOMPLETE`). The GPS and 48 h
 * screens send nowhere — no link.
 */
export function blockSendsToOpiekun(code: ClaimBlockCode | null): boolean {
  return code === VEHICLE_NOT_GUARANTEED || code === CARRIER_DATA_INCOMPLETE;
}

type ClaimableFacts = Pick<DelegationDto, 'id' | 'claimIneligibleReason'>;

/** An ineligible trip with its (non-null) first failing gate. */
export type IneligibleClaimable<T extends ClaimableFacts> = T & {
  claimIneligibleReason: DelegationClaimIneligibleReason;
};

/**
 * The two picker groups, api order kept inside each. A missing key (an older
 * api) counts as eligible — the 422 fallback still guards the submit.
 */
export function partitionClaimable<T extends ClaimableFacts>(
  items: readonly T[],
): { eligible: T[]; ineligible: IneligibleClaimable<T>[] } {
  const eligible: T[] = [];
  const ineligible: IneligibleClaimable<T>[] = [];
  for (const item of items) {
    if (item.claimIneligibleReason == null) eligible.push(item);
    else ineligible.push(item as IneligibleClaimable<T>);
  }
  return { eligible, ineligible };
}

/**
 * The picker lists only trips without a guarantee — the select stays enabled
 * (the reasons must be readable) and the «Żaden z zakończonych wyjazdów…» line
 * shows under it.
 */
export function allClaimableIneligible(items: readonly ClaimableFacts[]): boolean {
  return items.length > 0 && items.every((d) => d.claimIneligibleReason != null);
}

/**
 * Keep a restored draft's `delegationId` only while it is a selectable option
 * (§22.5): a trip that got a wniosek meanwhile, or became ineligible, is reset
 * to `''`. An empty id stays empty.
 */
export function usableDraftDelegationId(
  delegationId: string,
  items: readonly ClaimableFacts[],
): string {
  if (!delegationId) return '';
  const hit = items.find((d) => d.id === delegationId);
  return hit && hit.claimIneligibleReason == null ? delegationId : '';
}

/** A submit refusal remembered for the trip it was about. */
export interface SubmitGateBlock {
  delegationId: string;
  code: ClaimBlockCode;
}

/**
 * The code whose block screen replaces the live preview, or `null` to show the
 * preview. First hit wins:
 *   1. the selected trip is ineligible in the CURRENT picker data (a refetch
 *      moved it — an ineligible option cannot be picked by hand);
 *   2. the preview answered 422 with a block code (the data went stale, or
 *      the carrier / trip has «braki danych» — `CARRIER_DATA_INCOMPLETE`);
 *   3. the submit answered 422 with a block code — for this very trip only,
 *      so picking another trip clears it.
 */
export function claimBlockCode(input: {
  delegationId: string;
  selectedReason: DelegationClaimIneligibleReason | null | undefined;
  previewCode: ClaimBlockCode | null;
  submitBlock: SubmitGateBlock | null;
}): ClaimBlockCode | null {
  if (!input.delegationId) return null;
  if (input.selectedReason) return input.selectedReason;
  if (input.previewCode) return input.previewCode;
  if (input.submitBlock && input.submitBlock.delegationId === input.delegationId) {
    return input.submitBlock.code;
  }
  return null;
}

// ─── docs/42 stage 6 (docs/14 §27.9) — «Nowy wniosek» without a form ─────

/**
 * What the page shows instead of (or as) the form:
 *   - `form` — at least one eligible trip, or the picker is still loading
 *     (the form draws its own loading picker, as before);
 *   - `error` — the picker data failed and there is nothing to show: an
 *     <ErrorState>, NOT «no trips» (a failed read is not an empty list);
 *   - `noClaimable` — no finished trip without a claim;
 *   - `allIneligible` — every such trip is outside the guarantee.
 * Data that did arrive wins over a later failed refetch.
 */
export type NewClaimScreen = 'form' | 'error' | 'noClaimable' | 'allIneligible';

export function newClaimScreen(input: {
  isError: boolean;
  items: readonly ClaimableFacts[] | undefined;
}): NewClaimScreen {
  if (input.items === undefined) return input.isError ? 'error' : 'form';
  if (input.items.length === 0) return 'noClaimable';
  if (allClaimableIneligible(input.items)) return 'allIneligible';
  return 'form';
}

/** `/carrier/claims/new?delegation={id}` — «Złóż wniosek» from «Start» and «Wyjazdy». */
export const NEW_CLAIM_DELEGATION_PARAM = 'delegation';

export interface InitialDelegation {
  /** The picker's first value. */
  delegationId: string;
  /**
   * The restored draft was for another trip: drop ALL of it (dates, times,
   * mileage, comment), not only its trip — the param wins (stage-6 decision 3).
   */
  resetDraft: boolean;
  /** The param's trip is outside the guarantee: the field stays empty and says why. */
  ineligibleReason: DelegationClaimIneligibleReason | null;
}

/**
 * The picker's value the first time its data arrives (§27.9):
 *   - no param, or an id the list does not hold (claimed meanwhile, not his,
 *     garbage) → today's draft rule (`usableDraftDelegationId`), silently;
 *   - an eligible trip → selected;
 *   - an ineligible trip → empty, with the reason for the note under the field.
 * In both param cases a draft for another trip is reset whole.
 */
export function resolveInitialDelegation(input: {
  param: string | null | undefined;
  draftId: string;
  items: readonly ClaimableFacts[];
}): InitialDelegation {
  const param = input.param?.trim() ?? '';
  const hit = param ? input.items.find((d) => d.id === param) : undefined;
  if (!hit) {
    return {
      delegationId: usableDraftDelegationId(input.draftId, input.items),
      resetDraft: false,
      ineligibleReason: null,
    };
  }
  const resetDraft = input.draftId !== hit.id;
  return hit.claimIneligibleReason == null
    ? { delegationId: hit.id, resetDraft, ineligibleReason: null }
    : { delegationId: '', resetDraft, ineligibleReason: hit.claimIneligibleReason };
}
