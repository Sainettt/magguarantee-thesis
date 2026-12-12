// VehicleDelegationStatusRepository.vehicleIdsInRoute — the `w_trasie` read
// behind Kontrola A1 and `GET /vehicles?inRoute=` (docs/31 §3 п. 2: strictly
// that status, `zgloszony` / `gotowy` do not count). One query per id set.
// Plus `getByVehicleIds` with the watchdog's active outing (docs/33 §4.3).

import type { PrismaService } from '../prisma/prisma.service';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';

function harness(rows: Array<{ vehicleId: string }> = []) {
  const findMany = jest.fn(async (_a: unknown) => rows);
  const repo = new VehicleDelegationStatusRepository({
    tx: { delegation: { findMany } },
  } as unknown as PrismaService);
  return { repo, findMany };
}

describe('VehicleDelegationStatusRepository.vehicleIdsInRoute', () => {
  it('one query: live delegations in status w_trasie, distinct vehicles, de-duplicated ids', async () => {
    const h = harness([{ vehicleId: 'v-1' }]);
    await expect(h.repo.vehicleIdsInRoute(['v-1', 'v-2', 'v-1'])).resolves.toEqual(new Set(['v-1']));
    expect(h.findMany).toHaveBeenCalledTimes(1);
    expect(h.findMany).toHaveBeenCalledWith({
      where: { vehicleId: { in: ['v-1', 'v-2'] }, status: 'w_trasie', deletedAt: null },
      select: { vehicleId: true },
      distinct: ['vehicleId'],
    });
  });

  it('an empty id set reads nothing', async () => {
    const h = harness();
    await expect(h.repo.vehicleIdsInRoute([])).resolves.toEqual(new Set());
    expect(h.findMany).not.toHaveBeenCalled();
  });
});

// docs/33 stage 3a — `getByVehicleIds` also carries the active outing as the
// Guarantee Watchdog reads it (status + planned departure) for Kontrola A5,
// next to the unchanged `hasActiveDelegation` boolean (decision 15).
describe('VehicleDelegationStatusRepository.getByVehicleIds', () => {
  function statusHarness(
    active: Array<{ id: string; vehicleId: string; status: string; departureAt: Date }>,
  ) {
    const findMany = jest.fn(async (_a: unknown) => active);
    const groupBy = jest.fn(async (_a: unknown) => [
      { vehicleId: 'v-1', _max: { actualReturnAt: new Date('2026-11-05T15:00:00.000Z') } },
    ]);
    const repo = new VehicleDelegationStatusRepository({
      tx: { delegation: { findMany, groupBy } },
    } as unknown as PrismaService);
    return { repo, findMany, groupBy };
  }

  it('one read of live active outings with status + planned departure; boolean and outing agree', async () => {
    const departureAt = new Date('2026-11-22T23:30:00.000Z');
    const h = statusHarness([{ id: 'd-1', vehicleId: 'v-1', status: 'zgloszony', departureAt }]);

    const map = await h.repo.getByVehicleIds(['v-1', 'v-2', 'v-1']);

    expect(h.findMany).toHaveBeenCalledTimes(1);
    expect(h.findMany).toHaveBeenCalledWith({
      where: {
        vehicleId: { in: ['v-1', 'v-2'] },
        status: { in: ['zgloszony', 'gotowy', 'w_trasie'] },
        deletedAt: null,
      },
      select: { id: true, vehicleId: true, status: true, departureAt: true },
    });
    expect(map.get('v-1')).toEqual({
      hasActiveDelegation: true,
      activeDelegation: { status: 'zgloszony', departureAt },
      lastReturnAt: new Date('2026-11-05T15:00:00.000Z'),
    });
    expect(map.get('v-2')).toEqual({
      hasActiveDelegation: false,
      activeDelegation: null,
      lastReturnAt: null,
    });
  });

  it('several active rows of one vehicle (anomaly) collapse to the watchdog pick — w_trasie first', async () => {
    const h = statusHarness([
      { id: 'd-zgl', vehicleId: 'v-1', status: 'zgloszony', departureAt: new Date('2026-11-02T08:00:00Z') },
      { id: 'd-route', vehicleId: 'v-1', status: 'w_trasie', departureAt: new Date('2026-12-01T08:00:00Z') },
    ]);

    const map = await h.repo.getByVehicleIds(['v-1']);

    expect(map.get('v-1')?.activeDelegation).toEqual({
      status: 'w_trasie',
      departureAt: new Date('2026-12-01T08:00:00Z'),
    });
  });

  it('an empty id set reads nothing', async () => {
    const h = statusHarness([]);
    await expect(h.repo.getByVehicleIds([])).resolves.toEqual(new Map());
    expect(h.findMany).not.toHaveBeenCalled();
    expect(h.groupBy).not.toHaveBeenCalled();
  });
});

// docs/34 §2, decisions 6, 15 — «w wyjeździe» on day D for the Frame import:
// ACTUAL dates only (w_trasie / zjechal), departure and return days inclusive,
// wall-clock-labelled `actual*` compared with D at 00:00Z as is.
describe('VehicleDelegationStatusRepository.vehicleIdsOnTripOnDay', () => {
  const day = new Date('2026-11-05T00:00:00.000Z');

  it('one query: live w_trasie / zjechal outings that departed before D+1 and returned on/after D (or are still out)', async () => {
    const h = harness([{ vehicleId: 'v-1' }]);
    await expect(h.repo.vehicleIdsOnTripOnDay(['v-1', 'v-2', 'v-1'], day)).resolves.toEqual(new Set(['v-1']));
    expect(h.findMany).toHaveBeenCalledTimes(1);
    expect(h.findMany).toHaveBeenCalledWith({
      where: {
        vehicleId: { in: ['v-1', 'v-2'] },
        deletedAt: null,
        status: { in: ['w_trasie', 'zjechal'] },
        actualDepartureAt: { lt: new Date('2026-11-06T00:00:00.000Z') },
        OR: [{ actualReturnAt: { gte: day } }, { actualReturnAt: null, status: 'w_trasie' }],
      },
      select: { vehicleId: true },
      distinct: ['vehicleId'],
    });
  });

  it('an empty id set reads nothing', async () => {
    const h = harness();
    await expect(h.repo.vehicleIdsOnTripOnDay([], day)).resolves.toEqual(new Set());
    expect(h.findMany).not.toHaveBeenCalled();
  });
});
