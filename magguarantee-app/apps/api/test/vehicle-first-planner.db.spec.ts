/**
 * DB-backed proof of the FIRST planista of a vehicle created without one
 * (stage A «Machine without a planista and a team», user decisions
 * 2026-11-13; migration `20261113160000_planner_assignment_source_assign`).
 *
 * Runs the real `VehiclesService.update` (`PATCH /vehicles/:id`) over the real
 * repositories and Postgres:
 *   - the first assignment writes `Vehicle.plannerId`, opens ONE journal row
 *     `source = assign` (`actorId` = the caller, `transferId` NULL — CHECK
 *     `vehicle_planner_assignment_transfer_link` accepts it, `validTo` NULL)
 *     and brings the planista's ACTIVE team along (T2) — one transaction;
 *   - a second PATCH with `plannerId` is the old 422
 *     `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER`, nothing written;
 *   - a RACE: PATCH A holds its transaction open after the conditional write,
 *     PATCH B read the vehicle before A committed (still without a planista)
 *     and its `UPDATE … WHERE "plannerId" IS NULL` matches nothing once A
 *     commits → 409 `VEHICLE_PLANNER_ALREADY_ASSIGNED`; exactly one journal
 *     row, A's planista;
 *   - a vehicle created without a planista has no journal rows.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema (the enum value `assign` must exist).
 */

import { prisma } from '@magguarantee/database';

import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { StorageService } from '../src/modules/storage/storage.service';
import { TeamsRepository } from '../src/modules/teams/teams.repository';
import { UsersRepository } from '../src/modules/users/users.repository';
import { VehicleAttachmentsRepository } from '../src/modules/vehicles/vehicle-attachments.repository';
import { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';
import { VehiclesService } from '../src/modules/vehicles/vehicles.service';
import { makeAuthUser } from '../src/common/testing/make-auth-user';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `FPDB-${RUN}-${s}`;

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

describeIfDb('first planista of a vehicle without one (real Postgres)', () => {
  const prismaService = new PrismaService();
  const svc = new VehiclesService(
    new VehiclesRepository(prismaService),
    new UsersRepository(prismaService),
    new CarriersRepository(prismaService),
    new VehicleAttachmentsRepository(prismaService),
    {} as StorageService,
    new TeamsRepository(prismaService),
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
  );

  const ids = { users: [] as string[], carrier: '', team: '', vehicles: [] as string[] };
  let actor: ReturnType<typeof makeAuthUser>;

  async function user(tag: string, role: 'planista' | 'opiekun' | 'przewoznik'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  /** A vehicle created WITHOUT a planista and a team (stage A create). */
  async function vehicle(plate: string): Promise<string> {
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
      },
      select: { id: true },
    });
    ids.vehicles.push(v.id);
    return v.id;
  }

  async function journal(vehicleId: string) {
    return prisma.vehiclePlannerAssignment.findMany({
      where: { vehicleId },
      select: { plannerId: true, source: true, actorId: true, transferId: true, validTo: true },
    });
  }

  let p1 = '';
  let p2 = '';

  beforeAll(async () => {
    const op = await user('op', 'opiekun');
    const cu = await user('car', 'przewoznik');
    p1 = await user('p1', 'planista');
    p2 = await user('p2', 'planista');
    actor = makeAuthUser('opiekun', { sub: op, login: n('op') });
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu,
        opiekunId: op,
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
    // p1 plans in an ACTIVE team — the vehicle follows him (T2); p2 has none.
    const team = await prisma.team.create({ data: { name: n('team') }, select: { id: true } });
    ids.team = team.id;
    await prisma.teamMember.create({ data: { teamId: team.id, userId: p1, kind: 'planista' } });
  });

  afterAll(async () => {
    // Journal rows go with the vehicle (FK ON DELETE CASCADE).
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    await prisma.teamMember.deleteMany({ where: { teamId: ids.team } });
    if (ids.team) await prisma.team.deleteMany({ where: { id: ids.team } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('a vehicle created without a planista has no journal rows', async () => {
    const v = await vehicle('EMPTY');
    expect(await journal(v)).toEqual([]);
  });

  it('first assignment: planista + `assign` row by the caller + his active team, in one go', async () => {
    const v = await vehicle('FIRST');
    const out = await svc.update(v, { plannerId: p1 }, [], actor);

    expect(out).toMatchObject({ plannerId: p1, dispatchTeamId: ids.team, awaitingAssignment: false });
    const stored = await prisma.vehicle.findUniqueOrThrow({
      where: { id: v },
      select: { plannerId: true, dispatchTeamId: true },
    });
    expect(stored).toEqual({ plannerId: p1, dispatchTeamId: ids.team });
    expect(await journal(v)).toEqual([
      { plannerId: p1, source: 'assign', actorId: actor.sub, transferId: null, validTo: null },
    ]);
  });

  it('a second PATCH with plannerId → 422 VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER, nothing written', async () => {
    const v = await vehicle('SECOND');
    await svc.update(v, { plannerId: p1 }, [], actor);

    for (const plannerId of [p2, p1, null]) {
      const err = await rejectionOf(svc.update(v, { plannerId, notes: 'x' }, [], actor));
      expect(httpStatusAndCode(err)).toEqual([422, 'VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER']);
    }
    const stored = await prisma.vehicle.findUniqueOrThrow({
      where: { id: v },
      select: { plannerId: true, notes: true },
    });
    expect(stored).toEqual({ plannerId: p1, notes: null });
    expect(await journal(v)).toHaveLength(1);
  });

  it('race: the PATCH that read the vehicle before the other committed → 409, one journal row', async () => {
    const v = await vehicle('RACE');

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let aWrote!: () => void;
    const aWroteP = new Promise<void>((r) => {
      aWrote = r;
    });

    // A: the whole PATCH inside an outer transaction that stays open (its row
    // lock held) until `gate` opens. `gpsLink.transaction` joins it.
    const a = prismaService.inTransaction(async () => {
      const out = await svc.update(v, { plannerId: p1 }, [], actor);
      aWrote();
      await gate;
      return out;
    });
    await aWroteP;

    // B: reads the committed state (no planista yet), then its conditional
    // UPDATE waits on A's lock and matches nothing once A commits.
    const b = rejectionOf(svc.update(v, { plannerId: p2 }, [], actor));
    await sleep(400);
    release();

    await expect(a).resolves.toMatchObject({ plannerId: p1 });
    expect(httpStatusAndCode(await b)).toEqual([409, 'VEHICLE_PLANNER_ALREADY_ASSIGNED']);

    const stored = await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } });
    expect(stored.plannerId).toBe(p1);
    expect(await journal(v)).toEqual([
      { plannerId: p1, source: 'assign', actorId: actor.sub, transferId: null, validTo: null },
    ]);
  });

  it('a planista without an active team: the team stays manual (here: none — still awaiting)', async () => {
    const v = await vehicle('NOTEAM');
    const out = await svc.update(v, { plannerId: p2 }, [], actor);
    expect(out).toMatchObject({ plannerId: p2, dispatchTeamId: null, awaitingAssignment: true });
  });
});
