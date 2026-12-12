// VehiclePlannerTransfersRepository — the 2026-11-17 writes and reads of the
// request `kind` (docs/29 §13, migration
// 20261117120000_planner_transfer_resignation): a resignation is INSERTed so
// that both CHECKs of the kind hold by construction, a transfer says its kind
// explicitly, and a row without a target flattens to `toPlanner: null`.
// The DB-level behaviour (partial unique across kinds, CHECKs) is proven in
// `test/vehicle-planner-resignation.db.spec.ts`.

import type { PrismaService } from '../prisma/prisma.service';
import { VehiclePlannerTransfersRepository } from './vehicle-planner-transfers.repository';

const NOW = new Date('2026-11-17T08:00:00.000Z');

function prismaRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  const person = (id: string) => ({ id, login: id, name: null, role: 'planista', lider: false });
  return {
    id: 'tr-1',
    vehicleId: 'v-1',
    kind: 'resignation',
    fromPlannerId: 'p-old',
    toPlannerId: null,
    requestedById: 'p-old',
    status: 'pending',
    reason: 'Powód',
    decisionComment: null,
    decidedById: null,
    decidedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    vehicle: {
      id: 'v-1',
      plateNumber: 'WA0001',
      sideNumber: null,
      active: true,
      carrierId: 'c-1',
      carrier: { id: 'c-1', user: { login: 'pwz', name: 'Pwz' } },
      dispatchTeam: null,
    },
    fromPlanner: { ...person('p-old'), liderId: 'lider-a', liderUser: { id: 'lider-a', login: 'lider-a', name: null } },
    toPlanner: null,
    requestedBy: person('p-old'),
    decidedBy: null,
    ...over,
  };
}

function harness(row: Record<string, unknown>) {
  const create = jest.fn(async (_a: unknown) => row);
  const updateMany = jest.fn(async (_a: unknown) => ({ count: 1 }));
  const repo = new VehiclePlannerTransfersRepository({
    tx: { vehiclePlannerTransfer: { create, updateMany } },
  } as unknown as PrismaService);
  return { repo, create, updateMany };
}

describe('VehiclePlannerTransfersRepository.createResignation', () => {
  it('writes kind resignation, NO target, and the planista as both fromPlanner and author', async () => {
    const h = harness(prismaRow());
    const out = await h.repo.createResignation({ vehicleId: 'v-1', plannerId: 'p-old', reason: 'Powód' });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        vehicleId: 'v-1',
        kind: 'resignation',
        fromPlannerId: 'p-old',
        toPlannerId: null,
        requestedById: 'p-old',
        reason: 'Powód',
        status: 'pending',
      },
    });
    expect(out).toMatchObject({ kind: 'resignation', toPlannerId: null, toPlanner: null, fromPlannerId: 'p-old' });
    expect(out.fromPlanner).toMatchObject({ liderId: 'lider-a', leader: { id: 'lider-a' } });
  });
});

describe('VehiclePlannerTransfersRepository.create (a transfer)', () => {
  it('says its kind explicitly and flattens the target with his ACTIVE team', async () => {
    const h = harness(
      prismaRow({
        kind: 'transfer',
        toPlannerId: 'p-new',
        requestedById: 'op-1',
        toPlanner: {
          id: 'p-new',
          login: 'p-new',
          name: null,
          role: 'planista',
          lider: false,
          teamMemberships: [{ team: { id: 'team-b', name: '1.2.5', active: true } }],
        },
      }),
    );
    const out = await h.repo.create({
      vehicleId: 'v-1',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-new',
      requestedById: 'op-1',
      reason: 'Powód',
    });
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({ data: { kind: 'transfer', toPlannerId: 'p-new', status: 'pending' } });
    expect(out).toMatchObject({ kind: 'transfer', toPlanner: { id: 'p-new', team: { id: 'team-b', name: '1.2.5' } } });
  });
});

describe('VehiclePlannerTransfersRepository.cancelPendingForVehicle', () => {
  it('is kind-agnostic: the pending request of the vehicle, whatever its kind', async () => {
    const h = harness(prismaRow());
    await expect(h.repo.cancelPendingForVehicle('v-1', 'lider-a', NOW)).resolves.toBe(1);
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { vehicleId: 'v-1', status: 'pending' },
      data: { status: 'cancelled', decidedAt: NOW, decidedById: 'lider-a', decisionComment: null },
    });
  });
});
