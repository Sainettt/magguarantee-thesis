// Row → DTO mapping of the planner request surface — the 2026-11-17 fields
// (docs/29 §13): `kind`, the nullable target, `approveBlockedBy`,
// `cancelCause`, and the `resignation` close source of the journal. Pure; the
// rows are hand-built like the repositories return them.

import { PlannerAssignmentDtoSchema, PlannerTransferDtoSchema } from '@magguarantee/shared';

import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { PlannerAssignmentRow } from '../vehicles/vehicle-planner-assignments.repository';
import type {
  PlannerTransferPersonRow,
  PlannerTransferRow,
} from '../vehicles/vehicle-planner-transfers.repository';
import {
  NO_DTO_CONTEXT,
  needsActiveTripCheck,
  needsCancelCause,
  toPlannerAssignmentDtos,
  toPlannerTransferDto,
  type PlannerTransferDtoContext,
} from './planner-transfer.mapper';

// Real UUIDs — the DTOs are parsed with the shared schemas below.
const V = '11111111-1111-4111-8111-111111111111';
const P_OLD = '22222222-2222-4222-8222-222222222222';
const P_NEW = '33333333-3333-4333-8333-333333333333';
const LIDER = '44444444-4444-4444-8444-444444444444';
const OP = '55555555-5555-4555-8555-555555555555';
const T1 = '66666666-6666-4666-8666-666666666666';
const A1 = '77777777-7777-4777-8777-777777777777';
const A2 = '88888888-8888-4888-8888-888888888888';
const C = '99999999-9999-4999-8999-999999999999';

const T0 = new Date('2026-11-17T08:00:00.000Z');
const T_DECIDED = new Date('2026-11-17T10:00:00.000Z');

function person(id: string, role: PlannerTransferPersonRow['role'] = 'planista', lider = false): PlannerTransferPersonRow {
  return { id, login: id.slice(0, 4), name: null, role, lider };
}

function resignationRow(over: Partial<PlannerTransferRow> = {}): PlannerTransferRow {
  return {
    id: T1,
    vehicleId: V,
    kind: 'resignation',
    fromPlannerId: P_OLD,
    toPlannerId: null,
    requestedById: P_OLD,
    status: 'pending',
    reason: 'Przechodzę do eksportu',
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    createdAt: T0,
    updatedAt: T0,
    vehicle: {
      id: V,
      plateNumber: 'WA0001',
      sideNumber: '117',
      active: true,
      carrierId: C,
      carrier: { id: C, login: 'pwz', name: 'Pwz' },
      dispatchTeam: null,
    },
    fromPlanner: { ...person(P_OLD), liderId: LIDER, leader: { id: LIDER, login: 'lid', name: null } },
    toPlanner: null,
    requestedBy: person(P_OLD),
    decidedBy: null,
    ...over,
  };
}

const lider = makeAuthUser('planista', { sub: LIDER, lider: true });
const author = makeAuthUser('planista', { sub: P_OLD });

function ctx(over: Partial<PlannerTransferDtoContext> = {}): PlannerTransferDtoContext {
  return { ...NO_DTO_CONTEXT, ...over };
}

describe('toPlannerTransferDto — a resignation', () => {
  it('kind, no target, decidable by his lider, cancellable by him; parses with the shared schema', () => {
    const dto = toPlannerTransferDto(resignationRow(), lider, NO_DTO_CONTEXT);
    expect(dto).toMatchObject({
      kind: 'resignation',
      toPlanner: null,
      viewerCanDecide: true,
      viewerBlockedReason: null,
      viewerCanCancel: false,
      approveBlockedBy: null,
      cancelCause: null,
    });
    expect(PlannerTransferDtoSchema.parse(dto)).toEqual(dto);
    expect(toPlannerTransferDto(resignationRow(), author, NO_DTO_CONTEXT)).toMatchObject({
      viewerCanDecide: false,
      viewerCanCancel: true,
    });
  });

  it('approveBlockedBy: active_trip only while PENDING and the vehicle is busy', () => {
    const busy = ctx({ activeTripVehicleIds: new Set([V]) });
    expect(toPlannerTransferDto(resignationRow(), lider, busy).approveBlockedBy).toBe('active_trip');
    expect(toPlannerTransferDto(resignationRow(), lider, NO_DTO_CONTEXT).approveBlockedBy).toBeNull();
    const rejected = resignationRow({ status: 'rejected', decidedById: LIDER, decidedAt: T_DECIDED, decisionComment: 'Nie' });
    expect(toPlannerTransferDto(rejected, lider, busy).approveBlockedBy).toBeNull();
  });

  it('cancelCause: author / unassign (journal match) / deactivation; null unless cancelled', () => {
    const byAuthor = resignationRow({ status: 'cancelled', decidedById: P_OLD, decidedAt: T_DECIDED });
    expect(toPlannerTransferDto(byAuthor, author, NO_DTO_CONTEXT).cancelCause).toBe('author');

    const bySomeoneElse = resignationRow({ status: 'cancelled', decidedById: LIDER, decidedAt: T_DECIDED });
    expect(
      toPlannerTransferDto(bySomeoneElse, author, ctx({ cancelledByUnassignIds: new Set([T1]) })).cancelCause,
    ).toBe('unassign');
    expect(toPlannerTransferDto(bySomeoneElse, author, NO_DTO_CONTEXT).cancelCause).toBe('deactivation');
    // A legacy system cancel without an actor (FK SET NULL) reads as a deactivation.
    const noActor = resignationRow({ status: 'cancelled', decidedById: null, decidedAt: T_DECIDED });
    expect(toPlannerTransferDto(noActor, author, NO_DTO_CONTEXT).cancelCause).toBe('deactivation');

    expect(toPlannerTransferDto(resignationRow(), author, NO_DTO_CONTEXT).cancelCause).toBeNull();
    const approved = resignationRow({ status: 'approved', decidedById: LIDER, decidedAt: T_DECIDED });
    expect(toPlannerTransferDto(approved, author, NO_DTO_CONTEXT).cancelCause).toBeNull();
  });
});

describe('toPlannerTransferDto — a transfer keeps its shape', () => {
  const transfer = resignationRow({
    kind: 'transfer',
    toPlannerId: P_NEW,
    toPlanner: { ...person(P_NEW), team: { id: A2, name: '1.2.5' } },
    requestedById: OP,
    requestedBy: person(OP, 'opiekun'),
  });

  it('target with its team; approveBlockedBy and cancelCause always null', () => {
    const busy = ctx({ activeTripVehicleIds: new Set([V]), cancelledByUnassignIds: new Set([T1]) });
    const dto = toPlannerTransferDto(transfer, lider, busy);
    expect(dto).toMatchObject({
      kind: 'transfer',
      toPlanner: { id: P_NEW, team: { id: A2, name: '1.2.5' } },
      approveBlockedBy: null,
      cancelCause: null,
    });
    const cancelled = { ...transfer, status: 'cancelled' as const, decidedById: LIDER, decidedAt: T_DECIDED };
    expect(toPlannerTransferDto(cancelled, lider, busy).cancelCause).toBeNull();
    expect(PlannerTransferDtoSchema.parse(dto)).toEqual(dto);
  });
});

describe('needsActiveTripCheck / needsCancelCause — what the service batches', () => {
  it('trip check: pending resignations only', () => {
    expect(needsActiveTripCheck({ kind: 'resignation', status: 'pending' })).toBe(true);
    expect(needsActiveTripCheck({ kind: 'transfer', status: 'pending' })).toBe(false);
    expect(needsActiveTripCheck({ kind: 'resignation', status: 'approved' })).toBe(false);
  });

  it('cancel cause: cancelled resignations closed by someone else', () => {
    const base = { kind: 'resignation' as const, status: 'cancelled' as const, requestedById: P_OLD, decidedAt: T_DECIDED };
    expect(needsCancelCause({ ...base, decidedById: LIDER })).toBe(true);
    expect(needsCancelCause({ ...base, decidedById: null })).toBe(true);
    expect(needsCancelCause({ ...base, decidedById: P_OLD })).toBe(false);
    expect(needsCancelCause({ ...base, kind: 'transfer', decidedById: LIDER })).toBe(false);
    expect(needsCancelCause({ ...base, status: 'rejected', decidedById: LIDER })).toBe(false);
  });
});

describe('toPlannerAssignmentDtos — how a row ended', () => {
  function journalRow(over: Partial<PlannerAssignmentRow>): PlannerAssignmentRow {
    return {
      id: A1,
      vehicleId: V,
      plannerId: P_OLD,
      validFrom: T0,
      validTo: null,
      source: 'create',
      transferId: null,
      actorId: OP,
      endedById: null,
      endReason: null,
      endTransferId: null,
      planner: person(P_OLD),
      actor: person(OP, 'opiekun'),
      endedBy: null,
      transfer: null,
      endTransfer: null,
      ...over,
    };
  }

  it('closed by an approved resignation → `resignation`: the approver, his reason, the request', () => {
    const [dto] = toPlannerAssignmentDtos([
      journalRow({
        validTo: T_DECIDED,
        endedById: LIDER,
        endedBy: person(LIDER, 'planista', true),
        endReason: 'Przechodzę do eksportu',
        endTransferId: T1,
        endTransfer: {
          id: T1,
          reason: 'Przechodzę do eksportu',
          decisionComment: 'Zgoda',
          decidedAt: T_DECIDED,
          createdAt: T0,
          requestedBy: person(P_OLD),
          decidedBy: person(LIDER, 'planista', true),
        },
      }),
    ]);
    expect(dto).toMatchObject({
      closeSource: 'resignation',
      closedBy: { id: LIDER, lider: true },
      closeReason: 'Przechodzę do eksportu',
      closeTransfer: {
        id: T1,
        requestedBy: { id: P_OLD },
        decidedBy: { id: LIDER },
        decisionComment: 'Zgoda',
        decidedAt: T_DECIDED.toISOString(),
        createdAt: T0.toISOString(),
      },
      transfer: null,
    });
    expect(PlannerAssignmentDtoSchema.parse(dto)).toEqual(dto);
  });

  it('a direct removal stays `unassign` with no closeTransfer; an open row has none of the four', () => {
    const [removed, open] = toPlannerAssignmentDtos([
      journalRow({ validTo: T_DECIDED, endedById: LIDER, endedBy: person(LIDER), endReason: 'Odmówił' }),
      journalRow({ id: A2, plannerId: P_NEW, planner: person(P_NEW), source: 'assign', validFrom: T_DECIDED }),
    ]);
    expect(removed).toMatchObject({ closeSource: 'unassign', closeReason: 'Odmówił', closeTransfer: null });
    expect(open).toMatchObject({ closeSource: null, closedBy: null, closeReason: null, closeTransfer: null });
  });

  it('a transfer-closed row → `transfer` + the actor of the next row; no closeTransfer', () => {
    const [closed] = toPlannerAssignmentDtos([
      journalRow({ validTo: T_DECIDED }),
      journalRow({ id: A2, plannerId: P_NEW, planner: person(P_NEW), source: 'transfer', validFrom: T_DECIDED, actor: person(LIDER) }),
    ]);
    expect(closed).toMatchObject({ closeSource: 'transfer', closedBy: { id: LIDER }, closeReason: null, closeTransfer: null });
  });
});
