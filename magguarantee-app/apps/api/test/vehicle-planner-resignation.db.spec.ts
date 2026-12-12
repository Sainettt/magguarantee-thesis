/**
 * DB-backed proof of «Zrezygnuj z ciągnika» (user decisions 2026-11-17;
 * docs/29 §13; migration `20261117120000_planner_transfer_resignation`).
 *
 * Runs the real `PlannerTransfersService` over the real repositories and
 * Postgres, inside `PrismaService.inTransaction` — what the `@Audit`
 * interceptor opens:
 *   - filing (`POST /vehicles/:id/planner-resignation`): only the vehicle's
 *     current planista — a `resignation` row with no target, he is the author;
 *     403 for anybody else, 422 on a switched-off vehicle, 409 while a request
 *     of either kind is pending (the partial unique index covers both kinds);
 *   - approval by his lider / an admin = the stage-B removal: `plannerId =
 *     NULL`, team kept, the open journal row closed with the approver, the
 *     planista's reason and `endTransferId`, no new row, the request approved
 *     at the same instant; the author never decides; an unfinished trip → 422
 *     and nothing changes;
 *   - reject (planista stays) / cancel by the author;
 *   - the other ways it ends: a direct removal cancels it (`cancelCause =
 *     unassign` — the removal and the cancel share one timestamp in Postgres),
 *     switching the vehicle off and deleting the carrier cancel it
 *     (`deactivation`);
 *   - the three CHECKs of the migration back the api (a direct INSERT that
 *     breaks them is refused).
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema.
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
const n = (s: string): string => `RSDB-${RUN}-${s}`;
const REASON = 'Przechodzę do zespołu eksportu.';
const UNASSIGN_REASON = 'Lider zdjął planistę bezpośrednio.';

type Actor = ReturnType<typeof makeAuthUser>;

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

/** The name of the CHECK a write violated, or `null` (succeeded / failed otherwise). */
async function violatedCheck(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
  } catch (err) {
    const e = err as { meta?: { code?: string }; message?: string };
    const message = e.message ?? '';
    if (e.meta?.code !== '23514' && !/23514|check constraint/i.test(message)) return null;
    const m = /check constraint \\?"([a-z0-9_]+)\\?"/i.exec(message);
    return m?.[1] ?? 'unnamed check';
  }
  return null;
}

describeIfDb('planista resignation (real Postgres)', () => {
  const prismaService = new PrismaService();
  const vehiclesRepo = new VehiclesRepository(prismaService);
  const usersRepo = new UsersRepository(prismaService);
  const teamsRepo = new TeamsRepository(prismaService);
  const transfersRepo = new VehiclePlannerTransfersRepository(prismaService);
  const delegationStatusRepo = new VehicleDelegationStatusRepository(prismaService);
  const carriersRepo = new CarriersRepository(prismaService);
  const svc = new PlannerTransfersService(
    transfersRepo,
    new VehiclePlannerAssignmentsRepository(prismaService),
    vehiclesRepo,
    usersRepo,
    new DelegationsRepository(prismaService),
    teamsRepo,
    delegationStatusRepo,
  );
  const vehiclesSvc = new VehiclesService(
    vehiclesRepo,
    usersRepo,
    carriersRepo,
    new VehicleAttachmentsRepository(prismaService),
    {} as StorageService,
    teamsRepo,
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
    undefined,
    delegationStatusRepo,
    // docs/29 U6 — deactivation cancels the pending request.
    transfersRepo,
  );

  const ids = {
    users: [] as string[],
    carriers: [] as string[],
    team: '',
    vehicles: [] as string[],
    trailerType: '',
    trailer: '',
    driver: '',
    delegations: [] as string[],
  };
  const who = { op: '', p1: '', p2: '', lider: '', admin: '', car: '' };
  let admin: Actor;
  let lider: Actor;
  let opiekun: Actor;
  let p1: Actor;
  let p2: Actor;
  let p1AsLider: Actor;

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

  async function carrier(userId: string): Promise<string> {
    const c = await prisma.carrier.create({
      data: {
        userId,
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
    ids.carriers.push(c.id);
    return c.id;
  }

  /** A vehicle led by p1, in his team, with its open `create` journal row. */
  async function vehicleWithPlanner(plate: string, carrierId = ids.carriers[0]!): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId,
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

  /** An unfinished (`zgloszony`) trip on the vehicle. */
  async function activeTrip(vehicleId: string): Promise<string> {
    const d = await prisma.delegation.create({
      data: {
        vehicleId,
        trailerId: ids.trailer,
        driverId: ids.driver,
        carrierId: ids.carriers[0]!,
        plannerId: who.p1,
        departureAt: new Date(Date.now() + 86_400_000),
        departureCountry: 'PL',
        departurePostalCode: '00-001',
        plannedReturnAt: new Date(Date.now() + 5 * 86_400_000),
        returnCountry: 'PL',
        returnPostalCode: '00-001',
        status: 'zgloszony',
      },
      select: { id: true },
    });
    ids.delegations.push(d.id);
    return d.id;
  }

  const tx = <T>(fn: () => Promise<T>): Promise<T> => prismaService.inTransaction(fn);
  const resign = (actor: Actor, vehicleId: string, reason = REASON) =>
    tx(() => svc.requestResignation(actor, vehicleId, { reason }));

  async function journal(vehicleId: string) {
    return prisma.vehiclePlannerAssignment.findMany({
      where: { vehicleId },
      orderBy: { validFrom: 'asc' },
      select: { plannerId: true, source: true, validTo: true, endedById: true, endReason: true, endTransferId: true },
    });
  }

  async function stored(id: string) {
    return prisma.vehiclePlannerTransfer.findUniqueOrThrow({ where: { id } });
  }

  beforeAll(async () => {
    who.op = await user('op', 'opiekun');
    who.car = await user('car', 'przewoznik');
    who.lider = await user('lider', 'planista', { lider: true });
    who.p1 = await user('p1', 'planista', { liderId: who.lider });
    who.p2 = await user('p2', 'planista');
    who.admin = await user('admin', 'admin');
    admin = makeAuthUser('admin', { sub: who.admin, login: n('admin') });
    lider = makeAuthUser('planista', { sub: who.lider, login: n('lider'), lider: true });
    opiekun = makeAuthUser('opiekun', { sub: who.op, login: n('op') });
    p1 = makeAuthUser('planista', { sub: who.p1, login: n('p1') });
    p2 = makeAuthUser('planista', { sub: who.p2, login: n('p2') });
    p1AsLider = makeAuthUser('planista', { sub: who.p1, login: n('p1'), lider: true });
    const carrierId = await carrier(who.car);
    const team = await prisma.team.create({ data: { name: n('team') }, select: { id: true } });
    ids.team = team.id;
    await prisma.teamMember.create({ data: { teamId: team.id, userId: who.p1, kind: 'planista' } });
    const type = await prisma.trailerType.create({ data: { name: n('type') }, select: { id: true } });
    ids.trailerType = type.id;
    ids.trailer = (
      await prisma.trailer.create({
        data: { carrierId, trailerTypeId: type.id, plateNumber: n('TR'), sideClearance: 2.5 },
        select: { id: true },
      })
    ).id;
    ids.driver = (
      await prisma.driver.create({
        data: {
          carrierId,
          loginSlug: n('drv'),
          firstName: 'Jan',
          lastName: 'Testowy',
          phone: '+48000000000',
          idDocumentNumber: 'X',
          nationality: 'PL',
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    // RESTRICT FKs: journal rows (transferId / endTransferId) → requests →
    // trips → vehicles → fleet → carriers → users.
    await prisma.delegation.deleteMany({ where: { id: { in: ids.delegations } } });
    await prisma.vehiclePlannerAssignment.deleteMany({ where: { vehicleId: { in: ids.vehicles } } });
    await prisma.vehiclePlannerTransfer.deleteMany({ where: { vehicleId: { in: ids.vehicles } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    await prisma.driver.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    await prisma.trailer.deleteMany({ where: { carrierId: { in: ids.carriers } } });
    if (ids.trailerType) await prisma.trailerType.deleteMany({ where: { id: ids.trailerType } });
    await prisma.teamMember.deleteMany({ where: { teamId: ids.team } });
    if (ids.team) await prisma.team.deleteMany({ where: { id: ids.team } });
    await prisma.carrier.deleteMany({ where: { id: { in: ids.carriers } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  // ── filing ──

  it('the current planista files: a pending resignation with no target, he is fromPlanner and author', async () => {
    const v = await vehicleWithPlanner('FILE');
    const out = await resign(p1, v);

    expect(out).toMatchObject({
      status: 'pending',
      kind: 'resignation',
      toPlanner: null,
      fromPlanner: { id: who.p1, leader: { id: who.lider } },
      requestedBy: { id: who.p1 },
      reason: REASON,
      viewerCanCancel: true,
      approveBlockedBy: null,
      cancelCause: null,
    });
    expect(await stored(out.id)).toMatchObject({
      kind: 'resignation',
      fromPlannerId: who.p1,
      toPlannerId: null,
      requestedById: who.p1,
      status: 'pending',
    });
    // Nothing about the vehicle changes until a decision.
    const vehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } });
    expect(vehicle.plannerId).toBe(who.p1);

    // The lider's inbox carries it, decidable.
    const inbox = await svc.list(lider, { scope: 'decide', status: 'pending', vehicleId: v, limit: 50 });
    expect(inbox.items).toEqual([expect.objectContaining({ id: out.id, kind: 'resignation', viewerCanDecide: true })]);
  });

  it('anybody but the current planista → 403 PLANNER_RESIGNATION_FORBIDDEN, nothing written', async () => {
    const v = await vehicleWithPlanner('FORBID');
    for (const actor of [admin, opiekun, lider, p2]) {
      expect(httpStatusAndCode(await rejectionOf(resign(actor, v)))).toEqual([403, 'PLANNER_RESIGNATION_FORBIDDEN']);
    }
    expect(await prisma.vehiclePlannerTransfer.count({ where: { vehicleId: v } })).toBe(0);
  });

  it('one pending request of ANY kind per vehicle → 409 both ways', async () => {
    const v = await vehicleWithPlanner('PENDING');
    await tx(() => svc.request(opiekun, v, { toPlannerId: who.p2, reason: 'Zmiana regionu' }));
    expect(httpStatusAndCode(await rejectionOf(resign(p1, v)))).toEqual([409, 'PLANNER_TRANSFER_ALREADY_PENDING']);

    const v2 = await vehicleWithPlanner('PENDING2');
    await resign(p1, v2);
    expect(httpStatusAndCode(await rejectionOf(resign(p1, v2)))).toEqual([409, 'PLANNER_TRANSFER_ALREADY_PENDING']);
    expect(
      httpStatusAndCode(
        await rejectionOf(tx(() => svc.request(opiekun, v2, { toPlannerId: who.p2, reason: 'Zmiana regionu' }))),
      ),
    ).toEqual([409, 'PLANNER_TRANSFER_ALREADY_PENDING']);
    expect(await prisma.vehiclePlannerTransfer.count({ where: { vehicleId: v2 } })).toBe(1);
  });

  it('a switched-off vehicle → 422 PLANNER_TRANSFER_VEHICLE_INACTIVE (as a transfer)', async () => {
    const v = await vehicleWithPlanner('OFF');
    await prisma.vehicle.update({ where: { id: v }, data: { active: false } });
    expect(httpStatusAndCode(await rejectionOf(resign(p1, v)))).toEqual([422, 'PLANNER_TRANSFER_VEHICLE_INACTIVE']);
  });

  // ── approval = removal ──

  it('his lider approves: no planista, team kept, row closed with approver + his reason + the request, no new row', async () => {
    const v = await vehicleWithPlanner('APPROVE');
    const { id } = await resign(p1, v);

    const out = await tx(() => svc.approve(lider, id, { comment: 'Zgoda' }));
    expect(out).toMatchObject({ status: 'approved', kind: 'resignation', decidedBy: { id: who.lider } });

    expect(await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true, dispatchTeamId: true } })).toEqual({
      plannerId: null,
      dispatchTeamId: ids.team,
    });
    const rows = await journal(v);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plannerId: who.p1, source: 'create', endedById: who.lider, endReason: REASON, endTransferId: id });
    const t = await stored(id);
    expect(t).toMatchObject({ status: 'approved', decidedById: who.lider, decisionComment: 'Zgoda' });
    expect(t.decidedAt?.getTime()).toBe(rows[0]?.validTo?.getTime());

    const history = await svc.history(admin, v);
    expect(history).toMatchObject({ currentPlannerId: null, resign: { allowed: false, blockedBy: null, activeTrip: false } });
    expect(history.assignments[0]).toMatchObject({
      closeSource: 'resignation',
      closedBy: { id: who.lider },
      closeReason: REASON,
      closeTransfer: { id, requestedBy: { id: who.p1 }, decidedBy: { id: who.lider }, decisionComment: 'Zgoda' },
    });
    // He has lost the vehicle (U11, as after a removal).
    expect(httpStatusAndCode(await rejectionOf(svc.history(p1, v)))[0]).toBe(403);
  });

  it('an admin approves it too', async () => {
    const v = await vehicleWithPlanner('APPROVE-ADM');
    const { id } = await resign(p1, v);
    await tx(() => svc.approve(admin, id, {}));
    expect((await journal(v))[0]).toMatchObject({ endedById: who.admin, endTransferId: id });
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } })).plannerId).toBeNull();
  });

  it('the author never decides it (403), even with the lider flag', async () => {
    const v = await vehicleWithPlanner('AUTHOR');
    const { id } = await resign(p1, v);
    for (const actor of [p1, p1AsLider]) {
      expect(httpStatusAndCode(await rejectionOf(tx(() => svc.approve(actor, id, {}))))).toEqual([
        403,
        'PLANNER_TRANSFER_NOT_DECIDER',
      ]);
    }
    expect((await stored(id)).status).toBe('pending');
  });

  it('an unfinished trip → 422 VEHICLE_HAS_ACTIVE_DELEGATION and nothing changes; it can still be rejected', async () => {
    const v = await vehicleWithPlanner('TRIP');
    await activeTrip(v);
    const filed = await resign(p1, v);
    // Filing is not refused — the approval is.
    expect(filed.approveBlockedBy).toBe('active_trip');

    expect(httpStatusAndCode(await rejectionOf(tx(() => svc.approve(lider, filed.id, {}))))).toEqual([
      422,
      'VEHICLE_HAS_ACTIVE_DELEGATION',
    ]);
    expect(await stored(filed.id)).toMatchObject({ status: 'pending', decidedAt: null });
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } })).plannerId).toBe(who.p1);
    expect(await journal(v)).toEqual([expect.objectContaining({ validTo: null, endReason: null, endTransferId: null })]);

    await tx(() => svc.reject(lider, filed.id, { reason: 'Najpierw dokończ trasę' }));
    expect((await stored(filed.id)).status).toBe('rejected');
  });

  // ── reject / cancel ──

  it('his lider rejects it: the planista stays, the journal row stays open', async () => {
    const v = await vehicleWithPlanner('REJECT');
    const { id } = await resign(p1, v);
    const out = await tx(() => svc.reject(lider, id, { reason: 'Brak zastępstwa' }));
    expect(out).toMatchObject({ status: 'rejected', decisionComment: 'Brak zastępstwa' });
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } })).plannerId).toBe(who.p1);
    expect((await journal(v))[0]?.validTo).toBeNull();
  });

  it('the author cancels it while pending (cancelCause author) and may file again', async () => {
    const v = await vehicleWithPlanner('CANCEL');
    const { id } = await resign(p1, v);
    const out = await tx(() => svc.cancel(p1, id));
    expect(out).toMatchObject({ status: 'cancelled', decidedBy: { id: who.p1 }, cancelCause: 'author' });
    await expect(resign(p1, v)).resolves.toMatchObject({ status: 'pending' });
  });

  // ── the other ways it ends ──

  it('a DIRECT removal by his lider cancels it at the same instant → cancelCause unassign', async () => {
    const v = await vehicleWithPlanner('UNASSIGN');
    const { id } = await resign(p1, v);

    const out = await tx(() => svc.unassign(lider, v, { plannerId: who.p1, reason: UNASSIGN_REASON }));

    const t = await stored(id);
    expect(t).toMatchObject({ status: 'cancelled', decidedById: who.lider, decisionComment: null });
    const rows = await journal(v);
    expect(rows[0]).toMatchObject({ endedById: who.lider, endReason: UNASSIGN_REASON, endTransferId: null });
    expect(t.decidedAt?.getTime()).toBe(rows[0]?.validTo?.getTime());
    expect(out.assignments[0]).toMatchObject({ closeSource: 'unassign', closeTransfer: null });
    expect(out.transfers.find((x) => x.id === id)).toMatchObject({ status: 'cancelled', cancelCause: 'unassign' });

    // Read back through Postgres timestamps — the planista's «Moje wnioski».
    const mine = await svc.list(p1, { scope: 'mine', status: 'cancelled', vehicleId: v, limit: 50 });
    expect(mine.items).toEqual([expect.objectContaining({ id, cancelCause: 'unassign' })]);
  });

  it('switching the vehicle off cancels it (decidedBy = who) → cancelCause deactivation; the planista stays', async () => {
    const v = await vehicleWithPlanner('DEACT');
    const { id } = await resign(p1, v);
    await tx(() => vehiclesSvc.deactivate(v, opiekun));

    expect(await stored(id)).toMatchObject({ status: 'cancelled', decidedById: who.op });
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v }, select: { plannerId: true } })).plannerId).toBe(who.p1);
    const mine = await svc.list(p1, { scope: 'mine', status: 'cancelled', vehicleId: v, limit: 50 });
    expect(mine.items).toEqual([expect.objectContaining({ id, cancelCause: 'deactivation' })]);
  });

  it('archiving the carrier cancels it too (the fleet goes with it, docs/39)', async () => {
    const carUser = await user('car2', 'przewoznik');
    const carrierId = await carrier(carUser);
    const v = await vehicleWithPlanner('CARDEL', carrierId);
    const { id } = await resign(p1, v);
    await tx(() => carriersRepo.archive(carrierId, who.admin, new Date()));

    expect(await stored(id)).toMatchObject({ status: 'cancelled', decidedById: who.admin });
  });

  // ── the CHECKs behind the api ──

  it('the migration CHECKs refuse a resignation with a target, one filed by somebody else, and endTransferId without endReason', async () => {
    const v = await vehicleWithPlanner('CHECKS');
    const base = { vehicleId: v, fromPlannerId: who.p1, reason: 'X powód', status: 'pending' as const };
    await expect(
      violatedCheck(
        prisma.vehiclePlannerTransfer.create({
          data: { ...base, kind: 'resignation', toPlannerId: who.p2, requestedById: who.p1 },
        }),
      ),
    ).resolves.toBe('vehicle_planner_transfer_kind_target');
    await expect(
      violatedCheck(
        prisma.vehiclePlannerTransfer.create({ data: { ...base, kind: 'transfer', toPlannerId: null, requestedById: who.op } }),
      ),
    ).resolves.toBe('vehicle_planner_transfer_kind_target');
    await expect(
      violatedCheck(
        prisma.vehiclePlannerTransfer.create({ data: { ...base, kind: 'resignation', toPlannerId: null, requestedById: who.lider } }),
      ),
    ).resolves.toBe('vehicle_planner_transfer_resignation_by_planner');

    const { id } = await resign(p1, v);
    await expect(
      violatedCheck(
        prisma.vehiclePlannerAssignment.updateMany({
          where: { vehicleId: v, validTo: null },
          data: { validTo: new Date(), endTransferId: id },
        }),
      ),
    ).resolves.toBe('vehicle_planner_assignment_end_transfer_has_reason');
  });
});
