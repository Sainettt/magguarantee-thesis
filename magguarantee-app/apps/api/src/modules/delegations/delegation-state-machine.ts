// Phase 7 REWORK (2026-06-20 #4, docs/20 §0″) — Delegation status state machine.
//
// Single source of truth for which `DelegationStatus → DelegationStatus`
// transitions are legal. Modelled on `claims/claim-state-machine.ts`.
//
// Lifecycle (strict chain order — admin is allowed onto the endpoints by their
// `@RequirePermission` but does NOT bypass the matrix; the gate applies to
// every caller):
//
//   carrier      eksport|admin       weryfikator|admin   weryfikator|admin
//   zgloszony ──▶ gotowy ──────────▶ w_trasie ──────────▶ zjechal
//                   ▲ │
//                   └─┘  rollback `gotowy → zgloszony` is allowed ONLY while
//                        the outing has not yet left (`w_trasie`).
//
//   * → anulowany  from any ACTIVE status (`zgloszony | gotowy | w_trasie`).
//     carrier cancels only their own `zgloszony` (service-level ownership gate);
//     admin cancels any active outing.
//
// `zjechal` and `anulowany` are terminal — no outbound edges.
//
// ONE EXCEPTION, deliberately NOT an edge of the table (docs/33 §4.2,
// decisions 3, 13, 18): «Przywróć» — `POST /delegations/:id/restore`, admin
// only — takes an `anulowany` wyjazd back to `zgloszony`, but ONLY when the
// stale-`zgloszony` cron cancelled it (`cancelReason = auto_stale`) and it was
// never restored before (`restoredAt IS NULL`). A general
// `anulowany → zgloszony` edge would let every caller of
// `assertLegalDelegationTransition` (markReady's rollback branch included)
// revive any cancelled wyjazd. The rule is `isRestorableAutoCancel` below and
// is enforced by `DelegationsService.restore` with a conditional update.
//
// References:
//   - docs/20-phase-7-eksport-weryfikator.md §0″ (lifecycle table + decisions)
//   - docs/04-data-model.md (status invariants)
//   - docs/33-porozumienie-time-rules-plan.md §4.2 («Przywróć»)

import { UnprocessableEntityException } from '@nestjs/common';

import type { DelegationCancelReason, DelegationStatus } from '@magguarantee/shared';

/**
 * Tagged union of every legal transition. Kept in sync with `TRANSITION_TABLE`
 * below; useful as a `Type`-level reference in tests.
 */
export type LegalDelegationTransition =
  | { from: 'zgloszony'; to: 'gotowy' }
  | { from: 'zgloszony'; to: 'anulowany' }
  | { from: 'gotowy'; to: 'w_trasie' }
  | { from: 'gotowy'; to: 'zgloszony' } // rollback (eksport/admin), pre-w_trasie
  | { from: 'gotowy'; to: 'anulowany' }
  | { from: 'w_trasie'; to: 'zjechal' }
  | { from: 'w_trasie'; to: 'anulowany' };

/**
 * Compact lookup table — `from` → set of legal `to` values. Terminal statuses
 * (`zjechal`, `anulowany`) map to empty sets.
 */
const TRANSITION_TABLE: Readonly<
  Record<DelegationStatus, ReadonlySet<DelegationStatus>>
> = {
  zgloszony: new Set<DelegationStatus>(['gotowy', 'anulowany']),
  gotowy: new Set<DelegationStatus>(['w_trasie', 'zgloszony', 'anulowany']),
  w_trasie: new Set<DelegationStatus>(['zjechal', 'anulowany']),
  zjechal: new Set<DelegationStatus>(),
  anulowany: new Set<DelegationStatus>(),
};

/**
 * The statuses an outing can still be cancelled from. Mirrors the ACTIVE board
 * floor used elsewhere in the delegations module.
 */
export const CANCELLABLE_DELEGATION_STATUSES: readonly DelegationStatus[] = [
  'zgloszony',
  'gotowy',
  'w_trasie',
];

/** Pure predicate — true iff the (from, to) edge exists in the matrix. */
export function isLegalDelegationTransition(
  from: DelegationStatus,
  to: DelegationStatus,
): boolean {
  if (from === to) return false;
  return TRANSITION_TABLE[from]?.has(to) ?? false;
}

/**
 * Throws `UnprocessableEntityException` (HTTP 422) with a Polish message if the
 * transition is illegal. Used by `DelegationsService` to fail fast before any
 * DB work, exactly like `assertLegalTransition` for claims.
 */
export function assertLegalDelegationTransition(
  from: DelegationStatus,
  to: DelegationStatus,
): void {
  if (!isLegalDelegationTransition(from, to)) {
    throw new UnprocessableEntityException(
      `Niedozwolone przejście statusu wyjazdu: ${from} → ${to}`,
    );
  }
}

/** The status «Przywróć» returns a wyjazd to (docs/33 §4.2). */
export const RESTORED_DELEGATION_STATUS: DelegationStatus = 'zgloszony';

/**
 * The «Przywróć» exception to the terminal `anulowany` (see the header): true
 * only for a wyjazd the cron cancelled (`auto_stale`) and nobody restored yet.
 * A person's cancel (`manual`), any other status and a second restore are
 * refused (422 `DELEGATION_NOT_RESTORABLE` in the service).
 */
export function isRestorableAutoCancel(row: {
  status: DelegationStatus;
  cancelReason: DelegationCancelReason | null;
  restoredAt: Date | null;
}): boolean {
  return (
    row.status === 'anulowany' &&
    row.cancelReason === 'auto_stale' &&
    row.restoredAt === null
  );
}

/** Helper for tests / introspection — returns the legal `to` set as an array. */
export function legalDelegationTargets(
  from: DelegationStatus,
): DelegationStatus[] {
  return [...(TRANSITION_TABLE[from] ?? [])];
}
