// KontrolaRepository (docs/31 §4) — the exact queries of the Kontrola loader
// over a recording Prisma fake: the scope (opiekun → `opiekunId`, admin → all),
// the «włączone» narrowing of the vehicles read (vehicle active and live,
// carrier live and aktywny), the live gps / agreement scans, and the GLOBAL
// «filled through» aggregate of the week.

import type { PrismaService } from '../prisma/prisma.service';
import { KontrolaRepository } from './kontrola.repository';

function harness(opts: { carriers?: unknown[]; vehicles?: unknown[]; max?: Date | null } = {}) {
  const carrierFindMany = jest.fn(async (_a: unknown) => opts.carriers ?? []);
  const vehicleFindMany = jest.fn(async (_a: unknown) => opts.vehicles ?? []);
  const aggregate = jest.fn(async (_a: unknown) => ({ _max: { date: opts.max ?? null } }));
  const tx = {
    carrier: { findMany: carrierFindMany },
    vehicle: { findMany: vehicleFindMany },
    vehicleDailyKm: { aggregate },
  };
  const repo = new KontrolaRepository({ tx } as unknown as PrismaService);
  return { repo, carrierFindMany, vehicleFindMany, aggregate };
}

const ENABLED_CARRIER = { deletedAt: null, user: { active: true } };

describe('KontrolaRepository.listCarriers', () => {
  it('opiekun scope filters by opiekunId; admin reads all; names fall back user name → firma → login', async () => {
    const h = harness({
      carriers: [
        {
          id: 'c1',
          company: 'Kargo Sp. z o.o.',
          deletedAt: null,
          user: { login: 'kargo', name: null, active: false },
          opiekun: { id: 'op-1', login: 'anna', name: null },
        },
      ],
    });
    await expect(h.repo.listCarriers({ opiekunId: 'op-1' })).resolves.toEqual([
      {
        id: 'c1',
        login: 'kargo',
        name: 'Kargo Sp. z o.o.',
        active: false,
        deleted: false,
        opiekun: { id: 'op-1', name: 'anna' },
      },
    ]);
    expect(h.carrierFindMany.mock.calls[0]![0]).toMatchObject({ where: { opiekunId: 'op-1' } });

    await h.repo.listCarriers({});
    expect(h.carrierFindMany.mock.calls[1]![0]).toMatchObject({ where: {} });
  });
});

describe('KontrolaRepository.listVehicles', () => {
  it('reads only «włączone» vehicles of the scope with their live porozumienie scans (A2 is the device only — docs/37 decision 8)', async () => {
    const h = harness();
    await h.repo.listVehicles({ opiekunId: 'op-1' });
    const args = h.vehicleFindMany.mock.calls[0]![0] as {
      where: unknown;
      select: { attachments: { where: unknown } };
    };
    expect(args.where).toEqual({
      active: true,
      deletedAt: null,
      carrier: { ...ENABLED_CARRIER, opiekunId: 'op-1' },
    });
    expect(args.select.attachments.where).toEqual({
      category: 'agreement',
      deletedAt: null,
    });

    await h.repo.listVehicles({});
    expect((h.vehicleFindMany.mock.calls[1]![0] as { where: unknown }).where).toEqual({
      active: true,
      deletedAt: null,
      carrier: ENABLED_CARRIER,
    });
  });

  it('maps a row: planner display name, deleted flag, the scans', async () => {
    const createdAt = new Date('2026-10-01T10:00:00.000Z');
    const h = harness({
      vehicles: [
        {
          id: 'v1',
          carrierId: 'c1',
          plateNumber: 'WGM1234',
          sideNumber: '7',
          active: true,
          deletedAt: null,
          agreement: true,
          gpsDevice: null,
          planner: { id: 'p-1', login: 'nowak', name: 'Jan Nowak' },
          attachments: [
            { category: 'agreement', status: 'approved', expiresAt: null, createdAt, deletedAt: null },
          ],
        },
      ],
    });
    const [row] = await h.repo.listVehicles({});
    expect(row).toEqual({
      id: 'v1',
      carrierId: 'c1',
      plateNumber: 'WGM1234',
      sideNumber: '7',
      active: true,
      deleted: false,
      planner: { id: 'p-1', name: 'Jan Nowak' },
      agreement: true,
      gpsDevice: null,
      attachments: [
        { category: 'agreement', status: 'approved', expiresAt: null, createdAt, deletedAt: null },
      ],
    });
  });

  // 2026-11-12: the idle clock and the A5 watchdog start at the first zjazd —
  // neither the vehicle's creation nor `agreementSince` / the scan approval
  // stamps are an anchor any more, so they are not read.
  it('does not read createdAt, agreementSince or the scan approval stamps', async () => {
    const h = harness();
    await h.repo.listVehicles({});
    const args = h.vehicleFindMany.mock.calls[0]![0] as {
      select: Record<string, unknown> & { attachments: { select: Record<string, unknown> } };
    };
    expect(args.select).not.toHaveProperty('createdAt');
    expect(args.select).not.toHaveProperty('agreementSince');
    expect(args.select.attachments.select).not.toHaveProperty('reviewedAt');
  });
});

describe('KontrolaRepository.latestKmDateInWeek', () => {
  const start = new Date('2026-11-02T00:00:00.000Z');
  const end = new Date('2026-11-09T00:00:00.000Z');

  it('one global aggregate over the week window (not scoped to the caller)', async () => {
    const h = harness({ max: new Date('2026-11-03T00:00:00.000Z') });
    await expect(h.repo.latestKmDateInWeek(start, end)).resolves.toEqual(new Date('2026-11-03T00:00:00.000Z'));
    expect(h.aggregate).toHaveBeenCalledWith({
      where: { date: { gte: start, lt: end }, vehicle: { deletedAt: null } },
      _max: { date: true },
    });
  });

  it('no mark in the week → null', async () => {
    await expect(harness({ max: null }).repo.latestKmDateInWeek(start, end)).resolves.toBeNull();
  });
});
