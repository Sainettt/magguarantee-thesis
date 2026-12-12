// docs/29 — wire contracts of the vehicle planner transfer, `plannerId` on
// PATCH /vehicles (refused by the service unless it is the first planista —
// 2026-11-13), and the user `liderId` link.
//
// Business-rule issues carry `params.code` (the api's ZodValidationPipe turns
// an all-business-rule failure into 422 + `extensions.code`, docs/13 «Формат
// ответов»); shape errors stay plain issues (400).

import { describe, expect, it } from 'vitest';
import type { ZodIssue } from 'zod';

import {
  ApprovePlannerTransferSchema,
  CreatePlannerResignationSchema,
  CreatePlannerTransferSchema,
  PLANNER_RESIGNATION_FORBIDDEN,
  PLANNER_TRANSFER_REASON_INVALID,
  PlannerAssignmentCloseSourceSchema,
  PlannerAssignmentDtoSchema,
  PlannerAssignmentSourceSchema,
  PlannerResignBlockerSchema,
  PlannerResignationCancelCauseSchema,
  PlannerTransferDtoSchema,
  PlannerTransferKindSchema,
  PlannerTransferListQuerySchema,
  RejectPlannerTransferSchema,
  UnassignVehiclePlannerSchema,
  VehiclePlannerHistorySchema,
} from '../src/schemas/planner-transfers';
import {
  CreateUserRequestSchema,
  USER_LIDER_ID_INVALID,
  UpdateUserSchema,
  UserFiltersSchema,
} from '../src/schemas/users';
import {
  UpdateVehicleSchema,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER,
} from '../src/schemas/vehicles';

const UUID = '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f';

function codes(issues: ZodIssue[]): unknown[] {
  return issues.map((i) => (i.code === 'custom' ? i.params?.code : i.code));
}

describe('PlannerTransferDtoSchema — teams (T2, 2026-11-13)', () => {
  const TEAM = { id: '3f1e2d3c-4b5a-4c7d-8e9f-a0b1c2d3e4f5', name: '1.2.5' };
  const AT = '2026-11-13T10:00:00.000Z';
  const person = { id: UUID, login: 'p', name: null, role: 'planista' as const, lider: false };
  const dto = {
    id: UUID,
    status: 'pending' as const,
    kind: 'transfer' as const,
    vehicle: {
      id: UUID,
      plateNumber: 'WGM1234',
      sideNumber: null,
      active: true,
      carrier: null,
      dispatchTeam: null,
    },
    fromPlanner: { ...person, leader: null },
    toPlanner: { ...person, team: TEAM },
    requestedBy: person,
    decidedBy: null,
    reason: 'Zmiana',
    decisionComment: null,
    decidedAt: null,
    createdAt: AT,
    updatedAt: AT,
    viewerCanDecide: true,
    viewerBlockedReason: null,
    viewerCanCancel: false,
    approveBlockedBy: null,
    cancelCause: null,
  };

  it('carries the target planista team and the vehicle team', () => {
    expect(PlannerTransferDtoSchema.parse(dto)).toEqual(dto);
    const noTeams = { ...dto, toPlanner: { ...person, team: null } };
    expect(PlannerTransferDtoSchema.parse(noTeams)).toEqual(noTeams);
  });

  it('both are required (null, not absent)', () => {
    expect(PlannerTransferDtoSchema.safeParse({ ...dto, toPlanner: person }).success).toBe(false);
    const { dispatchTeam: _team, ...vehicle } = dto.vehicle;
    expect(PlannerTransferDtoSchema.safeParse({ ...dto, vehicle }).success).toBe(false);
  });
});

describe('UpdateVehicleSchema — plannerId (docs/29 R1, revised 2026-11-13)', () => {
  // The schema no longer refuses the key: a uuid / null reaches the service,
  // which accepts it only as the FIRST planista of a vehicle without one and
  // answers VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER otherwise.
  it.each([UUID, null])('passes plannerId=%j through to the service', (value) => {
    const r = UpdateVehicleSchema.safeParse({ notes: 'x', plannerId: value });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.plannerId).toBe(value);
  });

  it.each(['', 'abc', 7])('a malformed plannerId=%j is a plain shape error (400), no business code', (value) => {
    const r = UpdateVehicleSchema.safeParse({ notes: 'x', plannerId: value });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(codes(r.error.issues)).not.toContain(VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER);
      expect(r.error.issues[0]?.path).toEqual(['plannerId']);
    }
  });

  it('parses a body without it, and the output has no plannerId key', () => {
    const r = UpdateVehicleSchema.safeParse({ notes: 'x' });
    expect(r.success).toBe(true);
    if (r.success) expect('plannerId' in r.data).toBe(false);
  });

  it('dispatchTeamId accepts null («Bez zespołu» in the manual mode) and a uuid', () => {
    expect(UpdateVehicleSchema.parse({ dispatchTeamId: null }).dispatchTeamId).toBeNull();
    expect(UpdateVehicleSchema.parse({ dispatchTeamId: UUID }).dispatchTeamId).toBe(UUID);
    expect(UpdateVehicleSchema.safeParse({ dispatchTeamId: '' }).success).toBe(false);
  });
});

describe('PlannerAssignmentSourceSchema (2026-11-13)', () => {
  it('mirrors the Prisma enum — create, assign, transfer, backfill', () => {
    expect(PlannerAssignmentSourceSchema.options).toEqual(['create', 'assign', 'transfer', 'backfill']);
  });

  it('a history row of the first assignment (assign) parses: actor set, no request', () => {
    const person = { id: UUID, login: 'p', name: null, role: 'planista' as const, lider: false };
    const row = {
      id: UUID,
      planner: person,
      validFrom: '2026-11-13T10:00:00.000Z',
      validTo: null,
      source: 'assign' as const,
      actor: { ...person, role: 'opiekun' as const },
      transfer: null,
      closeSource: null,
      closedBy: null,
      closeReason: null,
      closeTransfer: null,
    };
    expect(PlannerAssignmentDtoSchema.parse(row)).toEqual(row);
  });
});

// ─── stage B (2026-11-13) — removing the planista ────────────

describe('UnassignVehiclePlannerSchema (POST /vehicles/:id/planner/unassign)', () => {
  it('trims the reason and keeps the planista being removed', () => {
    expect(UnassignVehiclePlannerSchema.parse({ plannerId: UUID, reason: '  Zrezygnował  ' })).toEqual({
      plannerId: UUID,
      reason: 'Zrezygnował',
    });
  });

  it.each(['', ' \t\n ', 'ab', '  ab  ', 'x'.repeat(501)])(
    'reason %j → business issue PLANNER_TRANSFER_REASON_INVALID (422 through the pipe)',
    (reason) => {
      const r = UnassignVehiclePlannerSchema.safeParse({ plannerId: UUID, reason });
      expect(r.success).toBe(false);
      if (!r.success) expect(codes(r.error.issues)).toEqual([PLANNER_TRANSFER_REASON_INVALID]);
    },
  );

  it('accepts exactly 3 and exactly 500 characters after trimming', () => {
    expect(UnassignVehiclePlannerSchema.parse({ plannerId: UUID, reason: ' abc ' }).reason).toBe('abc');
    expect(UnassignVehiclePlannerSchema.parse({ plannerId: UUID, reason: 'x'.repeat(500) }).reason).toHaveLength(500);
  });

  it('plannerId is required and must be a uuid — a shape error (400)', () => {
    for (const body of [{ reason: 'Powód' }, { plannerId: 'abc', reason: 'Powód' }, { plannerId: null, reason: 'Powód' }]) {
      const r = UnassignVehiclePlannerSchema.safeParse(body);
      expect(r.success).toBe(false);
      if (!r.success) expect(codes(r.error.issues)).not.toContain(PLANNER_TRANSFER_REASON_INVALID);
    }
  });

  it('is strict', () => {
    expect(
      UnassignVehiclePlannerSchema.safeParse({ plannerId: UUID, reason: 'Powód', dispatchTeamId: UUID }).success,
    ).toBe(false);
  });
});

describe('PlannerAssignmentDtoSchema — how a row ended (stage B)', () => {
  const person = { id: UUID, login: 'p', name: null, role: 'planista' as const, lider: true };
  const closed = {
    id: UUID,
    planner: { ...person, lider: false },
    validFrom: '2026-10-04T09:12:00.000Z',
    validTo: '2026-11-13T16:40:00.000Z',
    source: 'create' as const,
    actor: null,
    transfer: null,
    closeSource: 'unassign' as const,
    closedBy: person,
    closeReason: 'Planista zrezygnował.',
    closeTransfer: null,
  };

  it('a removal-closed row parses; closedBy may be null (remover deleted)', () => {
    expect(PlannerAssignmentDtoSchema.parse(closed)).toEqual(closed);
    expect(PlannerAssignmentDtoSchema.parse({ ...closed, closedBy: null }).closedBy).toBeNull();
  });

  it('closeSource is transfer | unassign | resignation (2026-11-17) | null', () => {
    expect(PlannerAssignmentCloseSourceSchema.options).toEqual(['transfer', 'unassign', 'resignation']);
    expect(PlannerAssignmentDtoSchema.safeParse({ ...closed, closeSource: 'removed' }).success).toBe(false);
  });

  it('the three fields are required (null, not absent)', () => {
    const { closeSource: _s, ...noSource } = closed;
    expect(PlannerAssignmentDtoSchema.safeParse(noSource).success).toBe(false);
    const { closeReason: _r, ...noReason } = closed;
    expect(PlannerAssignmentDtoSchema.safeParse(noReason).success).toBe(false);
  });
});

describe('VehiclePlannerHistorySchema — the `unassign` block (stage B)', () => {
  const base = {
    vehicleId: UUID,
    currentPlannerId: UUID,
    assignments: [],
    transfers: [],
    resign: { allowed: false, blockedBy: null, activeTrip: false },
  };

  it.each([
    { allowed: true, blockedBy: null },
    { allowed: true, blockedBy: 'active_trip' },
    { allowed: false, blockedBy: null },
  ])('parses %j', (unassign) => {
    expect(VehiclePlannerHistorySchema.parse({ ...base, unassign }).unassign).toEqual(unassign);
  });

  it('is required, and blockedBy knows only active_trip', () => {
    expect(VehiclePlannerHistorySchema.safeParse(base).success).toBe(false);
    expect(
      VehiclePlannerHistorySchema.safeParse({ ...base, unassign: { allowed: true, blockedBy: 'pending' } }).success,
    ).toBe(false);
  });
});

// ─── 2026-11-17 — «Zrezygnuj z ciągnika» (docs/29 §13) ───────

describe('CreatePlannerResignationSchema (POST /vehicles/:id/planner-resignation)', () => {
  it('trims the reason; 3 and 500 characters after trimming pass', () => {
    expect(CreatePlannerResignationSchema.parse({ reason: '  Zmieniam zespół  ' })).toEqual({ reason: 'Zmieniam zespół' });
    expect(CreatePlannerResignationSchema.parse({ reason: ' abc ' }).reason).toBe('abc');
    expect(CreatePlannerResignationSchema.parse({ reason: 'x'.repeat(500) }).reason).toHaveLength(500);
  });

  it.each(['', ' \t\n ', 'ab', '  ab  ', 'x'.repeat(501)])(
    'reason %j → business issue PLANNER_TRANSFER_REASON_INVALID (422 through the pipe)',
    (reason) => {
      const r = CreatePlannerResignationSchema.safeParse({ reason });
      expect(r.success).toBe(false);
      if (!r.success) expect(codes(r.error.issues)).toEqual([PLANNER_TRANSFER_REASON_INVALID]);
    },
  );

  it('is strict — no target, no planista id (nobody files on his behalf)', () => {
    expect(CreatePlannerResignationSchema.safeParse({ reason: 'Powód', toPlannerId: UUID }).success).toBe(false);
    expect(CreatePlannerResignationSchema.safeParse({ reason: 'Powód', plannerId: UUID }).success).toBe(false);
    expect(CreatePlannerResignationSchema.safeParse({}).success).toBe(false);
  });

  it('has its own 403 code', () => {
    expect(PLANNER_RESIGNATION_FORBIDDEN).toBe('PLANNER_RESIGNATION_FORBIDDEN');
  });
});

describe('PlannerTransferDtoSchema — kind, no target, approveBlockedBy, cancelCause (2026-11-17)', () => {
  const AT = '2026-11-17T10:00:00.000Z';
  const person = { id: UUID, login: 'p', name: null, role: 'planista' as const, lider: false };
  const resignation = {
    id: UUID,
    status: 'pending' as const,
    kind: 'resignation' as const,
    vehicle: { id: UUID, plateNumber: 'WGM1234', sideNumber: null, active: true, carrier: null, dispatchTeam: null },
    fromPlanner: { ...person, leader: null },
    toPlanner: null,
    requestedBy: person,
    decidedBy: null,
    reason: 'Przechodzę do eksportu',
    decisionComment: null,
    decidedAt: null,
    createdAt: AT,
    updatedAt: AT,
    viewerCanDecide: false,
    viewerBlockedReason: null,
    viewerCanCancel: true,
    approveBlockedBy: 'active_trip' as const,
    cancelCause: null,
  };

  it('mirrors the Prisma enum PlannerTransferKind', () => {
    expect(PlannerTransferKindSchema.options).toEqual(['transfer', 'resignation']);
  });

  it('a resignation without a target parses', () => {
    expect(PlannerTransferDtoSchema.parse(resignation)).toEqual(resignation);
  });

  it('kind, approveBlockedBy and cancelCause are required (null, not absent)', () => {
    for (const key of ['kind', 'approveBlockedBy', 'cancelCause'] as const) {
      const { [key]: _omit, ...rest } = resignation;
      expect(PlannerTransferDtoSchema.safeParse(rest).success).toBe(false);
    }
  });

  it('cancelCause knows author | unassign | deactivation', () => {
    expect(PlannerResignationCancelCauseSchema.options).toEqual(['author', 'unassign', 'deactivation']);
    const cancelled = { ...resignation, status: 'cancelled' as const, decidedAt: AT, approveBlockedBy: null };
    for (const cause of PlannerResignationCancelCauseSchema.options) {
      expect(PlannerTransferDtoSchema.parse({ ...cancelled, cancelCause: cause }).cancelCause).toBe(cause);
    }
    expect(PlannerTransferDtoSchema.safeParse({ ...cancelled, cancelCause: 'system' }).success).toBe(false);
  });
});

describe('PlannerAssignmentDtoSchema — a row closed by an approved resignation', () => {
  const person = { id: UUID, login: 'p', name: null, role: 'planista' as const, lider: true };
  it('closeSource resignation with the request as closeTransfer', () => {
    const row = {
      id: UUID,
      planner: { ...person, lider: false },
      validFrom: '2026-10-04T09:12:00.000Z',
      validTo: '2026-11-17T10:00:00.000Z',
      source: 'create' as const,
      actor: null,
      transfer: null,
      closeSource: 'resignation' as const,
      closedBy: person,
      closeReason: 'Przechodzę do eksportu',
      closeTransfer: {
        id: UUID,
        requestedBy: { ...person, lider: false },
        decidedBy: person,
        reason: 'Przechodzę do eksportu',
        decisionComment: null,
        decidedAt: '2026-11-17T10:00:00.000Z',
        createdAt: '2026-11-16T08:00:00.000Z',
      },
    };
    expect(PlannerAssignmentDtoSchema.parse(row)).toEqual(row);
    const { closeTransfer: _t, ...noRequest } = row;
    expect(PlannerAssignmentDtoSchema.safeParse(noRequest).success).toBe(false);
  });
});

describe('VehiclePlannerHistorySchema — the `resign` block (2026-11-17)', () => {
  const base = {
    vehicleId: UUID,
    currentPlannerId: UUID,
    assignments: [],
    transfers: [],
    unassign: { allowed: false, blockedBy: null },
  };

  it.each([
    { allowed: true, blockedBy: null, activeTrip: false },
    { allowed: true, blockedBy: null, activeTrip: true },
    { allowed: false, blockedBy: 'pending_request', activeTrip: false },
    { allowed: false, blockedBy: 'vehicle_inactive', activeTrip: false },
    { allowed: false, blockedBy: null, activeTrip: false },
  ])('parses %j', (resign) => {
    expect(VehiclePlannerHistorySchema.parse({ ...base, resign }).resign).toEqual(resign);
  });

  it('is required; blockedBy knows only the two filing refusals', () => {
    expect(VehiclePlannerHistorySchema.safeParse(base).success).toBe(false);
    expect(PlannerResignBlockerSchema.options).toEqual(['vehicle_inactive', 'pending_request']);
    expect(
      VehiclePlannerHistorySchema.safeParse({ ...base, resign: { allowed: true, blockedBy: 'active_trip', activeTrip: true } })
        .success,
    ).toBe(false);
  });
});

describe('CreatePlannerTransferSchema', () => {
  it('trims the reason and accepts 3..500 chars', () => {
    const r = CreatePlannerTransferSchema.safeParse({ toPlannerId: UUID, reason: '  Zmiana  ' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.reason).toBe('Zmiana');
  });

  it.each(['', '   ', 'ab', 'x'.repeat(501)])(
    'reason %j → business issue PLANNER_TRANSFER_REASON_INVALID',
    (reason) => {
      const r = CreatePlannerTransferSchema.safeParse({ toPlannerId: UUID, reason });
      expect(r.success).toBe(false);
      if (!r.success) expect(codes(r.error.issues)).toEqual([PLANNER_TRANSFER_REASON_INVALID]);
    },
  );

  it('a missing target is a shape error (400), not a business one', () => {
    const r = CreatePlannerTransferSchema.safeParse({ reason: 'Powód' });
    expect(r.success).toBe(false);
    if (!r.success) expect(codes(r.error.issues)).toContain('invalid_type');
  });

  it('is strict', () => {
    expect(
      CreatePlannerTransferSchema.safeParse({ toPlannerId: UUID, reason: 'Powód', fromPlannerId: UUID })
        .success,
    ).toBe(false);
  });
});

describe('Reject / Approve bodies', () => {
  it('reject requires a reason (U3)', () => {
    const r = RejectPlannerTransferSchema.safeParse({ reason: ' ' });
    expect(r.success).toBe(false);
    if (!r.success) expect(codes(r.error.issues)).toEqual([PLANNER_TRANSFER_REASON_INVALID]);
    expect(RejectPlannerTransferSchema.parse({ reason: ' Nie teraz ' })).toEqual({ reason: 'Nie teraz' });
  });

  it('approve comment is optional; blank means none', () => {
    expect(ApprovePlannerTransferSchema.parse({})).toEqual({ comment: undefined });
    expect(ApprovePlannerTransferSchema.parse({ comment: '   ' })).toEqual({ comment: undefined });
    expect(ApprovePlannerTransferSchema.parse({ comment: ' OK ' })).toEqual({ comment: 'OK' });
  });
});

describe('PlannerTransferListQuerySchema', () => {
  it('requires the scope and defaults status=pending, limit=50', () => {
    expect(PlannerTransferListQuerySchema.safeParse({}).success).toBe(false);
    expect(PlannerTransferListQuerySchema.parse({ scope: 'decide' })).toEqual({
      scope: 'decide',
      status: 'pending',
      limit: 50,
    });
  });

  it('accepts the `decided` bucket and a terminal status', () => {
    expect(PlannerTransferListQuerySchema.parse({ scope: 'mine', status: 'decided' }).status).toBe('decided');
    expect(PlannerTransferListQuerySchema.parse({ scope: 'mine', status: 'rejected' }).status).toBe('rejected');
  });
});

describe('users — liderId (docs/29 U9)', () => {
  const base = { login: 'nowy', email: 'nowy@example.com', name: 'Nowy' };

  it('create: a leader link on a non-planista is a business issue', () => {
    const r = CreateUserRequestSchema.safeParse({ ...base, role: 'opiekun', liderId: UUID });
    expect(r.success).toBe(false);
    if (!r.success) expect(codes(r.error.issues)).toEqual([USER_LIDER_ID_INVALID]);
  });

  it('create: accepted on a planista; "" / null read as "none"', () => {
    expect(CreateUserRequestSchema.safeParse({ ...base, role: 'planista', liderId: UUID }).success).toBe(true);
    expect(CreateUserRequestSchema.parse({ ...base, role: 'planista', liderId: '' }).liderId).toBeNull();
  });

  it('update: "" clears (null), omitted leaves alone, liderEmail is gone', () => {
    expect(UpdateUserSchema.parse({ liderId: '' })).toEqual({ liderId: null });
    expect(UpdateUserSchema.parse({})).toEqual({});
    expect(UpdateUserSchema.safeParse({ liderEmail: 'a@b.pl' }).success).toBe(false);
  });

  it('filters: ?liderId=<uuid>', () => {
    expect(UserFiltersSchema.parse({ liderId: UUID }).liderId).toBe(UUID);
  });
});
