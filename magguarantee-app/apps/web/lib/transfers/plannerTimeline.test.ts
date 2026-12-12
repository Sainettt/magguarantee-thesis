import { describe, expect, it } from 'vitest';

import { assignment, fid, person, plannerHistory, transfer } from './fixtures';
import {
  buildPlannerTimeline,
  pendingTransferOf,
  plannerTimelineNodes,
} from './plannerTimeline';

const VEHICLE = fid();

describe('buildPlannerTimeline (§17.6.2)', () => {
  const current = assignment({
    validFrom: '2026-10-04T07:12:00.000Z',
    validTo: null,
    source: 'transfer',
  });
  const previous = assignment({
    validFrom: '2025-03-12T00:00:00.000Z',
    validTo: '2026-10-04T07:12:00.000Z',
    source: 'backfill',
    actor: null,
    closeSource: 'transfer',
    closedBy: person({ role: 'admin' }),
  });
  const pending = transfer({ status: 'pending' });
  const approved = transfer({ status: 'approved', decidedAt: '2026-10-04T07:12:00.000Z' });
  const rejectedOld = transfer({
    status: 'rejected',
    createdAt: '2026-05-01T08:00:00.000Z',
    decidedAt: '2026-05-02T08:00:00.000Z',
  });
  const cancelledNew = transfer({
    status: 'cancelled',
    createdAt: '2026-09-01T08:00:00.000Z',
    decidedAt: '2026-09-01T09:00:00.000Z',
  });

  const timeline = buildPlannerTimeline(
    plannerHistory({
      vehicleId: VEHICLE,
      currentPlannerId: current.planner.id,
      // Deliberately out of order — the builder sorts newest first.
      assignments: [previous, current],
      transfers: [rejectedOld, pending, approved, cancelledNew],
    }),
  );

  it('pulls the pending request out (always the first node)', () => {
    expect(timeline.pending?.id).toBe(pending.id);
  });

  it('orders the journal newest first', () => {
    expect(timeline.assignments.map((a) => a.id)).toEqual([current.id, previous.id]);
  });

  it('a row closed by a TRANSFER gets no gap node', () => {
    expect(timeline.nodes.map((n) => n.kind)).toEqual(['assignment', 'assignment']);
  });

  it('keeps only rejected / cancelled under <details>, newest decision first', () => {
    expect(timeline.closed.map((t) => t.id)).toEqual([cancelledNew.id, rejectedOld.id]);
  });

  it('never lists an approved request separately (it is its transfer row)', () => {
    const ids = [
      timeline.pending?.id,
      ...timeline.closed.map((t) => t.id),
    ];
    expect(ids).not.toContain(approved.id);
  });

  it('an empty history is an empty timeline', () => {
    expect(buildPlannerTimeline(plannerHistory({ vehicleId: VEHICLE }))).toEqual({
      pending: null,
      assignments: [],
      nodes: [],
      closed: [],
    });
  });
});

describe('«Bez planisty» gap node (§7.9.23 D)', () => {
  const remover = person({ name: 'Marek Nowicki', login: 'mnowicki', lider: true });
  const REMOVED_AT = '2026-11-13T15:40:00.000Z';
  const removed = assignment({
    planner: person({ name: 'Anna Nowak', login: 'anowak' }),
    validFrom: '2026-10-04T07:12:00.000Z',
    validTo: REMOVED_AT,
    source: 'transfer',
    closeSource: 'unassign',
    closedBy: remover,
    closeReason: 'Planista zrezygnował z prowadzenia tego ciągnika.',
  });

  it('removal, then a new planista (assign): removed row · gap · assign — newest first', () => {
    const assigned = assignment({
      planner: person({ name: 'Piotr Wiśniewski', login: 'pwisniewski' }),
      validFrom: '2026-11-20T09:05:00.000Z',
      validTo: null,
      source: 'assign',
    });
    const { nodes } = buildPlannerTimeline(
      plannerHistory({
        currentPlannerId: assigned.planner.id,
        assignments: [removed, assigned],
      }),
    );
    expect(nodes.map((n) => (n.kind === 'unassigned' ? 'gap' : n.assignment.id))).toEqual([
      assigned.id,
      'gap',
      removed.id,
    ]);
    const gap = nodes[1];
    expect(gap).toEqual({
      kind: 'unassigned',
      cause: 'unassign',
      id: `${removed.id}:unassigned`,
      from: REMOVED_AT,
      // Closed: until the next assignment opened.
      to: '2026-11-20T09:05:00.000Z',
      by: remover,
      resigned: null,
      reason: 'Planista zrezygnował z prowadzenia tego ciągnika.',
      comment: null,
    });
  });

  it('removal as the LAST event: the gap is the first node and still open', () => {
    const { nodes } = buildPlannerTimeline(
      plannerHistory({ currentPlannerId: null, assignments: [removed] }),
    );
    expect(nodes.map((n) => n.kind)).toEqual(['unassigned', 'assignment']);
    expect(nodes[0]).toMatchObject({ kind: 'unassigned', from: REMOVED_AT, to: null });
  });

  it('two removals keep their own gaps, each closed by the row above it', () => {
    const firstRemoved = assignment({
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: '2026-03-01T10:00:00.000Z',
      source: 'create',
      closeSource: 'unassign',
      closedBy: remover,
      closeReason: 'Pierwszy powód.',
    });
    const reassigned = { ...removed, validFrom: '2026-04-01T08:00:00.000Z', source: 'assign' as const };
    const nodes = plannerTimelineNodes([reassigned, firstRemoved]);
    expect(nodes.map((n) => n.kind)).toEqual([
      'unassigned',
      'assignment',
      'unassigned',
      'assignment',
    ]);
    expect(nodes[0]).toMatchObject({ from: REMOVED_AT, to: null });
    expect(nodes[2]).toMatchObject({
      from: '2026-03-01T10:00:00.000Z',
      to: '2026-04-01T08:00:00.000Z',
      reason: 'Pierwszy powód.',
    });
  });

  it('a removed user (closedBy = null) still draws the gap, without «who»', () => {
    const nodes = plannerTimelineNodes([{ ...removed, closedBy: null }]);
    expect(nodes[0]).toMatchObject({ kind: 'unassigned', by: null });
  });

  it('the request a removal cancelled is an ordinary cancelled one', () => {
    const cancelled = transfer({ status: 'cancelled', decidedAt: REMOVED_AT });
    const timeline = buildPlannerTimeline(
      plannerHistory({ assignments: [removed], transfers: [cancelled] }),
    );
    expect(timeline.pending).toBeNull();
    expect(timeline.closed.map((t) => t.id)).toEqual([cancelled.id]);
  });
});

describe('approved resignation — the same «Bez planisty» gap (2026-11-17, §17.16.5)', () => {
  const anna = person({ name: 'Anna Nowak', login: 'anowak' });
  const approver = person({ name: 'Marek Nowicki', login: 'mnowicki', lider: true });
  const APPROVED_AT = '2026-11-20T09:05:00.000Z';
  const REASON = 'Przechodzę do działu eksportu, nie dam rady prowadzić tego auta.';
  const request = {
    id: fid(),
    requestedBy: anna,
    decidedBy: approver,
    reason: REASON,
    decisionComment: 'Zgoda, od poniedziałku.',
    decidedAt: APPROVED_AT,
    createdAt: '2026-11-17T08:40:00.000Z',
  };
  const resigned = assignment({
    planner: anna,
    validFrom: '2026-10-04T07:12:00.000Z',
    validTo: APPROVED_AT,
    source: 'transfer',
    closeSource: 'resignation',
    closedBy: approver,
    closeReason: REASON,
    closeTransfer: request,
  });

  it('draws the gap with its cause, who resigned, who approved, the reason and the comment', () => {
    const { nodes } = buildPlannerTimeline(
      plannerHistory({ currentPlannerId: null, assignments: [resigned] }),
    );
    expect(nodes.map((n) => n.kind)).toEqual(['unassigned', 'assignment']);
    expect(nodes[0]).toEqual({
      kind: 'unassigned',
      cause: 'resignation',
      id: `${resigned.id}:unassigned`,
      from: APPROVED_AT,
      // Still without a planista — the open gap («Brak planisty»).
      to: null,
      by: approver,
      resigned: anna,
      reason: REASON,
      comment: 'Zgoda, od poniedziałku.',
    });
  });

  it('a deleted approver (closedBy = null) falls back to the request, and to nobody without it', () => {
    const fromRequest = plannerTimelineNodes([{ ...resigned, closedBy: null }]);
    expect(fromRequest[0]).toMatchObject({ by: approver, resigned: anna });
    const nobody = plannerTimelineNodes([
      { ...resigned, closedBy: null, closeTransfer: { ...request, decidedBy: null } },
    ]);
    expect(nobody[0]).toMatchObject({ by: null, resigned: anna });
  });

  it('a later assignment closes the gap', () => {
    const assigned = assignment({ validFrom: '2026-11-25T10:00:00.000Z', source: 'assign' });
    const nodes = plannerTimelineNodes([assigned, resigned]);
    expect(nodes.map((n) => n.kind)).toEqual(['assignment', 'unassigned', 'assignment']);
    expect(nodes[1]).toMatchObject({ from: APPROVED_AT, to: '2026-11-25T10:00:00.000Z' });
  });

  it('a pending resignation is the pending node; rejected / cancelled ones go under <details>', () => {
    const pending = transfer({ kind: 'resignation', toPlanner: null, requestedBy: anna });
    const rejected = transfer({
      kind: 'resignation',
      toPlanner: null,
      status: 'rejected',
      decidedAt: '2026-11-10T10:00:00.000Z',
    });
    const timeline = buildPlannerTimeline(
      plannerHistory({ transfers: [rejected, pending] }),
    );
    expect(timeline.pending?.id).toBe(pending.id);
    expect(timeline.closed.map((t) => t.id)).toEqual([rejected.id]);
  });
});

describe('pendingTransferOf', () => {
  it('returns the pending request, or null (also while loading)', () => {
    const p = transfer();
    expect(
      pendingTransferOf(
        plannerHistory({
          vehicleId: VEHICLE,
          transfers: [transfer({ status: 'rejected' }), p],
        }),
      )?.id,
    ).toBe(p.id);
    expect(pendingTransferOf(undefined)).toBeNull();
  });
});
