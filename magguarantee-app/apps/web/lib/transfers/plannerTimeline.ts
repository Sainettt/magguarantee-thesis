// Splits `GET /vehicles/:id/planner-history` into the parts of the
// `<PlannerHistoryTimeline>` (docs/14 §17.6.2):
//
//   pending      — the open request, ALWAYS the first node of the spine;
//   assignments  — the journal, newest first (the current one has no `validTo`);
//   nodes        — the spine itself: the journal rows plus, stage B
//                  (2026-11-13, §7.9.23 D), a «Bez planisty» GAP node after
//                  every row closed by a removal (`closeSource = 'unassign'`)
//                  and (2026-11-17, §17.16.5) by an approved resignation
//                  (`closeSource = 'resignation'`);
//   closed       — rejected / cancelled requests: the planista never changed
//                  through them, so they sit under the spine in a <details>.
//
// Approved requests are not listed separately — each one IS the `transfer`
// assignment row it opened (with its request inside `assignment.transfer`).
// A request a removal cancelled is an ordinary `cancelled` one (→ `closed`).

import type {
  PlannerAssignmentDto,
  PlannerTransferDto,
  PlannerTransferPersonDto,
  VehiclePlannerHistoryDto,
} from '@magguarantee/shared';

/**
 * «Bez planisty» (§7.9.23 D): the stretch between a removal and the next
 * assignment. `to = null` — still without a planista (the open gap gets the
 * «Brak planisty» badge instead of «Obecnie»).
 *
 * `cause` (2026-11-17, §17.16.5): `unassign` — an admin / lider removed him
 * («Zdjął: …», the remover's reason); `resignation` — the planista asked and
 * an admin / lider approved («Zrezygnował: … · Zatwierdził: …», the
 * planista's own reason, the approver's optional comment).
 */
export interface UnassignedGapNode {
  kind: 'unassigned';
  cause: 'unassign' | 'resignation';
  /** Stable React key — derived from the closed row. */
  id: string;
  /** The removal — `validTo` of the removed planista's row. */
  from: string;
  /** `validFrom` of the next (`assign`) row; `null` while there is none. */
  to: string | null;
  /**
   * Who closed the row (`closedBy`): the remover, or the approver of the
   * resignation; `null` when that user is gone.
   */
  by: PlannerTransferPersonDto | null;
  /** The planista who resigned (the closed row's planista); `null` for `unassign`. */
  resigned: PlannerTransferPersonDto | null;
  /** Why (`closeReason`). */
  reason: string | null;
  /** The approval comment of a resignation (`closeTransfer.decisionComment`). */
  comment: string | null;
}

export type PlannerTimelineNode =
  | { kind: 'assignment'; assignment: PlannerAssignmentDto }
  | UnassignedGapNode;

export interface PlannerTimeline {
  pending: PlannerTransferDto | null;
  assignments: PlannerAssignmentDto[];
  nodes: PlannerTimelineNode[];
  closed: PlannerTransferDto[];
}

const byNewest = (a: string, b: string): number =>
  a < b ? 1 : a > b ? -1 : 0;

/**
 * The spine, newest first: each row closed by a removal — direct or on the
 * planista's approved request — is preceded (= sits under the newer row) by
 * its gap node, which runs until the next row opened — the first planista set
 * after the removal (`assign`) — or is still open.
 */
export function plannerTimelineNodes(
  assignments: readonly PlannerAssignmentDto[],
): PlannerTimelineNode[] {
  const nodes: PlannerTimelineNode[] = [];
  assignments.forEach((a, i) => {
    if (
      (a.closeSource === 'unassign' || a.closeSource === 'resignation') &&
      a.validTo !== null
    ) {
      const newer = i > 0 ? assignments[i - 1] : undefined;
      const resignation = a.closeSource === 'resignation';
      nodes.push({
        kind: 'unassigned',
        cause: a.closeSource,
        id: `${a.id}:unassigned`,
        from: a.validTo,
        to: newer ? newer.validFrom : null,
        // The approver; the request's own copy covers a journal answer that
        // could not resolve `closedBy`.
        by: a.closedBy ?? (resignation ? (a.closeTransfer?.decidedBy ?? null) : null),
        resigned: resignation ? a.planner : null,
        reason: a.closeReason ?? (resignation ? (a.closeTransfer?.reason ?? null) : null),
        comment: resignation ? (a.closeTransfer?.decisionComment ?? null) : null,
      });
    }
    nodes.push({ kind: 'assignment', assignment: a });
  });
  return nodes;
}

export function buildPlannerTimeline(
  history: VehiclePlannerHistoryDto,
): PlannerTimeline {
  const pending = history.transfers.find((t) => t.status === 'pending') ?? null;
  // The api already answers newest first; sorting again keeps the component
  // honest if that ever changes (ISO strings compare chronologically).
  const assignments = [...history.assignments].sort((a, b) =>
    byNewest(a.validFrom, b.validFrom),
  );
  const closed = history.transfers
    .filter((t) => t.status === 'rejected' || t.status === 'cancelled')
    .sort((a, b) =>
      byNewest(a.decidedAt ?? a.createdAt, b.decidedAt ?? b.createdAt),
    );
  return { pending, assignments, nodes: plannerTimelineNodes(assignments), closed };
}

/** The pending request of a vehicle, if the history is loaded and has one. */
export function pendingTransferOf(
  history: VehiclePlannerHistoryDto | undefined,
): PlannerTransferDto | null {
  return history?.transfers.find((t) => t.status === 'pending') ?? null;
}
