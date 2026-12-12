// DailyKmImportRepository — statement shapes over a fake client (the real SQL
// runs in test/daily-km-import.db.spec.ts against Postgres): batched writes,
// `lastDroveAt` never backwards, live + soft-deleted fleet,
// «already imported» from the audit log first.

import { Prisma } from '@magguarantee/database';

import type { PrismaService } from '../prisma/prisma.service';
import { DailyKmImportRepository } from './daily-km-import.repository';

const DAY = new Date('2026-11-05T00:00:00.000Z');

function harness() {
  const tx = {
    $executeRaw: jest.fn(async (..._args: unknown[]) => 1),
    $queryRaw: jest.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
    vehicle: {
      findMany: jest.fn(async (_args: unknown): Promise<unknown[]> => []),
      updateMany: jest.fn(async (_args: unknown) => ({ count: 2 })),
    },
    vehicleDailyKm: {
      createManyAndReturn: jest.fn(async (args: { data: Array<{ vehicleId: string }> }) =>
        args.data.map((d) => ({ vehicleId: d.vehicleId })),
      ),
      findFirst: jest.fn(async (_args: unknown): Promise<unknown> => null),
    },
    auditLog: { findFirst: jest.fn(async (_args: unknown): Promise<unknown> => null) },
  };
  const repo = new DailyKmImportRepository({ tx } as unknown as PrismaService);
  return { tx, repo };
}

/** The interpolated values of a tagged-template call (`$queryRaw\`…${v}…\``). */
function valuesOf(call: unknown[] | undefined): unknown[] {
  return (call ?? []).slice(1);
}

describe('DailyKmImportRepository', () => {
  it('lockDay: a transaction-scoped advisory lock keyed by the day', async () => {
    const { tx, repo } = harness();
    await repo.lockDay('2026-11-05');
    const [strings, ...values] = tx.$executeRaw.mock.calls[0] ?? [];
    expect((strings as TemplateStringsArray).join('?')).toContain('pg_advisory_xact_lock(hashtext(?))');
    expect(values).toEqual(['magguarantee:daily-km-import:2026-11-05']);
  });

  it('listFleet: the live fleet + the soft-deleted rows (explicit deletedAt filter), flattened', async () => {
    const { tx, repo } = harness();
    tx.vehicle.findMany
      .mockResolvedValueOnce([
        {
          id: 'v1',
          plateNumber: 'TST1001',
          sideNumber: '117',
          active: true,
          deletedAt: null,
          carrier: { id: 'c1', user: { name: 'Trans Test' } },
        },
      ])
      .mockResolvedValueOnce([
        { id: 'v2', plateNumber: 'TST1002', sideNumber: null, active: false, deletedAt: DAY, carrier: { id: 'c2', user: { name: null } } },
      ]);
    await expect(repo.listFleet()).resolves.toEqual([
      { id: 'v1', plateNumber: 'TST1001', sideNumber: '117', active: true, deleted: false, carrier: { id: 'c1', name: 'Trans Test' } },
      { id: 'v2', plateNumber: 'TST1002', sideNumber: null, active: false, deleted: true, carrier: { id: 'c2', name: null } },
    ]);
    const [liveArgs, deletedArgs] = tx.vehicle.findMany.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(liveArgs?.where).toBeUndefined();
    expect(deletedArgs?.where).toEqual({ deletedAt: { not: null } });
  });

  it('listCellsForDay: nothing to read for no vehicles; Decimal km → number; FOR UPDATE only when locking', async () => {
    const { tx, repo } = harness();
    await expect(repo.listCellsForDay([], '2026-11-05', true)).resolves.toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    tx.$queryRaw.mockResolvedValue([
      { id: 'c1', vehicleId: 'v1', state: 'drove', km: new Prisma.Decimal('632.7'), source: 'manual' },
      { id: 'c2', vehicleId: 'v2', state: 'idle', km: null, source: 'gps_import' },
    ]);
    await expect(repo.listCellsForDay(['v1', 'v2'], '2026-11-05', true)).resolves.toEqual([
      { id: 'c1', vehicleId: 'v1', state: 'drove', km: 632.7, source: 'manual' },
      { id: 'c2', vehicleId: 'v2', state: 'idle', km: null, source: 'gps_import' },
    ]);
    const locked = valuesOf(tx.$queryRaw.mock.calls[0]);
    expect(locked.slice(0, 2)).toEqual(['2026-11-05', ['v1', 'v2']]);
    expect((locked[2] as Prisma.Sql).sql).toBe('FOR UPDATE');

    await repo.listCellsForDay(['v1'], '2026-11-05', false);
    expect((valuesOf(tx.$queryRaw.mock.calls[1])[2] as Prisma.Sql).sql).toBe('');
  });

  it('insertCells: one createManyAndReturn, gps_import + importer, skipping rows that appeared meanwhile', async () => {
    const { tx, repo } = harness();
    await expect(repo.insertCells([], DAY, 'u1')).resolves.toEqual(new Set());
    expect(tx.vehicleDailyKm.createManyAndReturn).not.toHaveBeenCalled();

    const inserted = await repo.insertCells(
      [
        { vehicleId: 'v1', state: 'drove', km: 632.7 },
        { vehicleId: 'v2', state: 'idle', km: null },
      ],
      DAY,
      'u1',
    );
    expect(inserted).toEqual(new Set(['v1', 'v2']));
    expect(tx.vehicleDailyKm.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { vehicleId: 'v1', date: DAY, state: 'drove', km: 632.7, source: 'gps_import', notedById: 'u1' },
        { vehicleId: 'v2', date: DAY, state: 'idle', km: null, source: 'gps_import', notedById: 'u1' },
      ],
      skipDuplicates: true,
      select: { vehicleId: true },
    });
  });

  it('updateCells: one UPDATE over unnest arrays — km as one-decimal text, never notes / explanation', async () => {
    const { tx, repo } = harness();
    await expect(repo.updateCells([], 'u1')).resolves.toEqual(new Set());
    expect(tx.$queryRaw).not.toHaveBeenCalled();

    tx.$queryRaw.mockResolvedValueOnce([{ vehicleId: 'v1' }, { vehicleId: 'v2' }]);
    const updated = await repo.updateCells(
      [
        { id: 'c1', state: 'drove', km: 0 },
        { id: 'c2', state: 'idle', km: null },
      ],
      'u1',
    );
    expect(updated).toEqual(new Set(['v1', 'v2']));
    const [strings, ...values] = tx.$queryRaw.mock.calls[0] ?? [];
    const sql = (strings as TemplateStringsArray).join('?');
    expect(sql).toMatch(/UPDATE "vehicle_daily_km"/);
    expect(sql).not.toMatch(/notes|explanation|explained/);
    expect(values).toEqual(['u1', ['c1', 'c2'], ['0.0', null], ['drove', 'idle']]);
  });

  it('bumpLastDroveAt: one updateMany, only where empty or earlier (never backwards)', async () => {
    const { tx, repo } = harness();
    await expect(repo.bumpLastDroveAt([], DAY)).resolves.toBe(0);
    expect(tx.vehicle.updateMany).not.toHaveBeenCalled();

    await expect(repo.bumpLastDroveAt(['v1', 'v2'], DAY)).resolves.toBe(2);
    expect(tx.vehicle.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['v1', 'v2'] }, OR: [{ lastDroveAt: null }, { lastDroveAt: { lt: DAY } }] },
      data: { lastDroveAt: DAY },
    });
  });

  it('findLastImport: the newest audit row of the day first (name, else login)', async () => {
    const { tx, repo } = harness();
    tx.auditLog.findFirst.mockResolvedValueOnce({
      createdAt: new Date('2026-11-06T14:12:00.000Z'),
      user: { id: 'u1', login: 'anna', name: null },
    });
    await expect(repo.findLastImport('2026-11-05')).resolves.toEqual({
      at: new Date('2026-11-06T14:12:00.000Z'),
      by: { id: 'u1', name: 'anna' },
    });
    expect(tx.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { action: 'vehicle.importDailyKm', targetType: 'VehicleDailyKm', targetKey: '2026-11-05' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(tx.vehicleDailyKm.findFirst).not.toHaveBeenCalled();
  });

  it('findLastImport: without an audit row, the newest gps_import cell of the day; else null', async () => {
    const { tx, repo } = harness();
    tx.vehicleDailyKm.findFirst.mockResolvedValueOnce({
      updatedAt: new Date('2026-11-06T08:00:00.000Z'),
      notedBy: { id: 'u2', login: 'wera', name: 'Wera' },
    });
    await expect(repo.findLastImport('2026-11-05')).resolves.toEqual({
      at: new Date('2026-11-06T08:00:00.000Z'),
      by: { id: 'u2', name: 'Wera' },
    });
    expect(tx.vehicleDailyKm.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { date: DAY, source: 'gps_import' }, orderBy: { updatedAt: 'desc' } }),
    );
    await expect(repo.findLastImport('2026-11-04')).resolves.toBeNull();
  });
});
