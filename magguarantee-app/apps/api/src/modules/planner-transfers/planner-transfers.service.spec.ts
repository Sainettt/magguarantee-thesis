// docs/29 §3.5 — the planner transfer workflow over an in-memory world.
//
// The fakes below keep ONE shared state (users, vehicles, requests, journal,
// trips) so a test can file → decide → look at every table afterwards, and
// then read the trips through the real `DelegationsService` scope to prove
// the before/after visibility of the old and the new planista (R5/R6).

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { DelegationStatus, Role } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type {
  DelegationListFilters,
  DelegationRow,
  DelegationsRepository,
} from '../delegations/delegations.repository';
import { DelegationsService } from '../delegations/delegations.service';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { TeamsRepository } from '../teams/teams.repository';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { UserRow, UsersRepository } from '../users/users.repository';
import type { VehicleDelegationStatusRepository } from '../vehicles/vehicle-delegation-status.repository';
import type {
  PlannerAssignmentRow,
  VehiclePlannerAssignmentsRepository,
} from '../vehicles/vehicle-planner-assignments.repository';
import type {
  ClosePlannerTransferData,
  PlannerTransferListFilters,
  PlannerTransferPersonRow,
  PlannerTransferRow,
  VehiclePlannerTransfersRepository,
} from '../vehicles/vehicle-planner-transfers.repository';
import type { VehicleRow, VehiclesRepository } from '../vehicles/vehicles.repository';
import { PlannerTransfersService } from './planner-transfers.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

// ─── the world ───────────────────────────────────────────────

interface Person {
  id: string;
  role: Role;
  lider: boolean;
  active: boolean;
  liderId: string | null;
}

interface StoredTransfer {
  id: string;
  vehicleId: string;
  /** 2026-11-17 — `resignation` ⇔ `toPlannerId` null (CHECK kind_target). */
  kind: PlannerTransferRow['kind'];
  fromPlannerId: string;
  toPlannerId: string | null;
  requestedById: string;
  status: PlannerTransferRow['status'];
  reason: string;
  decisionComment: string | null;
  decidedById: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

interface StoredAssignment {
  id: string;
  vehicleId: string;
  plannerId: string;
  validFrom: Date;
  validTo: Date | null;
  source: PlannerAssignmentRow['source'];
  transferId: string | null;
  actorId: string | null;
  /** Stage B — set only on a row closed by removing the planista. */
  endedById?: string | null;
  endReason?: string | null;
  /** 2026-11-17 — the approved resignation that closed the row. */
  endTransferId?: string | null;
}

interface Trip {
  id: string;
  vehicleId: string;
  plannerId: string | null;
  status: DelegationStatus;
}

interface StoredTeam {
  id: string;
  name: string;
  active: boolean;
}

interface World {
  people: Map<string, Person>;
  vehicle: {
    id: string;
    active: boolean;
    plannerId: string | null;
    opiekunId: string;
    /** T2 — the vehicle's team (`Vehicle.dispatchTeamId`). */
    dispatchTeamId: string | null;
  };
  /** T2 — teams by id. */
  teams: Map<string, StoredTeam>;
  /** T2 — `team_members` kind=planista: userId → teamId. */
  plannerTeam: Map<string, string>;
  transfers: StoredTransfer[];
  assignments: StoredAssignment[];
  trips: Trip[];
  locks: string[];
  /** Force the next `closeIfPending` to lose a race (0 rows). */
  loseNextClose: boolean;
  /** Stage B — force the next conditional `unassignPlanner` to match nothing. */
  loseNextUnassign?: boolean;
  /** Stage B — runs when the vehicle row is locked (a write that committed just before). */
  onLock?: () => void;
}

// People of the story:
//   p-old  — current planista of v-1, led by lider-a
//   p-new  — target planista, led by lider-b
//   lider-a / lider-b — planisci with the lider flag
//   p-plain — a planista without the flag and without a leader
//   op-1  — opiekun of the vehicle's carrier;  op-2 — another opiekun
//   admin / admin-2 — two admins (an admin may file since 2026-10-23, and his
//   own request needs ANOTHER decider — R4)
function makeWorld(): World {
  const people = new Map<string, Person>();
  const add = (p: Person): void => {
    people.set(p.id, p);
  };
  add({ id: 'admin', role: 'admin', lider: false, active: true, liderId: null });
  add({ id: 'admin-2', role: 'admin', lider: false, active: true, liderId: null });
  add({ id: 'op-1', role: 'opiekun', lider: false, active: true, liderId: null });
  add({ id: 'op-2', role: 'opiekun', lider: false, active: true, liderId: null });
  add({ id: 'lider-a', role: 'planista', lider: true, active: true, liderId: null });
  add({ id: 'lider-b', role: 'planista', lider: true, active: true, liderId: null });
  add({ id: 'p-old', role: 'planista', lider: false, active: true, liderId: 'lider-a' });
  add({ id: 'p-new', role: 'planista', lider: false, active: true, liderId: 'lider-b' });
  add({ id: 'p-plain', role: 'planista', lider: false, active: true, liderId: null });
  // T2 — p-old is in team-a with his vehicle; p-new has no team unless a test
  // puts him in one; team-dead is inactive.
  const teams = new Map<string, StoredTeam>([
    ['team-a', { id: 'team-a', name: '1.2.3', active: true }],
    ['team-b', { id: 'team-b', name: '1.2.5', active: true }],
    ['team-dead', { id: 'team-dead', name: '9.9.9', active: false }],
  ]);
  return {
    people,
    vehicle: { id: 'v-1', active: true, plannerId: 'p-old', opiekunId: 'op-1', dispatchTeamId: 'team-a' },
    teams,
    plannerTeam: new Map([['p-old', 'team-a']]),
    transfers: [],
    assignments: [
      {
        id: 'a-0',
        vehicleId: 'v-1',
        plannerId: 'p-old',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        source: 'backfill',
        transferId: null,
        actorId: null,
      },
    ],
    trips: [
      { id: 't-zgl', vehicleId: 'v-1', plannerId: 'p-old', status: 'zgloszony' },
      { id: 't-got', vehicleId: 'v-1', plannerId: 'p-old', status: 'gotowy' },
      { id: 't-wtr', vehicleId: 'v-1', plannerId: 'p-old', status: 'w_trasie' },
      { id: 't-zje', vehicleId: 'v-1', plannerId: 'p-old', status: 'zjechal' },
      { id: 't-anu', vehicleId: 'v-1', plannerId: 'p-old', status: 'anulowany' },
    ],
    locks: [],
    loseNextClose: false,
  };
}

function personRow(w: World, id: string): PlannerTransferPersonRow {
  const p = w.people.get(id)!;
  return { id, login: id, name: id.toUpperCase(), role: p.role, lider: p.lider };
}

/** The planista's team row (active or not), like `TeamsRepository.findPlannerTeam`. */
function plannerTeamOf(w: World, userId: string): StoredTeam | null {
  const teamId = w.plannerTeam.get(userId);
  return teamId ? (w.teams.get(teamId) ?? null) : null;
}

function teamRef(w: World, teamId: string | null): { id: string; name: string } | null {
  const t = teamId ? w.teams.get(teamId) : undefined;
  return t ? { id: t.id, name: t.name } : null;
}

function transferRow(w: World, t: StoredTransfer): PlannerTransferRow {
  const from = w.people.get(t.fromPlannerId)!;
  // Like the repository: the target's team only when ACTIVE; no target for a resignation.
  const targetTeam = t.toPlannerId ? plannerTeamOf(w, t.toPlannerId) : null;
  return {
    ...t,
    updatedAt: t.decidedAt ?? t.createdAt,
    vehicle: {
      id: w.vehicle.id,
      plateNumber: 'WA0001',
      sideNumber: '117',
      active: w.vehicle.active,
      carrierId: 'c-1',
      carrier: { id: 'c-1', login: 'pwz', name: 'Pwz' },
      dispatchTeam: teamRef(w, w.vehicle.dispatchTeamId),
    },
    fromPlanner: {
      ...personRow(w, t.fromPlannerId),
      liderId: from.liderId,
      leader: from.liderId ? { id: from.liderId, login: from.liderId, name: null } : null,
    },
    toPlanner: t.toPlannerId
      ? {
          ...personRow(w, t.toPlannerId),
          team: targetTeam?.active ? { id: targetTeam.id, name: targetTeam.name } : null,
        }
      : null,
    requestedBy: personRow(w, t.requestedById),
    decidedBy: t.decidedById ? personRow(w, t.decidedById) : null,
  };
}

function vehicleRow(w: World): VehicleRow {
  const team = teamRef(w, w.vehicle.dispatchTeamId);
  const plannerId = w.vehicle.plannerId;
  return {
    id: w.vehicle.id,
    carrierId: 'c-1',
    plateNumber: 'WA0001',
    active: w.vehicle.active,
    plannerId,
    planner: plannerId ? { id: plannerId, login: plannerId, name: plannerId.toUpperCase(), team: null } : null,
    dispatchTeamId: w.vehicle.dispatchTeamId,
    dispatchTeam: team ? { ...team, active: true, dispatchers: [] } : null,
    opiekun: { id: w.vehicle.opiekunId, login: 'op', name: 'Op' },
  } as VehicleRow;
}

let seq = 0;

/** The INSERT of a pending request, either kind — with the partial unique index. */
function insertPending(
  w: World,
  data: Omit<StoredTransfer, 'id' | 'status' | 'decisionComment' | 'decidedById' | 'decidedAt' | 'createdAt'>,
): PlannerTransferRow {
  // The partial unique index: one pending per vehicle, of either kind.
  if (w.transfers.some((x) => x.vehicleId === data.vehicleId && x.status === 'pending')) {
    throw Object.assign(new Error('P2002'), { code: 'P2002' });
  }
  seq += 1;
  const t: StoredTransfer = {
    ...data,
    id: `tr-${seq}`,
    status: 'pending',
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    createdAt: new Date(Date.UTC(2026, 8, 1, 0, seq)),
  };
  w.transfers.push(t);
  return transferRow(w, t);
}

/** A stored request as the journal include reads it (`transfer` / `endTransfer`). */
function requestOf(w: World, id: string | null | undefined): PlannerAssignmentRow['transfer'] {
  const t = id ? w.transfers.find((x) => x.id === id) : undefined;
  if (!t) return null;
  return {
    id: t.id,
    reason: t.reason,
    decisionComment: t.decisionComment,
    decidedAt: t.decidedAt,
    createdAt: t.createdAt,
    requestedBy: personRow(w, t.requestedById),
    decidedBy: t.decidedById ? personRow(w, t.decidedById) : null,
  };
}

function makeService(w: World): PlannerTransfersService {
  const transfers = {
    findById: jest.fn(async (id: string) => {
      const t = w.transfers.find((x) => x.id === id);
      return t ? transferRow(w, t) : null;
    }),
    findPendingByVehicle: jest.fn(async (vehicleId: string) => {
      const t = w.transfers.find((x) => x.vehicleId === vehicleId && x.status === 'pending');
      return t ? transferRow(w, t) : null;
    }),
    create: jest.fn(async (data: Omit<StoredTransfer, 'id' | 'kind' | 'status' | 'decisionComment' | 'decidedById' | 'decidedAt' | 'createdAt'>) =>
      insertPending(w, { ...data, kind: 'transfer' }),
    ),
    // 2026-11-17 — no target, the author is the planista himself (the CHECKs).
    createResignation: jest.fn(async (d: { vehicleId: string; plannerId: string; reason: string }) =>
      insertPending(w, {
        vehicleId: d.vehicleId,
        kind: 'resignation',
        fromPlannerId: d.plannerId,
        toPlannerId: null,
        requestedById: d.plannerId,
        reason: d.reason,
      }),
    ),
    list: jest.fn(async (f: PlannerTransferListFilters) =>
      w.transfers
        .filter((t) => f.statuses.includes(t.status))
        .filter((t) => !f.requestedById || t.requestedById === f.requestedById)
        .filter(
          (t) =>
            !f.fromPlannerLiderId ||
            w.people.get(t.fromPlannerId)?.liderId === f.fromPlannerLiderId,
        )
        .map((t) => transferRow(w, t)),
    ),
    listByVehicle: jest.fn(async (vehicleId: string) =>
      w.transfers.filter((t) => t.vehicleId === vehicleId).map((t) => transferRow(w, t)),
    ),
    closeIfPending: jest.fn(
      async (id: string, data: ClosePlannerTransferData, onlyRequestedById?: string) => {
        if (w.loseNextClose) {
          w.loseNextClose = false;
          return 0;
        }
        const t = w.transfers.find(
          (x) =>
            x.id === id &&
            x.status === 'pending' &&
            (!onlyRequestedById || x.requestedById === onlyRequestedById),
        );
        if (!t) return 0;
        Object.assign(t, data);
        return 1;
      },
    ),
    // docs/29 U6 — the system cancel (deactivation, stage-B removal).
    cancelPendingForVehicle: jest.fn(async (vehicleId: string, actorId: string | null, at: Date) => {
      const pending = w.transfers.filter((x) => x.vehicleId === vehicleId && x.status === 'pending');
      for (const t of pending) {
        Object.assign(t, { status: 'cancelled', decidedAt: at, decidedById: actorId, decisionComment: null });
      }
      return pending.length;
    }),
  } as unknown as VehiclePlannerTransfersRepository;

  const assignments = {
    listByVehicle: jest.fn(async (vehicleId: string) =>
      w.assignments
        .filter((a) => a.vehicleId === vehicleId)
        .map(
          (a): PlannerAssignmentRow => ({
            ...a,
            endedById: a.endedById ?? null,
            endReason: a.endReason ?? null,
            endTransferId: a.endTransferId ?? null,
            planner: personRow(w, a.plannerId),
            actor: a.actorId ? personRow(w, a.actorId) : null,
            endedBy: a.endedById ? personRow(w, a.endedById) : null,
            transfer: null,
            endTransfer: requestOf(w, a.endTransferId),
          }),
        ),
    ),
    // 2026-11-17 — direct removals (endReason, no endTransferId) at exact instants.
    directRemovalMoments: jest.fn(async (moments: readonly { vehicleId: string; at: Date }[]) => {
      const out = new Set<string>();
      for (const a of w.assignments) {
        if (!a.validTo || !a.endReason || a.endTransferId) continue;
        const at = a.validTo;
        if (moments.some((m) => m.vehicleId === a.vehicleId && m.at.getTime() === at.getTime())) {
          out.add(`${a.vehicleId}|${at.toISOString()}`);
        }
      }
      return out;
    }),
    closeOpen: jest.fn(async (vehicleId: string, at: Date) => {
      const open = w.assignments.filter((a) => a.vehicleId === vehicleId && a.validTo === null);
      for (const a of open) a.validTo = at;
      return open.length;
    }),
    closeOpenByRemoval: jest.fn(
      async (
        vehicleId: string,
        d: { at: Date; endedById: string; endReason: string; endTransferId?: string },
      ) => {
        const open = w.assignments.filter((a) => a.vehicleId === vehicleId && a.validTo === null);
        for (const a of open) {
          Object.assign(a, {
            validTo: d.at,
            endedById: d.endedById,
            endReason: d.endReason,
            endTransferId: d.endTransferId ?? null,
          });
        }
        return open.length;
      },
    ),
    openFromTransfer: jest.fn(
      async (d: { vehicleId: string; plannerId: string; validFrom: Date; transferId: string; actorId: string }) => {
        w.assignments.push({ ...d, id: `a-${w.assignments.length}`, validTo: null, source: 'transfer' });
      },
    ),
  } as unknown as VehiclePlannerAssignmentsRepository;

  const vehicles = {
    findById: jest.fn(async (id: string) => (id === w.vehicle.id ? vehicleRow(w) : null)),
    lockForUpdate: jest.fn(async (id: string) => {
      w.locks.push(id);
      w.onLock?.();
      return true;
    }),
    setPlanner: jest.fn(async (_id: string, plannerId: string) => {
      w.vehicle.plannerId = plannerId;
    }),
    // Stage B — the conditional `plannerId = NULL`; the team is not touched.
    unassignPlanner: jest.fn(async (id: string, expected: string) => {
      if (w.loseNextUnassign) {
        w.loseNextUnassign = false;
        return false;
      }
      if (id !== w.vehicle.id || w.vehicle.plannerId !== expected) return false;
      w.vehicle.plannerId = null;
      return true;
    }),
    setDispatchTeam: jest.fn(async (_id: string, teamId: string) => {
      w.vehicle.dispatchTeamId = teamId;
    }),
  } as unknown as VehiclesRepository;

  const teams = {
    findPlannerTeam: jest.fn(async (userId: string) => {
      const t = plannerTeamOf(w, userId);
      return t ? { ...t } : null;
    }),
  } as unknown as TeamsRepository;

  const users = {
    findById: jest.fn(async (id: string) => {
      const p = w.people.get(id);
      return p ? ({ ...p, login: id, name: id } as unknown as UserRow) : null;
    }),
  } as unknown as UsersRepository;

  const delegations = {
    reassignPlannerSnapshot: jest.fn(
      async (a: { vehicleId: string; fromPlannerId: string; toPlannerId: string; statuses: readonly DelegationStatus[] }) => {
        let n = 0;
        for (const t of w.trips) {
          if (t.vehicleId === a.vehicleId && t.plannerId === a.fromPlannerId && a.statuses.includes(t.status)) {
            t.plannerId = a.toPlannerId;
            n += 1;
          }
        }
        return n;
      },
    ),
  } as unknown as DelegationsRepository;

  // Stage B — the canonical unfinished set (zgloszony / gotowy / w_trasie).
  const unfinished: readonly DelegationStatus[] = ['zgloszony', 'gotowy', 'w_trasie'];
  const delegationStatus = {
    vehicleIdsWithActiveDelegation: jest.fn(async (ids: readonly string[]) =>
      new Set(
        w.trips.filter((t) => ids.includes(t.vehicleId) && unfinished.includes(t.status)).map((t) => t.vehicleId),
      ),
    ),
  } as unknown as VehicleDelegationStatusRepository;

  return new PlannerTransfersService(
    transfers,
    assignments,
    vehicles,
    users,
    delegations,
    teams,
    delegationStatus,
  );
}

function as(w: World, id: string): AuthUser {
  const p = w.people.get(id)!;
  return makeAuthUser(p.role, {
    sub: id,
    login: id,
    email: `${id}@example.com`,
    name: id,
    lider: p.lider,
    mustChangePassword: false,
  });
}

/** Runs a mutation inside an audit context (what the interceptor does). */
async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: { userId: 'x', userRole: 'admin' }, ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

/** Files the standard request p-old → p-new by the opiekun; returns its id. */
async function fileStandard(w: World, svc: PlannerTransfersService): Promise<string> {
  const out = await svc.request(as(w, 'op-1'), 'v-1', {
    toPlannerId: 'p-new',
    reason: 'Planista przechodzi do eksportu',
  });
  return out.id;
}

/** Files a request by `admin` (U1 reversed 2026-10-23); returns its id. */
async function fileByAdmin(
  w: World,
  svc: PlannerTransfersService,
  toPlannerId = 'p-new',
): Promise<string> {
  const out = await svc.request(as(w, 'admin'), 'v-1', {
    toPlannerId,
    reason: 'Opiekun na urlopie, planista odchodzi',
  });
  return out.id;
}

function codeOf(err: unknown): string | undefined {
  const body = (err as { getResponse?: () => unknown }).getResponse?.() as
    | { extensions?: { code?: string } }
    | undefined;
  return body?.extensions?.code;
}

async function expectRejection(
  p: Promise<unknown>,
  type: typeof ForbiddenException | typeof ConflictException | typeof UnprocessableEntityException,
  code?: string,
): Promise<void> {
  try {
    await p;
    throw new Error('expected a rejection');
  } catch (err) {
    expect(err).toBeInstanceOf(type);
    if (code) expect(codeOf(err)).toBe(code);
  }
}

// ─── filing ──────────────────────────────────────────────────

describe('PlannerTransfersService.request — who may file (R2, U1, U2, U4)', () => {
  it('the opiekun of the carrier files a pending request p-old → p-new', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const { result, store } = await audited(() =>
      svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'p-new', reason: 'Zmiana regionu' }),
    );
    expect(result).toMatchObject({
      status: 'pending',
      fromPlanner: { id: 'p-old', leader: { id: 'lider-a' } },
      toPlanner: { id: 'p-new' },
      requestedBy: { id: 'op-1', role: 'opiekun' },
      viewerCanCancel: true,
      viewerCanDecide: false,
    });
    expect(store.metadata).toMatchObject({ vehicleId: 'v-1', toPlannerId: 'p-new' });
    // Filing changes nothing else.
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it('the CURRENT planista may file for his own vehicle', async () => {
    const w = makeWorld();
    const out = await makeService(w).request(as(w, 'p-old'), 'v-1', {
      toPlannerId: 'p-new',
      reason: 'Za dużo aut',
    });
    expect(out.requestedBy.id).toBe('p-old');
  });

  it('an admin files for ANY vehicle — neither its opiekun nor its planista (U1 reversed 2026-10-23)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const { result, store } = await audited(() =>
      svc.request(as(w, 'admin'), 'v-1', { toPlannerId: 'p-new', reason: 'Opiekun na urlopie' }),
    );
    expect(result).toMatchObject({
      status: 'pending',
      fromPlanner: { id: 'p-old', leader: { id: 'lider-a' } },
      toPlanner: { id: 'p-new' },
      requestedBy: { id: 'admin', role: 'admin' },
      // He is the author: he may withdraw it, never decide it (R4).
      viewerCanCancel: true,
      viewerCanDecide: false,
      viewerBlockedReason: 'requester',
    });
    expect(store.metadata).toMatchObject({
      vehicleId: 'v-1',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-new',
      requestedByRole: 'admin',
    });
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it.each<[string, (w: World) => void, string, string]>([
    ['a switched-off vehicle', (w) => (w.vehicle.active = false), 'p-new', 'PLANNER_TRANSFER_VEHICLE_INACTIVE'],
    ['a vehicle without a planista', (w) => (w.vehicle.plannerId = null), 'p-new', 'PLANNER_TRANSFER_NO_CURRENT_PLANNER'],
    ['target = the current planista', () => undefined, 'p-old', 'PLANNER_TRANSFER_TARGET_INVALID'],
    ['target = an inactive planista', (w) => (w.people.get('p-new')!.active = false), 'p-new', 'PLANNER_TRANSFER_TARGET_INVALID'],
    ['target = a non-planista', () => undefined, 'op-1', 'PLANNER_TRANSFER_TARGET_INVALID'],
  ])('an admin is held to the same 422 rules: %s', async (_l, mutate, target, code) => {
    const w = makeWorld();
    mutate(w);
    await expectRejection(
      makeService(w).request(as(w, 'admin'), 'v-1', { toPlannerId: target, reason: 'Powód' }),
      UnprocessableEntityException,
      code,
    );
    expect(w.transfers).toHaveLength(0);
  });

  it('an admin gets 409 PLANNER_TRANSFER_ALREADY_PENDING like anyone else (U4)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    await expectRejection(
      svc.request(as(w, 'admin'), 'v-1', { toPlannerId: 'p-plain', reason: 'Inny powód' }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );
  });

  it.each([
    ['an opiekun of ANOTHER carrier', 'op-2'],
    ['a planista who is not the current one', 'p-new'],
    ['the lider of the current planista', 'lider-a'],
  ])('%s is refused with 403 PLANNER_TRANSFER_REQUEST_FORBIDDEN', async (_l, who) => {
    const w = makeWorld();
    await expectRejection(
      makeService(w).request(as(w, who), 'v-1', { toPlannerId: 'p-plain', reason: 'Powód' }),
      ForbiddenException,
      'PLANNER_TRANSFER_REQUEST_FORBIDDEN',
    );
    expect(w.transfers).toHaveLength(0);
  });

  it('a second pending request for the vehicle is 409 PLANNER_TRANSFER_ALREADY_PENDING', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    await expectRejection(
      svc.request(as(w, 'p-old'), 'v-1', { toPlannerId: 'p-plain', reason: 'Inny powód' }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );
  });

  it('a concurrent filing that loses at the unique index is 409 too (P2002)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    // Simulate the race: the pre-check sees nothing, the insert collides.
    w.transfers.push({
      id: 'tr-race',
      vehicleId: 'v-1',
      kind: 'transfer',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-plain',
      requestedById: 'p-old',
      status: 'pending',
      reason: 'x',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      createdAt: new Date(),
    });
    const repo = (svc as unknown as { transfers: { findPendingByVehicle: jest.Mock } }).transfers;
    repo.findPendingByVehicle.mockResolvedValueOnce(null);
    await expectRejection(
      svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'p-new', reason: 'Powód' }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );
  });

  it('a switched-off vehicle is 422 PLANNER_TRANSFER_VEHICLE_INACTIVE', async () => {
    const w = makeWorld();
    w.vehicle.active = false;
    await expectRejection(
      makeService(w).request(as(w, 'op-1'), 'v-1', { toPlannerId: 'p-new', reason: 'Powód' }),
      UnprocessableEntityException,
      'PLANNER_TRANSFER_VEHICLE_INACTIVE',
    );
  });

  it.each([
    ['the current planista himself', 'p-old', undefined],
    ['an inactive planista', 'p-new', (w: World) => (w.people.get('p-new')!.active = false)],
    ['a non-planista', 'op-2', undefined],
    ['an unknown user', 'nobody', undefined],
  ])('target = %s → 422 PLANNER_TRANSFER_TARGET_INVALID', async (_l, target, mutate) => {
    const w = makeWorld();
    mutate?.(w);
    await expectRejection(
      makeService(w).request(as(w, 'op-1'), 'v-1', { toPlannerId: target, reason: 'Powód' }),
      UnprocessableEntityException,
      'PLANNER_TRANSFER_TARGET_INVALID',
    );
  });
});

// ─── the decision matrix (R3, R4, U10) ───────────────────────

describe('PlannerTransfersService — decision matrix', () => {
  it.each([
    ['admin', 'admin'],
    ['the lider of fromPlanner', 'lider-a'],
  ])('%s may approve', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const out = await svc.approve(as(w, who), id, {});
    expect(out.status).toBe('approved');
    expect(out.decidedBy?.id).toBe(who);
  });

  it.each([
    ['the lider of the TARGET planista', 'lider-b'],
    ['a plain planista (the current one, no flag)', 'p-old'],
    ['a planista without any link', 'p-plain'],
  ])('%s is 403 PLANNER_TRANSFER_NOT_DECIDER', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await expectRejection(svc.approve(as(w, who), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
    await expectRejection(
      svc.reject(as(w, who), id, { reason: 'Nie' }),
      ForbiddenException,
      'PLANNER_TRANSFER_NOT_DECIDER',
    );
    expect(w.transfers[0]?.status).toBe('pending');
  });

  it('another lider (leads nobody involved) is 403', async () => {
    const w = makeWorld();
    w.people.set('lider-c', { id: 'lider-c', role: 'planista', lider: true, active: true, liderId: null });
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await expectRejection(svc.approve(as(w, 'lider-c'), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
  });

  it('a lider whose flag was REMOVED is 403 even though the link stays (U10)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.people.get('lider-a')!.lider = false; // p-old.liderId still points at lider-a
    await expectRejection(svc.approve(as(w, 'lider-a'), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
  });

  it('the lider who would RECEIVE the vehicle is 403 PLANNER_TRANSFER_DECIDER_IS_TARGET (R4)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const out = await svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'lider-a', reason: 'Do lidera' });
    await expectRejection(
      svc.approve(as(w, 'lider-a'), out.id, {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_TARGET',
    );
    // …and only an admin can decide it.
    await expect(svc.approve(as(w, 'admin'), out.id, {})).resolves.toMatchObject({ status: 'approved' });
  });

  it('the lider who FILED the request is 403 PLANNER_TRANSFER_DECIDER_IS_REQUESTER (R4)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    // Filed when lider-a still had another role — not reachable through
    // `request()` today, the rule must still hold on the row.
    w.transfers.push({
      id: 'tr-self',
      vehicleId: 'v-1',
      kind: 'transfer',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-new',
      requestedById: 'lider-a',
      status: 'pending',
      reason: 'Mój wniosek',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      createdAt: new Date(),
    });
    await expectRejection(
      svc.approve(as(w, 'lider-a'), 'tr-self', {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_REQUESTER',
    );
  });

  it('a planista with no leader: only an admin decides (R4)', async () => {
    const w = makeWorld();
    w.vehicle.plannerId = 'p-plain';
    const svc = makeService(w);
    const out = await svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'p-new', reason: 'Powód' });
    expect(out.fromPlanner.leader).toBeNull();
    await expectRejection(svc.approve(as(w, 'lider-a'), out.id, {}), ForbiddenException);
    await expect(svc.approve(as(w, 'admin'), out.id, {})).resolves.toMatchObject({ status: 'approved' });
  });
});

// ─── an admin-filed request (R4 stays absolute, U1 reversed) ─

describe('PlannerTransfersService — decision matrix of an ADMIN-filed request', () => {
  it('the authoring admin is 403 PLANNER_TRANSFER_DECIDER_IS_REQUESTER on approve and reject', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    await expectRejection(
      svc.approve(as(w, 'admin'), id, {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_REQUESTER',
    );
    await expectRejection(
      svc.reject(as(w, 'admin'), id, { reason: 'Jednak nie' }),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_REQUESTER',
    );
    expect(w.transfers[0]?.status).toBe('pending');
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it.each([
    ['another admin', 'admin-2'],
    ['the lider of fromPlanner', 'lider-a'],
  ])('%s may approve it', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    const out = await svc.approve(as(w, who), id, {});
    expect(out).toMatchObject({ status: 'approved', decidedBy: { id: who }, requestedBy: { id: 'admin' } });
    expect(w.vehicle.plannerId).toBe('p-new');
  });

  it.each([
    ['another admin', 'admin-2'],
    ['the lider of fromPlanner', 'lider-a'],
  ])('%s may reject it', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    await expect(svc.reject(as(w, who), id, { reason: 'Brak zgody' })).resolves.toMatchObject({
      status: 'rejected',
      decidedBy: { id: who },
    });
  });

  it('the lider of fromPlanner who is the TARGET is 403 PLANNER_TRANSFER_DECIDER_IS_TARGET; another admin decides', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc, 'lider-a');
    await expectRejection(
      svc.approve(as(w, 'lider-a'), id, {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_TARGET',
    );
    await expectRejection(
      svc.approve(as(w, 'admin'), id, {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_REQUESTER',
    );
    await expect(svc.approve(as(w, 'admin-2'), id, {})).resolves.toMatchObject({ status: 'approved' });
  });

  it.each([
    ['the lider of the TARGET planista', 'lider-b'],
    ['a planista without any link', 'p-plain'],
  ])('%s is 403 PLANNER_TRANSFER_NOT_DECIDER', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    await expectRejection(svc.approve(as(w, who), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
  });

  it('single admin + no eligible lider: nobody can decide it, only the author closes it by cancelling', async () => {
    const w = makeWorld();
    w.people.delete('admin-2');
    w.vehicle.plannerId = 'p-plain'; // a planista without a leader
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    await expectRejection(
      svc.approve(as(w, 'admin'), id, {}),
      ForbiddenException,
      'PLANNER_TRANSFER_DECIDER_IS_REQUESTER',
    );
    for (const lider of ['lider-a', 'lider-b']) {
      await expectRejection(svc.approve(as(w, lider), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
    }
    const out = await svc.cancel(as(w, 'admin'), id);
    expect(out).toMatchObject({ status: 'cancelled', decidedBy: { id: 'admin' } });
    expect(w.vehicle.plannerId).toBe('p-plain');
  });

  it('the authoring admin cancels his pending request; another admin cannot (U4 — author only)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileByAdmin(w, svc);
    await expectRejection(svc.cancel(as(w, 'admin-2'), id), ForbiddenException, 'PLANNER_TRANSFER_CANCEL_NOT_AUTHOR');
    const { result, store } = await audited(() => svc.cancel(as(w, 'admin'), id));
    expect(result).toMatchObject({ status: 'cancelled', decidedBy: { id: 'admin' }, viewerCanCancel: false });
    expect(store.before).toMatchObject({ status: 'pending' });
    expect(w.transfers[0]?.decidedAt).toBeInstanceOf(Date);
  });

  it('lists: in his own mine and decide (blocked as requester); decidable for admin-2 and lider-a', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileByAdmin(w, svc);
    const q = { status: 'pending' as const, limit: 50 };
    const mine = await svc.list(as(w, 'admin'), { ...q, scope: 'mine' });
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ viewerCanCancel: true, viewerCanDecide: false });
    const own = await svc.list(as(w, 'admin'), { ...q, scope: 'decide' });
    expect(own.items[0]).toMatchObject({ viewerCanDecide: false, viewerBlockedReason: 'requester' });
    for (const who of ['admin-2', 'lider-a']) {
      const out = await svc.list(as(w, who), { ...q, scope: 'decide' });
      expect(out.items[0]).toMatchObject({
        viewerCanDecide: true,
        viewerBlockedReason: null,
        viewerCanCancel: false,
      });
    }
  });
});

// ─── the approval transaction (docs/29 §3.2, R6, U6) ─────────

describe('PlannerTransfersService.approve — the hand-over', () => {
  it('locks the vehicle, moves planista + journal (one `now`) + only zgloszony/gotowy trips', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { result, store } = await audited(() =>
      svc.approve(as(w, 'lider-a'), id, { comment: 'OK' }),
    );

    expect(w.locks).toEqual(['v-1']);
    expect(w.vehicle.plannerId).toBe('p-new');
    expect(result).toMatchObject({ status: 'approved', decisionComment: 'OK', viewerCanDecide: false });

    const [closed, opened] = w.assignments;
    expect(closed?.validTo).toBeInstanceOf(Date);
    expect(opened).toMatchObject({
      plannerId: 'p-new',
      source: 'transfer',
      transferId: id,
      actorId: 'lider-a',
      validTo: null,
    });
    // ONE instant: the old row ends exactly where the new one starts.
    expect(opened?.validFrom.getTime()).toBe(closed?.validTo?.getTime());
    expect(w.transfers[0]?.decidedAt?.getTime()).toBe(opened?.validFrom.getTime());

    const byId = Object.fromEntries(w.trips.map((t) => [t.id, t.plannerId]));
    expect(byId).toEqual({
      't-zgl': 'p-new',
      't-got': 'p-new',
      't-wtr': 'p-old', // the old planista brings it home (R6)
      't-zje': 'p-old',
      't-anu': 'p-old',
    });
    expect(store.metadata).toMatchObject({ movedDelegations: 2, fromPlannerId: 'p-old', toPlannerId: 'p-new' });
    expect(store.before).toMatchObject({ status: 'pending' });
  });

  it('stale: the vehicle changed planista meanwhile → 409 PLANNER_TRANSFER_PLANNER_CHANGED, nothing moves', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.vehicle.plannerId = 'p-plain';
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), ConflictException, 'PLANNER_TRANSFER_PLANNER_CHANGED');
    expect(w.transfers[0]?.status).toBe('pending');
    expect(w.trips.every((t) => t.plannerId === 'p-old')).toBe(true);
  });

  it('already decided (e.g. a concurrent approval won) → 409 PLANNER_TRANSFER_NOT_PENDING', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await svc.approve(as(w, 'admin'), id, {});
    await expectRejection(svc.approve(as(w, 'lider-a'), id, {}), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
  });

  it('losing the compare-and-set close → 409, and nothing is handed over', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.loseNextClose = true;
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(w.assignments).toHaveLength(1);
  });

  it('vehicle switched off since filing → 422 PLANNER_TRANSFER_VEHICLE_INACTIVE', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.vehicle.active = false;
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), UnprocessableEntityException, 'PLANNER_TRANSFER_VEHICLE_INACTIVE');
  });

  it('target deactivated since filing → 422 PLANNER_TRANSFER_TARGET_INVALID (still rejectable)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.people.get('p-new')!.active = false;
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), UnprocessableEntityException, 'PLANNER_TRANSFER_TARGET_INVALID');
    await expect(svc.reject(as(w, 'admin'), id, { reason: 'Planista odszedł' })).resolves.toMatchObject({
      status: 'rejected',
    });
  });
});

// ─── T2 — the vehicle follows the new planista's team ────────

describe('PlannerTransfersService.approve — the vehicle follows the new planista team (T2)', () => {
  it('new planista in an active team → the vehicle moves there in the same approval; audited from/to', async () => {
    const w = makeWorld();
    w.plannerTeam.set('p-new', 'team-b');
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { result, store } = await audited(() => svc.approve(as(w, 'lider-a'), id, {}));

    expect(w.vehicle.plannerId).toBe('p-new');
    expect(w.vehicle.dispatchTeamId).toBe('team-b');
    expect(store.metadata).toMatchObject({
      dispatchTeamChange: {
        from: { id: 'team-a', name: '1.2.3' },
        to: { id: 'team-b', name: '1.2.5' },
      },
    });
    // The DTO reads the vehicle's new team.
    expect(result.vehicle.dispatchTeam).toEqual({ id: 'team-b', name: '1.2.5' });
  });

  it('a vehicle without a team gets the new planista team (from: null)', async () => {
    const w = makeWorld();
    w.vehicle.dispatchTeamId = null;
    w.plannerTeam.set('p-new', 'team-b');
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { store } = await audited(() => svc.approve(as(w, 'admin'), id, {}));
    expect(w.vehicle.dispatchTeamId).toBe('team-b');
    expect(store.metadata).toMatchObject({
      dispatchTeamChange: { from: null, to: { id: 'team-b', name: '1.2.5' } },
    });
  });

  it.each([
    ['has no team', undefined],
    ['is in an INACTIVE team', 'team-dead'],
  ])('new planista %s → the vehicle keeps its team, nothing in the audit', async (_label, teamId) => {
    const w = makeWorld();
    if (teamId) w.plannerTeam.set('p-new', teamId);
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { store } = await audited(() => svc.approve(as(w, 'admin'), id, {}));
    expect(w.vehicle.plannerId).toBe('p-new');
    expect(w.vehicle.dispatchTeamId).toBe('team-a');
    expect(store.metadata).not.toHaveProperty('dispatchTeamChange');
  });

  it('new planista in the SAME team as the vehicle → no team write, nothing in the audit', async () => {
    const w = makeWorld();
    w.plannerTeam.set('p-new', 'team-a');
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { store } = await audited(() => svc.approve(as(w, 'admin'), id, {}));
    expect(w.vehicle.dispatchTeamId).toBe('team-a');
    expect(store.metadata).not.toHaveProperty('dispatchTeamChange');
  });

  it('a refused approval moves no team', async () => {
    const w = makeWorld();
    w.plannerTeam.set('p-new', 'team-b');
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.loseNextClose = true;
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
    expect(w.vehicle.dispatchTeamId).toBe('team-a');
  });

  it('the request DTO carries the target planista team (active only) and the vehicle team', async () => {
    const w = makeWorld();
    w.plannerTeam.set('p-new', 'team-b');
    const svc = makeService(w);
    const out = await svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'p-new', reason: 'Powód' });
    expect(out.toPlanner?.team).toEqual({ id: 'team-b', name: '1.2.5' });
    expect(out.vehicle.dispatchTeam).toEqual({ id: 'team-a', name: '1.2.3' });

    w.teams.get('team-b')!.active = false;
    const [listed] = (await svc.list(as(w, 'admin'), { scope: 'decide', status: 'pending', limit: 50 })).items;
    expect(listed?.toPlanner).not.toBeNull();
    expect(listed?.toPlanner?.team).toBeNull();
  });
});

// ─── reject / cancel ─────────────────────────────────────────

describe('PlannerTransfersService.reject / cancel', () => {
  it('reject stores the reason and the decider, nothing moves', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const out = await svc.reject(as(w, 'lider-a'), id, { reason: 'Brak zgody' });
    expect(out).toMatchObject({ status: 'rejected', decisionComment: 'Brak zgody', decidedBy: { id: 'lider-a' } });
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it('a stale request (planista changed) can still be rejected', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.vehicle.plannerId = 'p-plain';
    await expect(svc.reject(as(w, 'admin'), id, { reason: 'Nieaktualny' })).resolves.toMatchObject({
      status: 'rejected',
    });
  });

  it('the author cancels his pending request; decidedBy = the author', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const out = await svc.cancel(as(w, 'op-1'), id);
    expect(out).toMatchObject({ status: 'cancelled', decidedBy: { id: 'op-1' }, viewerCanCancel: false });
    expect(w.transfers[0]?.decidedAt).toBeInstanceOf(Date);
  });

  it('someone else cannot cancel it → 403 PLANNER_TRANSFER_CANCEL_NOT_AUTHOR', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await expectRejection(svc.cancel(as(w, 'p-old'), id), ForbiddenException, 'PLANNER_TRANSFER_CANCEL_NOT_AUTHOR');
  });

  it('cancelling a decided request → 409 PLANNER_TRANSFER_NOT_PENDING', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await svc.reject(as(w, 'admin'), id, { reason: 'Nie' });
    await expectRejection(svc.cancel(as(w, 'op-1'), id), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
  });
});

// ─── lists (docs/14 §17.12 A1) ───────────────────────────────

describe('PlannerTransfersService.list — scopes and viewer flags', () => {
  const base = { status: 'pending' as const, limit: 50 };

  it('scope=decide: admin sees all; a lider sees his planisci’s; the target’s lider does not', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    expect((await svc.list(as(w, 'admin'), { ...base, scope: 'decide' })).items).toHaveLength(1);
    const a = await svc.list(as(w, 'lider-a'), { ...base, scope: 'decide' });
    expect(a.items).toHaveLength(1);
    expect(a.items[0]).toMatchObject({ viewerCanDecide: true, viewerBlockedReason: null });
    expect((await svc.list(as(w, 'lider-b'), { ...base, scope: 'decide' })).items).toHaveLength(0);
  });

  it('scope=decide keeps a row the lider may not decide, flagged with the reason', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await svc.request(as(w, 'op-1'), 'v-1', { toPlannerId: 'lider-a', reason: 'Do lidera' });
    const out = await svc.list(as(w, 'lider-a'), { ...base, scope: 'decide' });
    expect(out.items[0]).toMatchObject({ viewerCanDecide: false, viewerBlockedReason: 'target' });
  });

  it.each(['p-plain', 'op-1'])('scope=decide for %s (no admin, no lider) → 403', async (who) => {
    const w = makeWorld();
    await expectRejection(
      makeService(w).list(as(w, who), { ...base, scope: 'decide' }),
      ForbiddenException,
      'PLANNER_TRANSFER_NOT_DECIDER',
    );
  });

  it('scope=mine: the author sees his own; the target planista sees nothing (U11)', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    const mine = await svc.list(as(w, 'op-1'), { ...base, scope: 'mine' });
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]?.viewerCanCancel).toBe(true);
    expect((await svc.list(as(w, 'p-new'), { ...base, scope: 'mine' })).items).toHaveLength(0);
  });

  it('status=decided lists every terminal status', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await svc.cancel(as(w, 'op-1'), id);
    const out = await svc.list(as(w, 'admin'), { ...base, status: 'decided', scope: 'decide' });
    expect(out.items.map((i) => i.status)).toEqual(['cancelled']);
  });
});

// ─── history visibility (U11) ────────────────────────────────

describe('PlannerTransfersService.history — who sees the journal (U11)', () => {
  it.each([
    ['admin', 'admin'],
    ['the opiekun of the carrier', 'op-1'],
    ['the current planista', 'p-old'],
    ['the lider of the current planista', 'lider-a'],
  ])('%s may read it', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    const out = await svc.history(as(w, who), 'v-1');
    expect(out.currentPlannerId).toBe('p-old');
    expect(out.assignments).toHaveLength(1);
    expect(out.transfers[0]?.status).toBe('pending');
  });

  it.each([
    ['another opiekun', 'op-2'],
    ['the target of the pending request', 'p-new'],
    ['the target’s lider', 'lider-b'],
    ['an unrelated planista', 'p-plain'],
  ])('%s is 403', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    await expectRejection(svc.history(as(w, who), 'v-1'), ForbiddenException);
  });

  it('the lider loses it once his flag is removed; the previous planista loses it after a transfer', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    await svc.approve(as(w, 'admin'), id, {});
    await expectRejection(svc.history(as(w, 'p-old'), 'v-1'), ForbiddenException);
    await expect(svc.history(as(w, 'p-new'), 'v-1')).resolves.toMatchObject({ currentPlannerId: 'p-new' });
    w.people.get('lider-b')!.lider = false;
    await expectRejection(svc.history(as(w, 'lider-b'), 'v-1'), ForbiddenException);
  });
});

// ─── stage B — removing the planista (docs/29 §12) ───────────

/** Leaves only finished trips on the vehicle (zjechal / anulowany) — nothing blocks a removal. */
function finishTrips(w: World): void {
  w.trips = w.trips.filter((t) => t.status === 'zjechal' || t.status === 'anulowany');
}

const REASON = 'Planista zrezygnował z prowadzenia tego ciągnika.';

describe('PlannerTransfersService.unassign — who may remove the planista (user decision 2)', () => {
  it('an admin removes him: no planista, row closed with who / why, team kept, journal answered', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const { result, store } = await audited(() =>
      svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
    );

    expect(w.locks).toEqual(['v-1']);
    expect(w.vehicle.plannerId).toBeNull();
    expect(w.vehicle.dispatchTeamId).toBe('team-a'); // user decision 4
    expect(w.assignments).toHaveLength(1); // nothing opened
    const [row] = w.assignments;
    expect(row).toMatchObject({ plannerId: 'p-old', endedById: 'admin', endReason: REASON });
    expect(row?.validTo).toBeInstanceOf(Date);

    expect(result).toMatchObject({
      vehicleId: 'v-1',
      currentPlannerId: null,
      unassign: { allowed: false, blockedBy: null },
    });
    expect(result.assignments[0]).toMatchObject({
      planner: { id: 'p-old' },
      validTo: row?.validTo?.toISOString(),
      closeSource: 'unassign',
      closedBy: { id: 'admin', role: 'admin' },
      closeReason: REASON,
    });

    expect(store.before).toEqual({ plannerId: 'p-old' });
    expect(store.metadata).toEqual({
      vehicleId: 'v-1',
      removedPlanner: { id: 'p-old', login: 'p-old', name: 'P-OLD' },
      reason: REASON,
      dispatchTeam: { id: 'team-a', name: '1.2.3' },
    });
    // The finished trips keep the planista of their period.
    expect(w.trips.every((t) => t.plannerId === 'p-old')).toBe(true);
  });

  it('the CURRENT lider of that planista removes him too', async () => {
    const w = makeWorld();
    finishTrips(w);
    const out = await makeService(w).unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(w.vehicle.plannerId).toBeNull();
    expect(out.assignments[0]).toMatchObject({ closeSource: 'unassign', closedBy: { id: 'lider-a', lider: true } });
  });

  it.each([
    ['the lider of ANOTHER planista', 'lider-b', undefined],
    ['a lider whose flag was removed (U10)', 'lider-a', (w: World) => (w.people.get('lider-a')!.lider = false)],
    ['the opiekun of the carrier', 'op-1', undefined],
    ['the current planista himself', 'p-old', undefined],
    ['a planista without any link', 'p-plain', undefined],
  ])('%s → 403 VEHICLE_PLANNER_UNASSIGN_FORBIDDEN, nothing written', async (_l, who, mutate) => {
    const w = makeWorld();
    finishTrips(w);
    mutate?.(w);
    await expectRejection(
      makeService(w).unassign(as(w, who), 'v-1', { plannerId: 'p-old', reason: REASON }),
      ForbiddenException,
      'VEHICLE_PLANNER_UNASSIGN_FORBIDDEN',
    );
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(w.assignments[0]?.validTo).toBeNull();
    expect(w.locks).toEqual([]);
  });

  it('a lider who is himself the vehicle planista cannot remove himself (his liderId is not him)', async () => {
    const w = makeWorld();
    finishTrips(w);
    w.vehicle.plannerId = 'lider-a';
    w.assignments[0]!.plannerId = 'lider-a';
    await expectRejection(
      makeService(w).unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'lider-a', reason: REASON }),
      ForbiddenException,
      'VEHICLE_PLANNER_UNASSIGN_FORBIDDEN',
    );
  });

  it('an unknown / soft-deleted vehicle → 404', async () => {
    const w = makeWorld();
    await expect(
      makeService(w).unassign(as(w, 'admin'), 'v-404', { plannerId: 'p-old', reason: REASON }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a switched-off vehicle may lose its planista (my clarification: active = false is fine)', async () => {
    const w = makeWorld();
    finishTrips(w);
    w.vehicle.active = false;
    await makeService(w).unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(w.vehicle.plannerId).toBeNull();
  });
});

describe('PlannerTransfersService.unassign — stale data and races → 409 VEHICLE_PLANNER_CHANGED', () => {
  it('the vehicle has no planista any more', async () => {
    const w = makeWorld();
    finishTrips(w);
    w.vehicle.plannerId = null;
    w.assignments[0]!.validTo = new Date('2026-11-01T00:00:00.000Z');
    await expectRejection(
      makeService(w).unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
      ConflictException,
      'VEHICLE_PLANNER_CHANGED',
    );
  });

  it('the vehicle has ANOTHER planista than the one the caller saw (a transfer was approved)', async () => {
    const w = makeWorld();
    finishTrips(w);
    w.vehicle.plannerId = 'p-plain';
    await expectRejection(
      makeService(w).unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
      ConflictException,
      'VEHICLE_PLANNER_CHANGED',
    );
    expect(w.vehicle.plannerId).toBe('p-plain');
  });

  it('changed between the first read and the row lock (re-read under the lock)', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    w.onLock = () => {
      // A concurrent removal committed while we waited for the lock.
      w.vehicle.plannerId = null;
      w.assignments[0]!.validTo = new Date();
    };
    await expectRejection(
      svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
      ConflictException,
      'VEHICLE_PLANNER_CHANGED',
    );
    expect(w.assignments[0]?.endReason ?? null).toBeNull();
  });

  it('the conditional update matches nothing → 409, nothing else written', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    w.loseNextUnassign = true;
    await expectRejection(
      svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
      ConflictException,
      'VEHICLE_PLANNER_CHANGED',
    );
    expect(w.assignments[0]?.validTo).toBeNull();
    expect(w.transfers.find((t) => t.id === id)?.status).toBe('pending');
  });
});

describe('PlannerTransfersService.unassign — unfinished trips (user decision 3)', () => {
  it.each(['zgloszony', 'gotowy', 'w_trasie'] as const)(
    'a %s trip → 422 VEHICLE_HAS_ACTIVE_DELEGATION, nothing written',
    async (status) => {
      const w = makeWorld();
      finishTrips(w);
      w.trips.push({ id: 't-open', vehicleId: 'v-1', plannerId: 'p-old', status });
      const svc = makeService(w);
      const id = await fileStandard(w, svc);
      await expectRejection(
        svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
        UnprocessableEntityException,
        'VEHICLE_HAS_ACTIVE_DELEGATION',
      );
      expect(w.vehicle.plannerId).toBe('p-old');
      expect(w.assignments[0]?.validTo).toBeNull();
      expect(w.transfers.find((t) => t.id === id)?.status).toBe('pending');
    },
  );

  it('zjechal / anulowany trips do not block', async () => {
    const w = makeWorld();
    finishTrips(w);
    expect(w.trips.map((t) => t.status).sort()).toEqual(['anulowany', 'zjechal']);
    await makeService(w).unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(w.vehicle.plannerId).toBeNull();
  });

  it('a trip of ANOTHER vehicle does not block', async () => {
    const w = makeWorld();
    finishTrips(w);
    w.trips.push({ id: 't-other', vehicleId: 'v-2', plannerId: 'p-old', status: 'w_trasie' });
    await makeService(w).unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(w.vehicle.plannerId).toBeNull();
  });
});

describe('PlannerTransfersService.unassign — the pending request and the journal', () => {
  it('cancels the pending transfer request like a deactivation (U6): decidedBy = remover, same instant', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const { result, store } = await audited(() =>
      svc.unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'p-old', reason: REASON }),
    );
    const t = w.transfers.find((x) => x.id === id);
    expect(t).toMatchObject({ status: 'cancelled', decidedById: 'lider-a', decisionComment: null });
    expect(t?.decidedAt?.getTime()).toBe(w.assignments[0]?.validTo?.getTime());
    expect(store.metadata).toMatchObject({ cancelledPlannerTransfers: 1 });
    expect(result.transfers[0]).toMatchObject({ id, status: 'cancelled', viewerCanDecide: false });
  });

  it('no pending request → no cancelledPlannerTransfers key', async () => {
    const w = makeWorld();
    finishTrips(w);
    const { store } = await audited(() =>
      makeService(w).unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON }),
    );
    expect(store.metadata).not.toHaveProperty('cancelledPlannerTransfers');
  });

  it('a transfer-closed row reads closeSource transfer + the approver; the open row reads nulls', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    await svc.approve(as(w, 'lider-a'), await fileStandard(w, svc), {});
    const out = await svc.history(as(w, 'admin'), 'v-1');
    const byPlanner = Object.fromEntries(out.assignments.map((a) => [a.planner.id, a]));
    expect(byPlanner['p-old']).toMatchObject({
      closeSource: 'transfer',
      closedBy: { id: 'lider-a' },
      closeReason: null,
    });
    expect(byPlanner['p-new']).toMatchObject({ closeSource: null, closedBy: null, closeReason: null });
  });

  it('after a removal the next planista comes as an `assign` row: the removal row stays closed, the new one is open', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    await svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON });
    // Stage A's first assignment (VehiclesRepository.assignFirstPlanner) — the
    // real write is proven by test/vehicle-planner-unassign.db.spec.ts.
    w.vehicle.plannerId = 'p-new';
    w.assignments.push({
      id: 'a-assign',
      vehicleId: 'v-1',
      plannerId: 'p-new',
      validFrom: new Date(),
      validTo: null,
      source: 'assign',
      transferId: null,
      actorId: 'op-1',
    });
    const out = await svc.history(as(w, 'admin'), 'v-1');
    const byId = Object.fromEntries(out.assignments.map((a) => [a.id, a]));
    expect(byId['a-0']).toMatchObject({ closeSource: 'unassign', closedBy: { id: 'admin' }, closeReason: REASON });
    expect(byId['a-assign']).toMatchObject({
      source: 'assign',
      actor: { id: 'op-1' },
      validTo: null,
      closeSource: null,
    });
    expect(out).toMatchObject({ currentPlannerId: 'p-new', unassign: { allowed: true, blockedBy: null } });
  });

  it('a removal row whose remover was deleted still reads unassign (closedBy null, reason kept)', async () => {
    const w = makeWorld();
    w.assignments[0]!.validTo = new Date('2026-11-01T00:00:00.000Z');
    w.assignments[0]!.endReason = REASON; // endedById SET NULL by the FK
    w.vehicle.plannerId = null;
    const out = await makeService(w).history(as(w, 'admin'), 'v-1');
    expect(out.assignments[0]).toMatchObject({ closeSource: 'unassign', closedBy: null, closeReason: REASON });
  });
});

describe('PlannerTransfersService.history — the `unassign` block (docs/14 §7.9.23 G)', () => {
  it.each([
    ['admin', 'admin', { allowed: true, blockedBy: null }],
    ['the lider of the current planista', 'lider-a', { allowed: true, blockedBy: null }],
    ['the opiekun of the carrier', 'op-1', { allowed: false, blockedBy: null }],
    ['the current planista', 'p-old', { allowed: false, blockedBy: null }],
  ])('%s, no unfinished trip → %j', async (_l, who, expected) => {
    const w = makeWorld();
    finishTrips(w);
    const out = await makeService(w).history(as(w, who), 'v-1');
    expect(out.unassign).toEqual(expected);
  });

  it.each([
    ['admin', 'admin', { allowed: true, blockedBy: 'active_trip' }],
    ['the lider of the current planista', 'lider-a', { allowed: true, blockedBy: 'active_trip' }],
    // `blockedBy` only for a viewer who may remove at all.
    ['the opiekun of the carrier', 'op-1', { allowed: false, blockedBy: null }],
  ])('%s, with an unfinished trip → %j', async (_l, who, expected) => {
    const w = makeWorld(); // the default world has zgloszony / gotowy / w_trasie trips
    const out = await makeService(w).history(as(w, who), 'v-1');
    expect(out.unassign).toEqual(expected);
  });

  it('a vehicle without a planista → allowed false even for an admin', async () => {
    const w = makeWorld();
    w.vehicle.plannerId = null;
    w.assignments = [];
    const out = await makeService(w).history(as(w, 'admin'), 'v-1');
    expect(out.unassign).toEqual({ allowed: false, blockedBy: null });
  });

  it('U11 unchanged: once the planista is removed his lider no longer reads the journal (the removal answer carries it)', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const out = await svc.unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(out.assignments[0]?.closeSource).toBe('unassign');
    await expectRejection(svc.history(as(w, 'lider-a'), 'v-1'), ForbiddenException);
    await expectRejection(svc.history(as(w, 'p-old'), 'v-1'), ForbiddenException);
    await expect(svc.history(as(w, 'op-1'), 'v-1')).resolves.toMatchObject({ currentPlannerId: null });
  });
});

// ─── 2026-11-17 — «Zrezygnuj z ciągnika» (docs/29 §13) ──────

const RESIGN_REASON = 'Przechodzę do zespołu eksportu.';

/** The current planista p-old asks to be taken off v-1; returns the request id. */
async function fileResignation(w: World, svc: PlannerTransfersService): Promise<string> {
  const out = await svc.requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON });
  return out.id;
}

/** The fakes behind a service built by `makeService` (its private fields). */
interface Fakes {
  vehicles: Record<'lockForUpdate' | 'setPlanner' | 'setDispatchTeam' | 'unassignPlanner', jest.Mock>;
  assignments: Record<'openFromTransfer' | 'closeOpen' | 'directRemovalMoments', jest.Mock>;
  delegations: Record<'reassignPlannerSnapshot', jest.Mock>;
  delegationStatus: Record<'vehicleIdsWithActiveDelegation', jest.Mock>;
  transfers: Record<'createResignation' | 'create', jest.Mock>;
}

/** The fakes behind `svc`, for call assertions. */
function fakes(svc: PlannerTransfersService): Fakes {
  return svc as unknown as Fakes;
}

describe('PlannerTransfersService.requestResignation — filing (user decision 1)', () => {
  it('the CURRENT planista files: pending, kind resignation, no target, he is author and fromPlanner', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const { result, store } = await audited(() =>
      svc.requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
    );

    expect(result).toMatchObject({
      status: 'pending',
      kind: 'resignation',
      fromPlanner: { id: 'p-old', leader: { id: 'lider-a' } },
      toPlanner: null,
      requestedBy: { id: 'p-old' },
      reason: RESIGN_REASON,
      viewerCanDecide: false,
      viewerBlockedReason: null,
      viewerCanCancel: true,
      // The default world has zgloszony / gotowy / w_trasie trips on v-1.
      approveBlockedBy: 'active_trip',
      cancelCause: null,
    });
    expect(w.transfers).toEqual([
      expect.objectContaining({ kind: 'resignation', fromPlannerId: 'p-old', toPlannerId: null, requestedById: 'p-old' }),
    ]);
    // Same audit action as a transfer filing, told apart by `kind`.
    expect(store.metadata).toEqual({
      kind: 'resignation',
      vehicleId: 'v-1',
      fromPlannerId: 'p-old',
      toPlannerId: null,
      requestedByRole: 'planista',
    });
    // The vehicle row is locked (a concurrent removal / approval finishes first).
    expect(w.locks).toEqual(['v-1']);
    // Nothing about the vehicle changes until a decision.
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(w.assignments[0]?.validTo).toBeNull();
  });

  it('filing is NOT refused by an unfinished trip — only its approval is', async () => {
    const w = makeWorld();
    const out = await makeService(w).requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON });
    expect(out.status).toBe('pending');
    finishTrips(w);
    const [listed] = (await makeService(w).list(as(w, 'lider-a'), { scope: 'decide', status: 'pending', limit: 50 })).items;
    expect(listed?.approveBlockedBy).toBeNull();
  });

  it.each([
    ['an admin', 'admin'],
    ['the opiekun of the carrier', 'op-1'],
    ['his lider', 'lider-a'],
    ['another planista', 'p-new'],
    ['a planista without a leader', 'p-plain'],
  ])('%s cannot file it — nobody files on his behalf → 403 PLANNER_RESIGNATION_FORBIDDEN', async (_l, who) => {
    const w = makeWorld();
    const svc = makeService(w);
    await expectRejection(
      svc.requestResignation(as(w, who), 'v-1', { reason: RESIGN_REASON }),
      ForbiddenException,
      'PLANNER_RESIGNATION_FORBIDDEN',
    );
    expect(w.transfers).toEqual([]);
    expect(w.locks).toEqual([]);
  });

  it('a vehicle without a planista → 403 (he is nobody’s current planista)', async () => {
    const w = makeWorld();
    w.vehicle.plannerId = null;
    await expectRejection(
      makeService(w).requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      ForbiddenException,
      'PLANNER_RESIGNATION_FORBIDDEN',
    );
  });

  it('the planista lost the vehicle between the first read and the lock → 403, nothing written', async () => {
    const w = makeWorld();
    w.onLock = () => {
      w.vehicle.plannerId = 'p-new'; // a transfer approval committed just before
    };
    await expectRejection(
      makeService(w).requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      ForbiddenException,
      'PLANNER_RESIGNATION_FORBIDDEN',
    );
    expect(w.transfers).toEqual([]);
  });

  it('an unknown / soft-deleted vehicle → 404', async () => {
    const w = makeWorld();
    await expect(
      makeService(w).requestResignation(as(w, 'p-old'), 'v-x', { reason: RESIGN_REASON }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a switched-off vehicle → 422 PLANNER_TRANSFER_VEHICLE_INACTIVE (as a transfer)', async () => {
    const w = makeWorld();
    w.vehicle.active = false;
    await expectRejection(
      makeService(w).requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      UnprocessableEntityException,
      'PLANNER_TRANSFER_VEHICLE_INACTIVE',
    );
    expect(w.transfers).toEqual([]);
  });

  it('one pending request of ANY kind per vehicle: a pending transfer blocks it, and vice versa → 409', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    await expectRejection(
      svc.requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );

    const w2 = makeWorld();
    const svc2 = makeService(w2);
    await fileResignation(w2, svc2);
    await expectRejection(
      svc2.requestResignation(as(w2, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );
    await expectRejection(fileStandard(w2, svc2), ConflictException, 'PLANNER_TRANSFER_ALREADY_PENDING');
    expect(w2.transfers).toHaveLength(1);
  });

  it('a concurrent filing that loses at the unique index is 409 too (P2002), not a 500', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    // The pre-check sees nothing; the INSERT hits the index.
    const repo = (svc as unknown as { transfers: { findPendingByVehicle: jest.Mock } }).transfers;
    repo.findPendingByVehicle.mockResolvedValueOnce(null);
    w.transfers.push({
      id: 'tr-race',
      vehicleId: 'v-1',
      kind: 'transfer',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-new',
      requestedById: 'op-1',
      status: 'pending',
      reason: 'Wyścig',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
    });
    await expectRejection(
      svc.requestResignation(as(w, 'p-old'), 'v-1', { reason: RESIGN_REASON }),
      ConflictException,
      'PLANNER_TRANSFER_ALREADY_PENDING',
    );
  });
});

describe('PlannerTransfersService.approve — a resignation removes the planista (stage-B removal)', () => {
  it('his lider approves: no planista, row closed with the approver + his reason + the request, no new row', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    w.locks = [];

    const { result, store } = await audited(() =>
      svc.approve(as(w, 'lider-a'), id, { comment: 'Zgoda' }),
    );

    expect(w.vehicle).toMatchObject({ plannerId: null, dispatchTeamId: 'team-a' });
    expect(w.assignments).toHaveLength(1);
    const [row] = w.assignments;
    expect(row).toMatchObject({ plannerId: 'p-old', endedById: 'lider-a', endReason: RESIGN_REASON, endTransferId: id });
    const t = w.transfers.find((x) => x.id === id)!;
    expect(t).toMatchObject({ status: 'approved', decidedById: 'lider-a', decisionComment: 'Zgoda' });
    // ONE `now`: the request's decision and the closing of the row.
    expect(t.decidedAt?.getTime()).toBe(row?.validTo?.getTime());
    expect(w.locks).toEqual(['v-1']);

    expect(result).toMatchObject({
      status: 'approved',
      kind: 'resignation',
      toPlanner: null,
      decidedBy: { id: 'lider-a' },
      approveBlockedBy: null,
      viewerCanDecide: false,
    });
    expect(store.before).toMatchObject({ id, status: 'pending', kind: 'resignation' });
    expect(store.metadata).toEqual({
      kind: 'resignation',
      vehicleId: 'v-1',
      fromPlannerId: 'p-old',
      toPlannerId: null,
      reason: RESIGN_REASON,
      dispatchTeam: { id: 'team-a', name: '1.2.3' },
    });

    // No hand-over: no target, no new row, no trip moved, no team followed.
    const f = fakes(svc);
    expect(f.assignments.openFromTransfer).not.toHaveBeenCalled();
    expect(f.assignments.closeOpen).not.toHaveBeenCalled();
    expect(f.vehicles.setPlanner).not.toHaveBeenCalled();
    expect(f.vehicles.setDispatchTeam).not.toHaveBeenCalled();
    expect(f.delegations.reassignPlannerSnapshot).not.toHaveBeenCalled();
    expect(f.vehicles.unassignPlanner).toHaveBeenCalledWith('v-1', 'p-old');
  });

  it('an admin approves it too', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    await expect(svc.approve(as(w, 'admin'), id, {})).resolves.toMatchObject({ status: 'approved' });
    expect(w.vehicle.plannerId).toBeNull();
    expect(w.assignments[0]).toMatchObject({ endedById: 'admin', endTransferId: id });
  });

  it('the history then reads closeSource resignation: approver, his reason, the request', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    await svc.approve(as(w, 'lider-a'), id, {});

    const out = await svc.history(as(w, 'admin'), 'v-1');
    expect(out.currentPlannerId).toBeNull();
    expect(out.assignments[0]).toMatchObject({
      closeSource: 'resignation',
      closedBy: { id: 'lider-a', lider: true },
      closeReason: RESIGN_REASON,
      closeTransfer: { id, requestedBy: { id: 'p-old' }, decidedBy: { id: 'lider-a' }, reason: RESIGN_REASON },
    });
    // The planista himself has lost the vehicle (U11, as after a removal).
    await expectRejection(svc.history(as(w, 'p-old'), 'v-1'), ForbiddenException);
  });

  it('the author never decides it: the planista himself is 403 PLANNER_TRANSFER_NOT_DECIDER, even with the lider flag', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    await expectRejection(svc.approve(as(w, 'p-old'), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
    w.people.get('p-old')!.lider = true;
    await expectRejection(svc.approve(as(w, 'p-old'), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
    await expectRejection(
      svc.reject(as(w, 'p-old'), id, { reason: 'Sam sobie' }),
      ForbiddenException,
      'PLANNER_TRANSFER_NOT_DECIDER',
    );
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it('the lider of somebody else is 403; a planista without a leader → only an admin decides', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    await expectRejection(svc.approve(as(w, 'lider-b'), id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');

    const w2 = makeWorld();
    finishTrips(w2);
    w2.vehicle.plannerId = 'p-plain';
    w2.assignments[0]!.plannerId = 'p-plain';
    const svc2 = makeService(w2);
    const out = await svc2.requestResignation(as(w2, 'p-plain'), 'v-1', { reason: RESIGN_REASON });
    expect(out.fromPlanner.leader).toBeNull();
    await expectRejection(svc2.approve(as(w2, 'lider-a'), out.id, {}), ForbiddenException, 'PLANNER_TRANSFER_NOT_DECIDER');
    await expect(svc2.approve(as(w2, 'admin'), out.id, {})).resolves.toMatchObject({ status: 'approved' });
  });

  it('an unfinished trip → 422 VEHICLE_HAS_ACTIVE_DELEGATION and NOTHING changes (the request stays pending)', async () => {
    const w = makeWorld(); // zgloszony / gotowy / w_trasie on v-1
    const svc = makeService(w);
    const id = await fileResignation(w, svc);

    await expectRejection(
      svc.approve(as(w, 'lider-a'), id, {}),
      UnprocessableEntityException,
      'VEHICLE_HAS_ACTIVE_DELEGATION',
    );
    expect(w.transfers.find((x) => x.id === id)).toMatchObject({ status: 'pending', decidedAt: null });
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(w.assignments[0]).toMatchObject({ validTo: null });
    expect(w.assignments[0]?.endReason ?? null).toBeNull();
    // It can still be rejected.
    await expect(svc.reject(as(w, 'lider-a'), id, { reason: 'Najpierw dokończ trasę' })).resolves.toMatchObject({
      status: 'rejected',
    });
  });

  it('stale: the vehicle changed planista meanwhile → 409 PLANNER_TRANSFER_PLANNER_CHANGED, nothing written', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    w.vehicle.plannerId = 'p-new';
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), ConflictException, 'PLANNER_TRANSFER_PLANNER_CHANGED');
    expect(w.transfers.find((x) => x.id === id)?.status).toBe('pending');
    expect(w.vehicle.plannerId).toBe('p-new');
  });

  it('already decided → 409 PLANNER_TRANSFER_NOT_PENDING; losing the compare-and-set close → 409, nobody removed', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    w.loseNextClose = true;
    await expectRejection(svc.approve(as(w, 'admin'), id, {}), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(fakes(svc).vehicles.unassignPlanner).not.toHaveBeenCalled();

    await svc.reject(as(w, 'admin'), id, { reason: 'Nie teraz' });
    await expectRejection(svc.approve(as(w, 'lider-a'), id, {}), ConflictException, 'PLANNER_TRANSFER_NOT_PENDING');
  });
});

describe('PlannerTransfersService — reject / cancel a resignation', () => {
  it('his lider rejects it with a reason: the planista stays, the journal row stays open', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    const { result, store } = await audited(() =>
      svc.reject(as(w, 'lider-a'), id, { reason: 'Brak zastępstwa w tym tygodniu' }),
    );
    expect(result).toMatchObject({
      status: 'rejected',
      kind: 'resignation',
      decisionComment: 'Brak zastępstwa w tym tygodniu',
      approveBlockedBy: null,
      cancelCause: null,
    });
    expect(store.metadata).toEqual({ kind: 'resignation', vehicleId: 'v-1' });
    expect(w.vehicle.plannerId).toBe('p-old');
    expect(w.assignments[0]?.validTo).toBeNull();
  });

  it('the author withdraws it while pending (cancelCause author); someone else cannot', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    await expectRejection(svc.cancel(as(w, 'lider-a'), id), ForbiddenException, 'PLANNER_TRANSFER_CANCEL_NOT_AUTHOR');
    const { result, store } = await audited(() => svc.cancel(as(w, 'p-old'), id));
    expect(result).toMatchObject({ status: 'cancelled', decidedBy: { id: 'p-old' }, cancelCause: 'author' });
    expect(store.metadata).toEqual({ kind: 'resignation', vehicleId: 'v-1' });
    expect(w.vehicle.plannerId).toBe('p-old');
    // Withdrawn → he may file again.
    await expect(fileResignation(w, svc)).resolves.toEqual(expect.any(String));
  });
});

describe('PlannerTransfersService — a pending resignation and the other ways the planista leaves', () => {
  it('a DIRECT removal (his lider) cancels it, decidedBy = the remover; cancelCause unassign; row closeSource unassign', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileResignation(w, svc);

    const { result, store } = await audited(() =>
      svc.unassign(as(w, 'lider-a'), 'v-1', { plannerId: 'p-old', reason: REASON }),
    );

    const t = w.transfers.find((x) => x.id === id)!;
    expect(t).toMatchObject({ status: 'cancelled', decidedById: 'lider-a', decisionComment: null });
    expect(t.decidedAt?.getTime()).toBe(w.assignments[0]?.validTo?.getTime());
    expect(w.assignments[0]).toMatchObject({ endedById: 'lider-a', endReason: REASON, endTransferId: null });
    expect(store.metadata).toMatchObject({ cancelledPlannerTransfers: 1 });
    expect(result.assignments[0]).toMatchObject({ closeSource: 'unassign', closeTransfer: null });
    expect(result.transfers[0]).toMatchObject({ id, status: 'cancelled', kind: 'resignation', cancelCause: 'unassign' });

    // The author sees the same cause on «Moje wnioski».
    const mine = await svc.list(as(w, 'p-old'), { scope: 'mine', status: 'decided', limit: 50 });
    expect(mine.items[0]).toMatchObject({ id, cancelCause: 'unassign' });
  });

  it('a deactivation (system cancel at another instant) reads cancelCause deactivation', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    const id = await fileResignation(w, svc);
    // VehiclesService.deactivate → cancelPendingForVehicle(vehicle, opiekun, now).
    const repo = (svc as unknown as {
      transfers: { cancelPendingForVehicle: (v: string, a: string | null, at: Date) => Promise<number> };
    }).transfers;
    await repo.cancelPendingForVehicle('v-1', 'op-1', new Date('2026-11-17T09:00:00.000Z'));
    w.vehicle.active = false;

    const mine = await svc.list(as(w, 'p-old'), { scope: 'mine', status: 'cancelled', limit: 50 });
    expect(mine.items[0]).toMatchObject({ id, status: 'cancelled', decidedBy: { id: 'op-1' }, cancelCause: 'deactivation' });
    // A deactivation removes nobody — the planista stays on the switched-off vehicle.
    expect(w.vehicle.plannerId).toBe('p-old');
  });

  it('cancelCause is never derived for a transfer', async () => {
    const w = makeWorld();
    finishTrips(w);
    const svc = makeService(w);
    const id = await fileStandard(w, svc);
    const out = await svc.unassign(as(w, 'admin'), 'v-1', { plannerId: 'p-old', reason: REASON });
    expect(out.transfers.find((t) => t.id === id)).toMatchObject({ status: 'cancelled', kind: 'transfer', cancelCause: null });
    expect(fakes(svc).assignments.directRemovalMoments).not.toHaveBeenCalled();
  });
});

describe('PlannerTransfersService.list / history — resignation fields', () => {
  it('the lider inbox: the resignation is decidable, no target, approveBlockedBy from ONE batched trip query', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileResignation(w, svc);
    const f = fakes(svc);
    f.delegationStatus.vehicleIdsWithActiveDelegation.mockClear();

    const page = await svc.list(as(w, 'lider-a'), { scope: 'decide', status: 'pending', limit: 50 });
    expect(page.items).toEqual([
      expect.objectContaining({
        kind: 'resignation',
        toPlanner: null,
        viewerCanDecide: true,
        viewerBlockedReason: null,
        approveBlockedBy: 'active_trip',
      }),
    ]);
    expect(f.delegationStatus.vehicleIdsWithActiveDelegation).toHaveBeenCalledTimes(1);
    expect(f.delegationStatus.vehicleIdsWithActiveDelegation).toHaveBeenCalledWith(['v-1']);
  });

  it('a page of transfers only → no trip query, approveBlockedBy null', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    const f = fakes(svc);
    f.delegationStatus.vehicleIdsWithActiveDelegation.mockClear();
    const page = await svc.list(as(w, 'admin'), { scope: 'decide', status: 'pending', limit: 50 });
    expect(page.items[0]).toMatchObject({ kind: 'transfer', approveBlockedBy: null, cancelCause: null });
    expect(f.delegationStatus.vehicleIdsWithActiveDelegation).not.toHaveBeenCalled();
  });

  it.each([
    ['admin', 'admin'],
    ['the lider of the current planista', 'lider-a'],
    ['the opiekun of the carrier', 'op-1'],
  ])('`resign` for %s → never allowed', async (_l, who) => {
    const w = makeWorld();
    const out = await makeService(w).history(as(w, who), 'v-1');
    expect(out.resign).toEqual({ allowed: false, blockedBy: null, activeTrip: false });
  });

  it('`resign` for the current planista: allowed, activeTrip tells whether the approval would wait', async () => {
    const w = makeWorld();
    expect((await makeService(w).history(as(w, 'p-old'), 'v-1')).resign).toEqual({
      allowed: true,
      blockedBy: null,
      activeTrip: true,
    });
    finishTrips(w);
    expect((await makeService(w).history(as(w, 'p-old'), 'v-1')).resign).toEqual({
      allowed: true,
      blockedBy: null,
      activeTrip: false,
    });
  });

  it('`resign` blocked: a pending transfer or his own pending resignation → pending_request; vehicle off → vehicle_inactive', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileStandard(w, svc);
    expect((await svc.history(as(w, 'p-old'), 'v-1')).resign).toEqual({
      allowed: false,
      blockedBy: 'pending_request',
      activeTrip: false,
    });

    const w2 = makeWorld();
    const svc2 = makeService(w2);
    await fileResignation(w2, svc2);
    const out = await svc2.history(as(w2, 'p-old'), 'v-1');
    expect(out.resign).toEqual({ allowed: false, blockedBy: 'pending_request', activeTrip: false });
    expect(out.transfers[0]).toMatchObject({ status: 'pending', kind: 'resignation', viewerCanCancel: true });

    const w3 = makeWorld();
    w3.vehicle.active = false;
    expect((await makeService(w3).history(as(w3, 'p-old'), 'v-1')).resign).toEqual({
      allowed: false,
      blockedBy: 'vehicle_inactive',
      activeTrip: false,
    });
  });

  it('history for the lider with a pending resignation: ONE trip query feeds approveBlockedBy and unassign', async () => {
    const w = makeWorld();
    const svc = makeService(w);
    await fileResignation(w, svc);
    const f = fakes(svc);
    f.delegationStatus.vehicleIdsWithActiveDelegation.mockClear();
    const out = await svc.history(as(w, 'lider-a'), 'v-1');
    expect(out.unassign).toEqual({ allowed: true, blockedBy: 'active_trip' });
    expect(out.transfers[0]).toMatchObject({ approveBlockedBy: 'active_trip' });
    expect(f.delegationStatus.vehicleIdsWithActiveDelegation).toHaveBeenCalledTimes(1);
  });
});

// ─── trip visibility before / after (R5, R6 — through the real scope) ──

describe('trip visibility of the old and the new planista across a transfer', () => {
  function tripRow(t: Trip): DelegationRow {
    const d = new Date('2026-09-01T08:00:00.000Z');
    return {
      id: t.id,
      vehicleId: t.vehicleId,
      vehicle: null,
      plannerId: t.plannerId,
      planner: null,
      trailerId: 'trl-1',
      trailer: null,
      driverId: 'drv-1',
      driver: null,
      carrierId: 'c-1',
      carrier: null,
      driverNameSnapshot: null,
      driverPhoneSnapshot: null,
      departureAt: d,
      departureCountry: 'PL',
      departurePostalCode: '00-001',
      plannedReturnAt: d,
      returnCountry: 'PL',
      returnPostalCode: '00-001',
      status: t.status,
      actualDepartureAt: null,
      actualReturnAt: null,
      reportedById: null,
      reportedBy: null,
      reportedAt: d,
      verifiedById: null,
      verifiedBy: null,
      verifiedAt: null,
      readyById: null,
      readyBy: null,
      readyAt: null,
      spedOrderNumber: null,
      notes: null,
      claimId: null,
      cancelledAt: null,
      cancelledById: null,
      cancelledBy: null,
      cancelReason: null,
      restoredAt: null,
      restoredById: null,
      restoredBy: null,
      gpsDeviceNumberAtDeparture: null,
      agreementEffectiveAtDeparture: null,
      carrierDocsCompleteAtDeparture: null,
      breakAnchorAt: null,
      breakDeadlineAt: null,
      lateNotice: false,
      createdAt: d,
      updatedAt: d,
      deletedAt: null,
    };
  }

  function tripsService(w: World): DelegationsService {
    const repo = {
      list: jest.fn(async (f: DelegationListFilters) =>
        w.trips.filter((t) => !f.plannerId || t.plannerId === f.plannerId).map(tripRow),
      ),
      findById: jest.fn(async (id: string) => {
        const t = w.trips.find((x) => x.id === id);
        return t ? tripRow(t) : null;
      }),
    } as unknown as DelegationsRepository;
    const noop = {} as unknown;
    return new DelegationsService(
      repo,
      noop as CarriersRepository,
      noop as VehiclesRepository,
      noop as DriversRepository,
      noop as TrailersRepository,
      noop as CarrierReadinessService,
    );
  }

  const ids = async (svc: DelegationsService, who: AuthUser): Promise<string[]> =>
    (await svc.list(who, { limit: 50 } as Parameters<DelegationsService['list']>[1])).items
      .map((i) => i.id)
      .sort();

  it('before: the old planista sees all five, the new one none; after: split by R6', async () => {
    const w = makeWorld();
    const trips = tripsService(w);
    expect(await ids(trips, as(w, 'p-old'))).toEqual(['t-anu', 't-got', 't-wtr', 't-zgl', 't-zje']);
    expect(await ids(trips, as(w, 'p-new'))).toEqual([]);

    const svc = makeService(w);
    await svc.approve(as(w, 'admin'), await fileStandard(w, svc), {});

    // The old planista keeps what he led and brings `w_trasie` home.
    expect(await ids(trips, as(w, 'p-old'))).toEqual(['t-anu', 't-wtr', 't-zje']);
    // The new one gets only the trips that had not left yet.
    expect(await ids(trips, as(w, 'p-new'))).toEqual(['t-got', 't-zgl']);
    // …and by id, the same split.
    await expect(trips.getOne(as(w, 'p-new'), 't-wtr')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(trips.getOne(as(w, 'p-old'), 't-wtr')).resolves.toMatchObject({ plannerId: 'p-old' });
    await expect(trips.getOne(as(w, 'p-old'), 't-zgl')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
