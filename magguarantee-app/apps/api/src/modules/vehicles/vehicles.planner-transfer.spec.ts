// docs/29 — the vehicles side of the planner transfer:
//  - R1: `PATCH /vehicles/:id` refuses `plannerId` for EVERY role with 422
//    `VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER` on a vehicle that HAS a
//    planista (service; until 2026-11-13 the Zod refine refused it for all);
//  - R7: `POST /vehicles` opens the `create` row of the planista journal in
//    the same insert (validFrom = createdAt, actor = creator);
//  - U6: switching a vehicle off (deactivate / PATCH active=false /
//    soft-delete) cancels its pending transfer request, closed by the caller.

import 'reflect-metadata';

import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  UpdateVehicleSchema,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER,
} from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { TeamsRepository } from '../teams/teams.repository';
import type { UsersRepository } from '../users/users.repository';
import type { VehicleAttachmentsRepository } from './vehicle-attachments.repository';
import type { VehicleDailyKmService } from './vehicle-daily-km.service';
import type { VehiclePlannerTransfersRepository } from './vehicle-planner-transfers.repository';
import { VehiclesController } from './vehicles.controller';
import { VehiclesRepository, type VehicleRow } from './vehicles.repository';
import { VehiclesService } from './vehicles.service';
import type { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import { InMemoryGpsDevicesRepository } from '../gps-devices/testing/in-memory-gps-devices.repository';
import { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';

const NOW = new Date('2026-09-28T10:00:00.000Z');

function user(role: AuthUser['role'], sub = `u-${role}`): AuthUser {
  return makeAuthUser(role, { sub, login: role, email: `${role}@example.com`, name: role, mustChangePassword: false });
}

function makeVehicle(overrides: Partial<VehicleRow> = {}): VehicleRow {
  return {
    pendingFields: [],
    id: 'v-1',
    carrierId: 'c-1',
    plateNumber: 'WA0001',
    active: true,
    notes: null,
    certificateL: true,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    gb: true,
    it: true,
    fr: false,
    agreement: null,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDevice: null,
    sideNumber: null,
    lastDroveAt: null,
    plannerId: 'p-1',
    planner: { id: 'p-1', login: 'plan', name: 'Plan', team: null },
    dispatchTeamId: null,
    dispatchTeam: null,
    carrier: { id: 'c-1', login: 'pwz', name: 'Pwz' },
    opiekun: { id: 'op-1', login: 'op', name: 'Op' },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

// ── R1 — PATCH refuses plannerId on a vehicle that has one ──
// Revised 2026-11-13 (stage A): the schema no longer refuses the key — the
// service does, on the stored row (a vehicle WITHOUT a planista takes its
// first one; vehicles.service.spec «first planista via PATCH»).

describe('PATCH /vehicles/:id — plannerId (docs/29 R1, revised 2026-11-13)', () => {
  const pipe = new ZodValidationPipe(UpdateVehicleSchema);
  const meta = { type: 'body' as const };
  const UUID = '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f';

  it.each([
    ['a uuid', UUID],
    ['null', null],
  ])('the pipe passes %s through to the service', (_label, value) => {
    expect(pipe.transform({ notes: 'x', plannerId: value }, meta)).toEqual({ notes: 'x', plannerId: value });
  });

  it('a malformed value is a plain 400 (no business code any more)', () => {
    expect(() => pipe.transform({ plannerId: 'whatever' }, meta)).toThrow(BadRequestException);
  });

  it('a body without plannerId passes and the output never carries it', () => {
    const out = pipe.transform({ notes: 'x' }, meta) as Record<string, unknown>;
    expect(out).toEqual({ notes: 'x' });
    expect('plannerId' in out).toBe(false);
  });

  it('the controller hands a multipart plannerId to the service (which decides)', async () => {
    const update = jest.fn(async () => ({}));
    const controller = new VehiclesController(
      { update } as unknown as VehiclesService,
      {} as VehicleDailyKmService,
      fakeDataFillMode(),
    );
    const admin = user('admin');
    await controller.update(admin, 'v-1', { plannerId: UUID, notes: 'x' }, {});
    expect(update).toHaveBeenCalledWith('v-1', { plannerId: UUID, notes: 'x' }, [], admin);
  });

  it('applies to admin too: a vehicle WITH a planista → 422 VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER, nothing written', async () => {
    const update = jest.fn();
    const vehicles = {
      findById: jest.fn(async () => makeVehicle({ plannerId: 'p-1' })),
      update,
    } as unknown as VehiclesRepository;
    const svc = new VehiclesService(
      vehicles,
      {} as UsersRepository,
      {} as CarriersRepository,
      {} as VehicleAttachmentsRepository,
      {} as StorageService,
      { findPlannerTeam: jest.fn(async () => null) } as unknown as TeamsRepository,
      new VehicleGpsLinkService(new InMemoryGpsDevicesRepository() as unknown as GpsDevicesRepository),
    );
    for (const plannerId of [UUID, 'p-1', null]) {
      try {
        await svc.update('v-1', { plannerId }, [], user('admin'));
        throw new Error('expected a 422');
      } catch (err) {
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        const body = (err as UnprocessableEntityException).getResponse() as {
          extensions?: { code?: string };
        };
        expect(body.extensions?.code).toBe(VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER);
      }
    }
    expect(update).not.toHaveBeenCalled();
  });
});

// ── R7 — create opens the journal ────────────────────────────

describe('VehiclesRepository.create — the `create` journal row (docs/29 R7)', () => {
  function capture(): { repo: VehiclesRepository; create: jest.Mock } {
    const create = jest.fn(async (args: { data: Record<string, unknown> }) => ({
      ...makeVehicle(),
      ...args.data,
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      planner: null,
      dispatchTeam: null,
      carrier: null,
      attachments: [],
    }));
    const prisma = { tx: { vehicle: { create } } } as unknown as PrismaService;
    return { repo: new VehiclesRepository(prisma), create };
  }

  const base = {
    carrierId: 'c-1',
    plateNumber: 'WA0009',
    certificateL: true,
    euro: 'VI' as const,
    type: 'STD' as const,
  };

  it('nests a `create` row: planner = the vehicle planista, validFrom = createdAt, actor = creator', async () => {
    const { repo, create } = capture();
    await repo.create({ ...base, plannerId: 'p-1', createdById: 'u-admin' });
    const data = (create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    const nested = (data.plannerAssignments as { create: Record<string, unknown> }).create;
    expect(nested).toEqual({
      plannerId: 'p-1',
      validFrom: data.createdAt,
      source: 'create',
      actorId: 'u-admin',
    });
    expect(data.createdAt).toBeInstanceOf(Date);
    expect(data.plannerId).toBe('p-1');
  });

  it('no planista → no journal row', async () => {
    const { repo, create } = capture();
    await repo.create({ ...base, plannerId: null });
    const data = (create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.plannerAssignments).toBeUndefined();
  });
});

// ── Stage A (2026-11-13) — the first planista: conditional write + `assign` row ──

describe('VehiclesRepository.assignFirstPlanner (stage A)', () => {
  function capture(count: number) {
    const updateMany = jest.fn(async () => ({ count }));
    const create = jest.fn(async () => ({}));
    const prisma = {
      tx: { vehicle: { updateMany }, vehiclePlannerAssignment: { create } },
    } as unknown as PrismaService;
    return { repo: new VehiclesRepository(prisma), updateMany, create };
  }
  const AT = new Date('2026-11-13T09:00:00.000Z');

  it('matches only a vehicle without a planista and opens an `assign` row (no request)', async () => {
    const { repo, updateMany, create } = capture(1);
    await expect(
      repo.assignFirstPlanner('v-1', { plannerId: 'p-1', actorId: 'u-op', at: AT }),
    ).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'v-1', plannerId: null },
      data: { plannerId: 'p-1' },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        vehicleId: 'v-1',
        plannerId: 'p-1',
        validFrom: AT,
        validTo: null,
        source: 'assign',
        actorId: 'u-op',
      },
    });
  });

  it('a vehicle that already has one (lost race) → false, no journal row', async () => {
    const { repo, create } = capture(0);
    await expect(
      repo.assignFirstPlanner('v-1', { plannerId: 'p-1', actorId: 'u-op', at: AT }),
    ).resolves.toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});

// ── U6 — switching the vehicle off cancels its pending request ──

describe('VehiclesService — deactivation cancels the pending transfer (docs/29 U6)', () => {
  function build(vehicle: VehicleRow): {
    svc: VehiclesService;
    cancelPending: jest.Mock;
  } {
    const rows = new Map([[vehicle.id, vehicle]]);
    const vehicles = {
      findById: jest.fn(async (id: string) => rows.get(id) ?? null),
      setActive: jest.fn(async (id: string, active: boolean) => {
        const next = { ...rows.get(id)!, active };
        rows.set(id, next);
        return next;
      }),
      update: jest.fn(async (id: string, patch: Partial<VehicleRow>) => {
        const next = { ...rows.get(id)!, ...patch };
        rows.set(id, next);
        return next;
      }),
      softDelete: jest.fn(async () => undefined),
    } as unknown as VehiclesRepository;
    const cancelPending = jest.fn(async () => 1);
    const transfers = {
      cancelPendingForVehicle: cancelPending,
    } as unknown as VehiclePlannerTransfersRepository;
    const svc = new VehiclesService(
      vehicles,
      {} as UsersRepository,
      {} as CarriersRepository,
      { softDelete: jest.fn() } as unknown as VehicleAttachmentsRepository,
      {} as StorageService,
      // T2 — the vehicle's planista has no team here: the team stays manual.
      { findPlannerTeam: jest.fn(async () => null) } as unknown as TeamsRepository,
      new VehicleGpsLinkService(new InMemoryGpsDevicesRepository() as unknown as GpsDevicesRepository),
      undefined,
      undefined,
      transfers,
    );
    return { svc, cancelPending };
  }

  async function inAudit<T>(fn: () => Promise<T>): Promise<AuditContextStore> {
    const store: AuditContextStore = {
      actor: { userId: 'u-opiekun', userRole: 'opiekun' },
      ipAddress: null,
    };
    await AuditContext.run(store, fn);
    return store;
  }

  it('POST /:id/deactivate cancels it, closed by the caller, and notes it in the audit row', async () => {
    const { svc, cancelPending } = build(makeVehicle());
    const store = await inAudit(() => svc.deactivate('v-1', user('opiekun')));
    expect(cancelPending).toHaveBeenCalledWith('v-1', 'u-opiekun', expect.any(Date));
    expect(store.metadata).toMatchObject({ cancelledPlannerTransfers: 1 });
  });

  it('PATCH active=false cancels it too', async () => {
    const { svc, cancelPending } = build(makeVehicle());
    await svc.update('v-1', { active: false }, [], user('admin', 'u-adm'));
    expect(cancelPending).toHaveBeenCalledWith('v-1', 'u-adm', expect.any(Date));
  });

  it('a PATCH that keeps the vehicle on does not touch the request', async () => {
    const { svc, cancelPending } = build(makeVehicle());
    await svc.update('v-1', { notes: 'x' }, [], user('admin'));
    await svc.update('v-1', { active: true }, [], user('admin'));
    expect(cancelPending).not.toHaveBeenCalled();
  });

  it('soft-delete cancels it (a removed vehicle can never be handed over)', async () => {
    const { svc, cancelPending } = build(makeVehicle());
    await svc.softDelete('v-1', user('admin', 'u-adm'));
    expect(cancelPending).toHaveBeenCalledWith('v-1', 'u-adm', expect.any(Date));
  });
});
