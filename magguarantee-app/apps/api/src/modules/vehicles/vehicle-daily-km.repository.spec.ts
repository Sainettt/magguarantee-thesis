// `VehicleDailyKmRepository.listBoardDays` — the ONE board read behind the
// mixed-period claim settlement (docs/20 §0⁵). Exercised against a fake
// `PrismaService` whose `tx.vehicleDailyKm.findMany` records the query and
// returns raw Prisma-shaped rows, same technique as
// `claims.repository.delegation-status.spec.ts`.

import { Prisma } from '@magguarantee/database';

import type { PrismaService } from '../prisma/prisma.service';
import { kmToNumber, VehicleDailyKmRepository } from './vehicle-daily-km.repository';

function makeRepo(
  rows: Array<{ date: Date; state: 'drove' | 'idle'; km: Prisma.Decimal | number | null }>,
): {
  repo: VehicleDailyKmRepository;
  findMany: jest.Mock;
} {
  const findMany = jest.fn(async () => rows);
  const prisma = {
    get tx() {
      return { vehicleDailyKm: { findMany } };
    },
  } as unknown as PrismaService;
  return { repo: new VehicleDailyKmRepository(prisma), findMany };
}

describe('VehicleDailyKmRepository.listBoardDays', () => {
  const FROM = new Date('2025-08-21T00:00:00.000Z');
  const TO_EXCLUSIVE = new Date('2025-09-19T00:00:00.000Z');

  it('queries ONE vehicle over the half-open window, both states, ascending, slim projection', async () => {
    const { repo, findMany } = makeRepo([]);

    await repo.listBoardDays('v-1', FROM, TO_EXCLUSIVE);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      // No `state` filter: `idle` rows are filled days, the settlement needs them.
      where: { vehicleId: 'v-1', date: { gte: FROM, lt: TO_EXCLUSIVE } },
      select: { date: true, state: true, km: true },
      orderBy: { date: 'asc' },
    });
  });

  it('maps rows to `BoardDay` with an ISO `YYYY-MM-DD` date', async () => {
    const { repo } = makeRepo([
      { date: new Date('2025-09-01T00:00:00.000Z'), state: 'drove', km: 540 },
      { date: new Date('2025-09-02T00:00:00.000Z'), state: 'idle', km: null },
      { date: new Date('2025-09-03T00:00:00.000Z'), state: 'drove', km: null },
    ]);

    const out = await repo.listBoardDays('v-1', FROM, TO_EXCLUSIVE);

    expect(out).toEqual([
      { date: '2025-09-01', state: 'drove', km: 540 },
      { date: '2025-09-02', state: 'idle', km: null },
      { date: '2025-09-03', state: 'drove', km: null },
    ]);
  });

  it('returns [] when the vehicle has no marks in the window', async () => {
    const { repo } = makeRepo([]);
    await expect(repo.listBoardDays('v-1', FROM, TO_EXCLUSIVE)).resolves.toEqual([]);
  });

  it('converts the DECIMAL(7,1) km (Prisma `Decimal`) to a plain number (docs/34)', async () => {
    const { repo } = makeRepo([
      { date: new Date('2025-09-01T00:00:00.000Z'), state: 'drove', km: new Prisma.Decimal('632.7') },
      { date: new Date('2025-09-02T00:00:00.000Z'), state: 'drove', km: new Prisma.Decimal('800.0') },
    ]);
    const out = await repo.listBoardDays('v-1', FROM, TO_EXCLUSIVE);
    expect(out.map((d) => d.km)).toEqual([632.7, 800]);
    expect(out.every((d) => typeof d.km === 'number')).toBe(true);
  });
});

// docs/34 §7 — the ONE Decimal → number conversion of the daily-km column.

describe('kmToNumber', () => {
  it('Decimal, plain number (spec fakes) and null', () => {
    expect(kmToNumber(new Prisma.Decimal('632.7'))).toBe(632.7);
    expect(kmToNumber(new Prisma.Decimal('0.0'))).toBe(0);
    expect(kmToNumber(new Prisma.Decimal('999999.9'))).toBe(999_999.9);
    expect(kmToNumber(540)).toBe(540);
    expect(kmToNumber(null)).toBeNull();
  });
});

describe('VehicleDailyKmRepository.sumDroveKm', () => {
  function makeSumRepo(sum: Prisma.Decimal | number | null): {
    repo: VehicleDailyKmRepository;
    aggregate: jest.Mock;
  } {
    const aggregate = jest.fn(async () => ({ _sum: { km: sum } }));
    const prisma = {
      get tx() {
        return { vehicleDailyKm: { aggregate } };
      },
    } as unknown as PrismaService;
    return { repo: new VehicleDailyKmRepository(prisma), aggregate };
  }

  it('returns the NUMERIC sum as a number (exact, no float drift)', async () => {
    const { repo, aggregate } = makeSumRepo(new Prisma.Decimal('1851.4'));
    await expect(
      repo.sumDroveKm('v-1', new Date('2025-09-01T00:00:00.000Z'), new Date('2025-09-08T00:00:00.000Z')),
    ).resolves.toBe(1_851.4);
    expect(aggregate.mock.calls[0]![0]).toMatchObject({
      where: { vehicleId: 'v-1', state: 'drove' },
      _sum: { km: true },
    });
  });

  it('no drove rows (sum NULL) ⇒ 0', async () => {
    const { repo } = makeSumRepo(null);
    await expect(
      repo.sumDroveKm('v-1', new Date('2025-09-01T00:00:00.000Z'), new Date('2025-09-08T00:00:00.000Z')),
    ).resolves.toBe(0);
  });
});

// docs/31 §5.3 — the planista's explanation columns: written only by
// `setExplanation`, never by the weryfikator's upsert.

const RAW_ROW = {
  id: 'dk-1',
  vehicleId: 'v-1',
  date: new Date('2026-06-08T00:00:00.000Z'),
  km: 0,
  state: 'drove' as const,
  source: 'manual' as const,
  notedById: 'w-1',
  notedBy: { id: 'w-1', name: 'W' },
  notes: null,
  explanation: 'Czekał na załadunek.',
  explainedById: 'pl-1',
  explainedBy: { id: 'pl-1', login: 'nowak', name: 'Jan Nowak' },
  explainedAt: new Date('2026-06-09T09:12:00.000Z'),
  updatedAt: new Date('2026-06-09T09:12:00.000Z'),
};

function makeWriteRepo(updateCount = 1): {
  repo: VehicleDailyKmRepository;
  upsert: jest.Mock;
  updateMany: jest.Mock;
  findUnique: jest.Mock;
} {
  const upsert = jest.fn(async () => RAW_ROW);
  const updateMany = jest.fn(async () => ({ count: updateCount }));
  const findUnique = jest.fn(async () => RAW_ROW);
  const prisma = {
    get tx() {
      return { vehicleDailyKm: { upsert, updateMany, findUnique } };
    },
  } as unknown as PrismaService;
  return { repo: new VehicleDailyKmRepository(prisma), upsert, updateMany, findUnique };
}

const EXPLANATION_COLUMNS = ['explanation', 'explainedById', 'explainedAt'];

describe('VehicleDailyKmRepository.upsert — never touches the explanation', () => {
  it('create and update branches carry no explanation column; the row keeps it on read', async () => {
    const { repo, upsert } = makeWriteRepo();
    const out = await repo.upsert({
      vehicleId: 'v-1',
      date: new Date('2026-06-08T00:00:00.000Z'),
      km: 0,
      state: 'drove' as never,
      source: 'manual' as never,
      notedById: 'w-1',
      notes: null,
    });
    const args = upsert.mock.calls[0]![0] as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
      include: Record<string, unknown>;
    };
    for (const col of EXPLANATION_COLUMNS) {
      expect(args.create).not.toHaveProperty(col);
      expect(args.update).not.toHaveProperty(col);
    }
    expect(args.include).toHaveProperty('explainedBy');
    expect(out.explanation).toBe('Czekał na załadunek.');
    expect(out.explainedBy).toEqual({ id: 'pl-1', login: 'nowak', name: 'Jan Nowak' });
  });
});

describe('VehicleDailyKmRepository — the flat row carries km as a number', () => {
  it('a Decimal km read back from the upsert becomes 632.7 — the audit snapshot never sees a Decimal', async () => {
    const upsert = jest.fn(async () => ({ ...RAW_ROW, km: new Prisma.Decimal('632.7') }));
    const prisma = {
      get tx() {
        return { vehicleDailyKm: { upsert } };
      },
    } as unknown as PrismaService;
    const out = await new VehicleDailyKmRepository(prisma).upsert({
      vehicleId: 'v-1',
      date: new Date('2026-06-08T00:00:00.000Z'),
      km: 632.7,
      state: 'drove' as never,
      source: 'manual' as never,
      notedById: 'w-1',
      notes: null,
    });
    expect(out.km).toBe(632.7);
    // A Prisma Decimal would serialise as the STRING "632.7".
    expect(JSON.parse(JSON.stringify(out))).toMatchObject({ km: 632.7 });
    expect((upsert.mock.calls[0] as unknown[])[0]).toMatchObject({ create: { km: 632.7 }, update: { km: 632.7 } });
  });
});

describe('VehicleDailyKmRepository.setExplanation', () => {
  const DAY = new Date('2026-06-08T00:00:00.000Z');

  it('writes the three columns together and nothing else, then re-reads the row', async () => {
    const { repo, updateMany, findUnique } = makeWriteRepo();
    const at = new Date('2026-06-09T09:12:00.000Z');
    const out = await repo.setExplanation('v-1', DAY, { text: 'Czekał.', byId: 'pl-1', at });
    expect(updateMany).toHaveBeenCalledWith({
      where: { vehicleId: 'v-1', date: DAY },
      data: { explanation: 'Czekał.', explainedById: 'pl-1', explainedAt: at },
    });
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(out?.id).toBe('dk-1');
  });

  it('null clears all three columns', async () => {
    const { repo, updateMany } = makeWriteRepo();
    await repo.setExplanation('v-1', DAY, null);
    expect(updateMany.mock.calls[0]![0]).toMatchObject({
      data: { explanation: null, explainedById: null, explainedAt: null },
    });
  });

  it('no row for the day ⇒ null (no re-read, never a P2025)', async () => {
    const { repo, findUnique } = makeWriteRepo(0);
    await expect(repo.setExplanation('v-1', DAY, null)).resolves.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });
});
