// The «Wniosek» column of the carrier's «Wyjazdy» (docs/14 §27.6, docs/42
// stage 3): which of the five looks a trip gets. The web decides nothing about
// the guarantee — it reads the ready-made DTO fields (`claimNrZgl`,
// `claimIneligibleReason`, docs/42 stage 2) and the carrier's own
// `pendingFields` (`GET /carriers/me`).
//
// Order of the checks:
//   1. a claim exists → its number (link), on any status;
//   2. not `zjechal` → «—» (a claim is filed only for a returned trip);
//   3. `zjechal` but not covered by the guarantee → «Bez gwarancji» + the first
//      failing gate (§22.5 order) — permanent, so it wins over the block;
//   4. the carrier's data waits for myfloat (`pendingFields`) → the
//      `recordUnavailableReason` line instead of the button (§6.5.13 «remove,
//      don't disable»);
//   5. otherwise → «Złóż wniosek».
//
// Pure, framework-free, unit-tested (`delegationClaimCell.test.ts`).

import type { DelegationClaimIneligibleReason, DelegationDto } from '@magguarantee/shared';

export type DelegationClaimCellState =
  | { kind: 'claim'; nrZgl: string }
  | { kind: 'file' }
  | { kind: 'noGuarantee'; reason: DelegationClaimIneligibleReason }
  | { kind: 'blocked' }
  | { kind: 'none' };

export type DelegationClaimFacts = Pick<
  DelegationDto,
  'status' | 'claimId' | 'claimNrZgl' | 'claimIneligibleReason'
>;

export function delegationClaimCellState(
  d: DelegationClaimFacts,
  carrierBlocked: boolean,
): DelegationClaimCellState {
  const nrZgl = d.claimNrZgl?.trim();
  if (nrZgl) return { kind: 'claim', nrZgl };
  if (d.status !== 'zjechal' || d.claimId != null) return { kind: 'none' };
  if (d.claimIneligibleReason) return { kind: 'noGuarantee', reason: d.claimIneligibleReason };
  if (carrierBlocked) return { kind: 'blocked' };
  return { kind: 'file' };
}

/** «Złóż wniosek» — the new-claim form with this trip (the form reads it from stage 6, §27.9). */
export function newClaimForDelegationHref(delegationId: string): string {
  return `/carrier/claims/new?delegation=${encodeURIComponent(delegationId)}`;
}

/** The carrier is blocked while any of his own fields waits for myfloat (docs/36). */
export function isCarrierBlocked(
  carrier: { pendingFields: readonly string[] } | null | undefined,
): boolean {
  return (carrier?.pendingFields.length ?? 0) > 0;
}
