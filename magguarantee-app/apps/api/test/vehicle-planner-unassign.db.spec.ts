/**
 * DB-backed proof of REMOVING the planista from a vehicle (stage B «Machine
 * without a planista and a team», user decisions 2026-11-13; docs/29 §12;
 * migration `20261113180000_planner_assignment_end_reason`).
 *
 * Runs the real `PlannerTransfersService.unassign` (`POST
 * /vehicles/:id/planner/unassign`) over the real repositories and Postgres,
 * inside `PrismaService.inTransaction` — what the `@Audit` interceptor opens:
 *   - the lider of the planista removes him: `plannerId = NULL`, the team
 *     stays, the open journal row is closed with `endedById` / `endReason` in
 *     one UPDATE, the pending transfer request is cancelled by him at the same
 *     instant; a second removal → 409 `VEHICLE_PLANNER_CHANGED`;
 *   - the vehicle DTO afterwards: `planner: null`, `awaitingAssignment: true`;
 *   - stage A's first assignment (`PATCH /vehicles/:id` with `plannerId`) works
 *     after a removal and opens an `assign` row; the journal reads
 *     `closeSource = unassign` on the removed row;
 *   - RACES: a removal holding its transaction open makes a concurrent removal
 *     wait on the vehicle row lock and fail with 409 once it commits; the same
 *     for a transfer approval that won the lock (the planista CHANGED).
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema (the `endedById` / `endReason` columns must exist).
 */

import { prisma } from '@magguarantee/database';

import { makeAuthUser } from '../src/common/testing/make-auth-user';
import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { DelegationsRepository } from '../src/modules/delegations/delegations.repository';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { PlannerTransfersService } from '../src/modules/planner-transfers/planner-transfers.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { StorageService } from '../src/modules/storage/storage.service';
import { TeamsRepository } from '../src/modules/teams/teams.repository';
import { UsersRepository } from '../src/modules/users/users.repository';
import { VehicleAttachmentsRepository } from '../src/modules/vehicles/vehicle-attachments.repository';
import { VehicleDelegationStatusRepository } from '../src/modules/vehicles/vehicle-delegation-status.repository';
import { VehiclePlannerAssignmentsRepository } from '../src/modules/vehicles/vehicle-planner-assignments.repository';
import { VehiclePlannerTransfersRepository } from '../src/modules/vehicles/vehicle-planner-transfers.repository';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';
import { VehiclesService } from '../src/modules/vehicles/vehicles.service';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `UNDB-${RUN}-${s}`;
const REASON = 'Planista zrezygnował z prowadzenia tego ciągnika.';

function httpStatusAndCode(err: unknown): [unknown, unknown] {
  const e = err as { getStatus?: () => number; getResponse?: () => { extensions?: { code?: unknown } } };
  return [e.getStatus?.(), e.getResponse?.().extensions?.code];
}

async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describeIfDb('removing the planista from a vehicle (real Postgres)', () => {
  const prismaService = new PrismaService();
  const vehiclesRepo = new VehiclesRepository(prismaService);
  const usersRepo = new UsersRepository(prismaService);
  const teamsRepo = new TeamsRepository(prismaService);
  const svc = new PlannerTransfersService(
    new VehiclePlannerTransfersRepository(prismaService),
    new VehiclePlannerAssignmentsRepository(prismaService),
    vehiclesRepo,
    usersRepo,
    new DelegationsRepository(prismaService),
    teamsRepo,
    new VehicleDelegationStatusRepository(prismaService),
  );
  const vehiclesSvc = new VehiclesService(
    vehiclesRepo,
    usersRepo,
    new CarriersRepository(prismaService),
    new VehicleAttachmentsRepository(prismaService),
    {} as StorageService,
    teamsRepo,
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
  );

  const ids = { users: [] as string[], carrier: '', team: '', vehicles: [] as string[] };
  const who = { op: '', p1: '', p2: '', lider: '', admin: '' };
  let admin: ReturnType<typeof makeAuthUser>;
  let lider: ReturnType<typeof makeAuthUser>;
  let opiekun: ReturnType<typeof makeAuthUser>;

  async function user(
    tag: string,
    role: 'planista' | 'opiekun' | 'przewoznik' | 'admin',
    extra: { lider?: boolean; liderId?: string } = {},
  ): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag, ...extra },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  /** A vehicle led by p1, in his team, with its open `create` journal row. */
  async function vehicleWithPlanner(plate: string): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId: ids.carrier,
        plateNumber: n(plate),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        gb: true,
        it: true,
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
        plannerId: who.p1,
        dispatchTeamId: ids.team,
      },
      select: { id: true },
    });
    ids.vehicles.push(v.id);
    await prisma.vehiclePlannerAssignment.create({
      data: { vehicleId: v.id, plannerId: who.p1, validFrom: new Date(Date.now() - 86_400_000), source: 'create', actorId: who.op },
    });
    return v.id;
  }

  /** A pending request p1 → p2 filed by the opiekun. */
  async function pendingTransfer(vehicleId: string): Promise<string> {
    const t = await prisma.vehiclePlannerTransfer.create({
      data: {
        vehicleId,
        fromPlannerId: who.p1,
        toPlannerId: who.p2,
        requestedById: who.op,
        reason: 'Zmiana regionu',
        status: 'pending',
      },
      select: { id: true },
    });
    return t.id;
  }

  function unassign(actor: ReturnType<typeof makeAuthUser>, vehicleId: string, plannerId: string) {
    return prismaService.inTransaction(() => svc.unassign(actor, vehicleId, { plannerId, reason: REASON }));
  }

  async function journal(vehicleId: string) {
    return prisma.vehiclePlannerAssignment.findMany({
      where: { vehicleId },
      orderBy: { validFrom: 'asc' },
      select: { plannerId: true, source: true, validTo: true, endedById: true, endReason: true },
    });
  }

  beforeAll(async () => {
    who.op = await user('op', 'opiekun');
    const cu = await user('car', 'przewoznik');
    who.lider = await user('lider', 'planista', { lider: true });
    who.p1 = await user('p1', 'planista', { liderId: who.lider });
    who.p2 = await user('p2', 'planista');
    who.admin = await user('admin', 'admin');
    admin = makeAuthUser('admin', { sub: who.admin, login: n('admin') });
    lider = makeAuthUser('planista', { sub: who.lider, login: n('lider'), lider: true });
    opiekun = makeAuthUser('opiekun', { sub: who.op, login: n('op') });
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu,
        opiekunId: who.op,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
      },
      select: { id: true },
    });
    ids.carrier = carrier.id;
    // p1 plans in an ACTIVE team; p2 has none (a new planista leaves the team as is).
    const team = await prisma.team.create({ data: { name: n('team') }, select: { id: true } });
    ids.team = team.id;
    await prisma.teamMember.create({ data: { teamId: team.id, userId: who.p1, kind: 'planista' } });
  });

  afterAll(async () => {
    // The journal's `transferId` is RESTRICT → journal rows first, then the
    // requests, then the vehicles (the journal would cascade anyway).
    await prisma.vehiclePlannerAssignment.deleteMany({ where: { vehicleId: { in: ids.vehicles } } });
    await prisma.vehiclePlannerTransfer.deleteMany({ where: { vehicleId: { in: ids.vehicles } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    await prisma.teamMember.deleteMany({ where: { teamId: ids.team } });
    if (ids.team) await prisma.team.deleteMany({ where: { id: ids.team } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('the lider removes his planista: no planista, team kept, row closed with who / why, pending cancelled', async () => {
    const v = await vehicleWithPlanner('MAIN');
    const transferId = await pendingTransfer(v);

    const out = await unassign(lider, v, who.p1);

    const stored = await prisma.vehicle.findUniqueOrThrow({
      where: { id: v },
      select: { plannerId: true, dispatchTeamId: true },
    });
    expect(stored).toEqual({ plannerId: null, dispatchTeamId: ids.team });
    const rows = await journal(v);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plannerId: who.p1, source: 'create', endedById: who.lider, endReason: REASON });
    expect(rows[0]?.validTo).toBeInstanceOf(Date);
    const t = await prisma.vehiclePlannerTransfer.findUniqueOrThrow({ where: { id: transferId } });
    expect(t).toMatchObject({ status: 'cancelled', decidedById: who.lider, decisionComment: null });
    expect(t.decidedAt?.getTime()).toBe(rows[0]?.validTo?.getTime());

    expect(out).toMatchObject({ currentPlannerId: null, unassign: { allowed: false, blockedBy: null } });
    expect(out.assignments[0]).toMatchObject({
      closeSource: 'unassign',
      closedBy: { id: who.lider, lider: true },
      closeReason: REASON,
    });
    expect(out.transfers[0]).toMatchObject({ id: transferId, status: 'cancelled' });

    // Again → the planista is no longer p1.
    expect(httpStatusAndCode(await rejectionOf(unassign(admin, v, who.p1)))).toEqual([
      409,
      'VEHICLE_PLANNER_CHANGED',
    ]);
  });

  it('the vehicle DTO afterwards: planner null, awaitingAssignment true, the team still there', async () => {
    const v = await vehicleWithPlanner('DTO');
    await unassign(admin, v, who.p1);
    const dto = await vehiclesSvc.getById(admin, v);
    expect(dto).toMatchObject({
      plannerId: null,
      planner: null,
      dispatchTeamId: ids.team,
      awaitingAssignment: true,
    });
  });

  it('after a removal the stage-A first assignment works: a new `assign` row, the removed row stays closed', async () => {
    const v = await vehicleWithPlanner('REASSIGN');
    await unassign(admin, v, who.p1);

    const patched = await vehiclesSvc.update(v, { plannerId: who.p2 }, [], opiekun);
    // p2 has no active team → the vehicle keeps its team (T2).
    expect(patched).toMatchObject({ plannerId: who.p2, dispatchTeamId: ids.team, awaitingAssignment: false });
    expect(await journal(v)).toEqual([
      expect.objectContaining({ plannerId: who.p1, source: 'create', endedById: who.admin, endReason: REASON }),
      expect.objectContaining({ plannerId: who.p2, source: 'assign', validTo: null, endedById: null, endReason: null }),
    ]);

    const history = await svc.history(admin, v);
    const byPlanner = Object.fromEntries(history.assignments.map((a) => [a.planner.id, a]));
    expect(byPlanner[who.p1]).toMatchObject({ closeSource: 'unassign', closedBy: { id: who.admin } });
    expect(byPlanner[who.p2]).toMatchObject({ source: 'assign', actor: { id: who.op }, closeSource: null });
    expect(history.unassign).toEqual({ allowed: true, blockedBy: null });
  });

  it('race: a second removal waits on the row lock and gets 409 once the first commits; one closed row', async () => {
    const v = await vehicleWithPlanner('RACE');

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let aWrote!: () => void;
    const aWroteP = new Promise<void>((r) => {
      aWrote = r;
    });

    // A: the whole removal inside a transaction that stays open (row lock held).
    const a = prismaService.inTransaction(async () => {
      const out = await svc.unassign(admin, v, { plannerId: who.p1, reason: REASON });
      aWrote();
      await gate;
      return out;
    });
    await aWroteP;

    // B: read the committed state (p1 still there), then waits on A's lock.
    const b = rejectionOf(unassign(lider, v, who.p1));
    await sleep(400);
    release();

    await expect(a).resolves.toMatchObject({ currentPlannerId: null });
    expect(httpStatusAndCode(await b)).toEqual([409, 'VEHICLE_PLANNER_CHANGED']);
    const rows = await journal(v);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ endedById: who.admin, endReason: REASON });
  });

  it('race: a transfer approval that holds the lock wins; the removal then sees a CHANGED planista → 409', async () => {
    const v = await vehicleWithPlanner('RACE-TR');
    const transferId = await pendingTransfer(v);

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let aWrote!: () => void;
    const aWroteP = new Promise<void>((r) => {
      aWrote = r;
    });

    const a = prismaService.inTransaction(async () => {
      const out = await svc.approve(admin, transferId, {});
      aWrote();
      await gate;
      return out;
    });
    await aWroteP;

    const b = rejectionOf(unassign(lider, v, who.p1));
    await sleep(400);
    release();

    await expect(a).resolves.toMatchObject({ status: 'approved' });
    expect(httpStatusAndCode(await b)).toEqual([409, 'VEHICLE_PLANNER_CHANGED']);
    const stored = await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } });
    expect(stored.plannerId).toBe(who.p2);
    const rows = await journal(v);
    expect(rows.map((r) => [r.source, r.endReason])).toEqual([
      ['create', null],
      ['transfer', null],
    ]);
  });
});
