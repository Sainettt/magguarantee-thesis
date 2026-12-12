// VehiclePlannerAssignmentsRepository — the 2026-11-17 additions (docs/29
// §13): closing the open row by an approved RESIGNATION links the request
// (`endTransferId`) in the same UPDATE, a direct removal does not, and
// `directRemovalMoments` finds the direct removals that may have cancelled a
// resignation (same instant).

import type { PrismaService } from '../prisma/prisma.service';
import { VehiclePlannerAssignmentsRepository, momentKey } from './vehicle-planner-assignments.repository';

const AT = new Date('2026-11-17T10:00:00.000Z');

function harness(found: Array<{ vehicleId: string; validTo: Date | null }> = []) {
  const updateMany = jest.fn(async (_a: unknown) => ({ count: 1 }));
  const findMany = jest.fn(async (_a: unknown) => found);
  const repo = new VehiclePlannerAssignmentsRepository({
    tx: { vehiclePlannerAssignment: { updateMany, findMany } },
  } as unknown as PrismaService);
  return { repo, updateMany, findMany };
}

describe('VehiclePlannerAssignmentsRepository.closeOpenByRemoval', () => {
  it('an approved resignation: validTo + endedById + endReason + endTransferId in ONE update of the open row', async () => {
    const h = harness();
    await expect(
      h.repo.closeOpenByRemoval('v-1', { at: AT, endedById: 'lider-a', endReason: 'Powód', endTransferId: 'tr-1' }),
    ).resolves.toBe(1);
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { vehicleId: 'v-1', validTo: null },
      data: { validTo: AT, endedById: 'lider-a', endReason: 'Powód', endTransferId: 'tr-1' },
    });
  });

  it('a direct removal does not touch endTransferId', async () => {
    const h = harness();
    await h.repo.closeOpenByRemoval('v-1', { at: AT, endedById: 'admin', endReason: 'Odmówił' });
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { vehicleId: 'v-1', validTo: null },
      data: { validTo: AT, endedById: 'admin', endReason: 'Odmówił' },
    });
  });
});

describe('VehiclePlannerAssignmentsRepository.directRemovalMoments', () => {
  it('one query: removal-closed rows without a resignation behind them, at exactly those instants', async () => {
    const other = new Date('2026-11-16T10:00:00.000Z');
    const h = harness([{ vehicleId: 'v-1', validTo: AT }]);
    const out = await h.repo.directRemovalMoments([
      { vehicleId: 'v-1', at: AT },
      { vehicleId: 'v-2', at: other },
    ]);
    expect(out).toEqual(new Set([momentKey('v-1', AT)]));
    expect(h.findMany).toHaveBeenCalledTimes(1);
    expect(h.findMany).toHaveBeenCalledWith({
      where: {
        endReason: { not: null },
        endTransferId: null,
        OR: [
          { vehicleId: 'v-1', validTo: AT },
          { vehicleId: 'v-2', validTo: other },
        ],
      },
      select: { vehicleId: true, validTo: true },
    });
  });

  it('no moments → no query', async () => {
    const h = harness();
    await expect(h.repo.directRemovalMoments([])).resolves.toEqual(new Set());
    expect(h.findMany).not.toHaveBeenCalled();
  });
});
