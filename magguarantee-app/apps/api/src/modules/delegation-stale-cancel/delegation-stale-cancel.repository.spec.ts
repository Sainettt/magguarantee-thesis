// docs/33 §4.1 — the SQL side of the auto-cancel: which rows are candidates
// (only `zgloszony`, never restored, not deleted, departure in the past —
// `gotowy` and restored wyjazdy are never read) and the conditional cancel
// (re-checks the same predicate on write, system stamp, `auto_stale`).

import type { PrismaService } from '../prisma/prisma.service';
import { DelegationStaleCancelRepository } from './delegation-stale-cancel.repository';

const NOW = new Date('2026-11-10T05:55:00.000Z');

function rawCandidate(carrier: { company: string | null; user: { name: string | null; login: string } }) {
  return {
    id: 'd1',
    vehicleId: 'veh-1',
    carrierId: 'carrier-1',
    plannerId: 'plan-1',
    departureAt: new Date('2026-11-06T07:00:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    driverNameSnapshot: 'Jan Kowalski',
    vehicle: { plateNumber: 'WGM1234', sideNumber: '117' },
    carrier,
  };
}

describe('DelegationStaleCancelRepository.findCandidates', () => {
  it('asks only for zgloszony, never-restored, live wyjazdy planned before now (gotowy / restored never read)', async () => {
    const findMany = jest.fn(async () => []);
    const repo = new DelegationStaleCancelRepository({
      client: { delegation: { findMany } },
    } as unknown as PrismaService);
    await repo.findCandidates(NOW);
    const args = (findMany.mock.calls[0] as unknown as [{ where: unknown; orderBy: unknown }])[0];
    expect(args.where).toEqual({
      status: 'zgloszony',
      restoredAt: null,
      deletedAt: null,
      departureAt: { lt: NOW },
    });
    expect(args.orderBy).toEqual([{ departureAt: 'asc' }, { id: 'asc' }]);
  });

  it.each([
    ['the login user name', { company: 'Firma', user: { name: 'Trans A', login: 'transa' } }, 'Trans A'],
    ['the company without a user name', { company: 'Firma', user: { name: null, login: 'transa' } }, 'Firma'],
    ['the login as the last resort', { company: null, user: { name: null, login: 'transa' } }, 'transa'],
  ])('maps the row; carrier name = %s', async (_label, carrier, name) => {
    const findMany = jest.fn(async () => [rawCandidate(carrier)]);
    const repo = new DelegationStaleCancelRepository({
      client: { delegation: { findMany } },
    } as unknown as PrismaService);
    const [row] = await repo.findCandidates(NOW);
    expect(row).toEqual({
      id: 'd1',
      vehicleId: 'veh-1',
      carrierId: 'carrier-1',
      plannerId: 'plan-1',
      departureAt: new Date('2026-11-06T07:00:00.000Z'),
      departureCountry: 'PL',
      departurePostalCode: '00-001',
      driverNameSnapshot: 'Jan Kowalski',
      plateNumber: 'WGM1234',
      sideNumber: '117',
      carrierName: name,
    });
  });
});

describe('DelegationStaleCancelRepository.cancelIfStillZgloszony', () => {
  function repoWith(count: number) {
    const updateMany = jest.fn(async () => ({ count }));
    const repo = new DelegationStaleCancelRepository({
      tx: { delegation: { updateMany } },
    } as unknown as PrismaService);
    return { repo, updateMany };
  }

  it('re-checks the predicate on the ambient tx and writes the system auto_stale stamp', async () => {
    const { repo, updateMany } = repoWith(1);
    await expect(repo.cancelIfStillZgloszony('d1', NOW)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', status: 'zgloszony', restoredAt: null, deletedAt: null },
      data: {
        status: 'anulowany',
        cancelledAt: NOW,
        cancelledById: null,
        cancelReason: 'auto_stale',
      },
    });
  });

  it('matched nothing (cancelled / readied / restored meanwhile) → false', async () => {
    const { repo } = repoWith(0);
    await expect(repo.cancelIfStillZgloszony('d1', NOW)).resolves.toBe(false);
  });
});

describe('DelegationStaleCancelRepository — AppConfig and transaction', () => {
  it('findAppConfigValues reads the requested keys that exist', async () => {
    const findMany = jest.fn(async () => [{ key: 'delegation_stale_grace_working_days', value: '2' }]);
    const repo = new DelegationStaleCancelRepository({
      client: { appConfig: { findMany } },
    } as unknown as PrismaService);
    await expect(repo.findAppConfigValues(['delegation_stale_grace_working_days'])).resolves.toEqual(
      new Map([['delegation_stale_grace_working_days', '2']]),
    );
  });

  it('inTransaction delegates to PrismaService.inTransaction (ambient tx, system actor)', async () => {
    const inTransaction = jest.fn(async <T>(fn: () => Promise<T>) => fn());
    const repo = new DelegationStaleCancelRepository({ inTransaction } as unknown as PrismaService);
    await expect(repo.inTransaction(async () => 42)).resolves.toBe(42);
    expect(inTransaction).toHaveBeenCalledTimes(1);
  });
});
