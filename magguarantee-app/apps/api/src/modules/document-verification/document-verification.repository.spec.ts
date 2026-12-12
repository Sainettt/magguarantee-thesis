// DocumentVerificationRepository — the predicates of the queue (docs/30
// stage 4): `pending` + live file + live entity + live carrier, activity
// ignored; the `carrierId` / `kind` filters; the queue order; the conditional
// decision UPDATE; the row mapping per table. Prisma is a recording fake.

import type { PrismaService } from '../prisma/prisma.service';
import { DocumentVerificationRepository } from './document-verification.repository';

const CARRIER = { id: 'c-1', company: 'Trans-Pol', user: { name: 'Jan', login: 'TP' } };
const FILE = {
  id: 'att-1',
  storageKey: 'k',
  fileName: 'f.pdf',
  mimeType: 'application/pdf',
  size: 10,
  expiresAt: null,
  status: 'pending',
  reviewedAt: null,
  rejectReason: null,
  createdAt: new Date('2026-10-27T08:00:00Z'),
  uploadedBy: null,
};

type Delegate = {
  findMany: jest.Mock;
  count: jest.Mock;
  updateMany: jest.Mock;
};

function delegate(rows: unknown[] = [], count = 0): Delegate {
  return {
    findMany: jest.fn(async () => rows),
    count: jest.fn(async () => count),
    updateMany: jest.fn(async () => ({ count: 1 })),
  };
}

function harness() {
  const tx = {
    carrierAttachment: delegate([{ ...FILE, id: 'c-att', category: 'insurance', carrier: CARRIER }], 1),
    vehicleAttachment: delegate(
      [{ ...FILE, id: 'v-att', category: 'gps', vehicle: { id: 'veh', plateNumber: 'WX 1', sideNumber: '117', carrier: CARRIER } }],
      2,
    ),
    trailerAttachment: delegate(
      [{ ...FILE, id: 't-att', category: 'cert_xl', trailer: { id: 'tr', plateNumber: 'WX 2A', carrier: CARRIER } }],
      3,
    ),
    driverAttachment: delegate(
      [{ ...FILE, id: 'd-att', category: 'adr', driver: { id: 'drv', firstName: 'Jan', lastName: 'Kowalski', carrier: CARRIER } }],
      4,
    ),
    trailer: { updateMany: jest.fn(async () => ({ count: 1 })) },
    carrier: {
      findFirst: jest.fn(async () => ({
        user: {
          id: 'u-1',
          email: 'a@b.pl',
          role: 'przewoznik',
          lider: false,
          extraPermissions: ['carrier_documents.add'],
          deniedPermissions: [],
        },
      })),
    },
  };
  const repo = new DocumentVerificationRepository({ tx } as unknown as PrismaService);
  return { repo, tx };
}

function whereOf(m: jest.Mock): Record<string, unknown> {
  return (m.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
}

describe('listPending', () => {
  it('queries all four tables with the visibility predicate; activity is not filtered', async () => {
    const h = harness();

    const rows = await h.repo.listPending({});

    expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual([
      'carrier:c-att',
      'vehicle:v-att',
      'trailer:t-att',
      'driver:d-att',
    ]);
    expect(whereOf(h.tx.carrierAttachment.findMany)).toEqual({
      status: 'pending',
      deletedAt: null,
      carrier: { deletedAt: null },
    });
    for (const [d, rel] of [
      [h.tx.vehicleAttachment, 'vehicle'],
      [h.tx.trailerAttachment, 'trailer'],
      [h.tx.driverAttachment, 'driver'],
    ] as const) {
      expect(whereOf(d.findMany)).toEqual({
        status: 'pending',
        deletedAt: null,
        [rel]: { deletedAt: null, carrier: { deletedAt: null } },
      });
    }
    const args = (h.tx.vehicleAttachment.findMany.mock.calls[0] as unknown as [{ orderBy: unknown }])[0];
    expect(args.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
  });

  it('kind filter queries one table only; carrierId lands on the owning relation', async () => {
    const h = harness();

    await h.repo.listPending({ kind: 'driver', carrierId: 'c-9' });

    expect(h.tx.carrierAttachment.findMany).not.toHaveBeenCalled();
    expect(h.tx.vehicleAttachment.findMany).not.toHaveBeenCalled();
    expect(h.tx.trailerAttachment.findMany).not.toHaveBeenCalled();
    expect(whereOf(h.tx.driverAttachment.findMany)).toEqual({
      status: 'pending',
      deletedAt: null,
      driver: { deletedAt: null, carrierId: 'c-9', carrier: { deletedAt: null } },
    });
  });

  it('carrierId on company documents is the row column', async () => {
    const h = harness();

    await h.repo.listPending({ kind: 'carrier', carrierId: 'c-9' });

    expect(whereOf(h.tx.carrierAttachment.findMany)).toEqual({
      status: 'pending',
      deletedAt: null,
      carrierId: 'c-9',
      carrier: { deletedAt: null },
    });
  });

  it('maps entities: plate (+ side number, docs/32) for vehicle, plate for trailer, full name for driver, company for carrier', async () => {
    const h = harness();

    const rows = await h.repo.listPending({});

    expect(rows.map((r) => r.entity)).toEqual([
      { kind: 'company' },
      { kind: 'vehicle', id: 'veh', registration: 'WX 1', sideNumber: '117' },
      { kind: 'trailer', id: 'tr', registration: 'WX 2A' },
      { kind: 'driver', id: 'drv', fullName: 'Jan Kowalski' },
    ]);
    expect(rows[0]!.carrier).toEqual({ id: 'c-1', company: 'Trans-Pol', userName: 'Jan', login: 'TP' });
  });
});

describe('countPending', () => {
  it('sums the four tables with the same predicate, no filters', async () => {
    const h = harness();

    await expect(h.repo.countPending()).resolves.toBe(10);
    expect(whereOf(h.tx.trailerAttachment.count)).toEqual({
      status: 'pending',
      deletedAt: null,
      trailer: { deletedAt: null, carrier: { deletedAt: null } },
    });
  });
});

describe('findVisible', () => {
  it('any status (no status filter), by id, visibility predicate', async () => {
    const h = harness();

    const found = await h.repo.findVisible('vehicle', 'v-att');

    expect(found?.id).toBe('v-att');
    expect(whereOf(h.tx.vehicleAttachment.findMany)).toEqual({
      id: 'v-att',
      deletedAt: null,
      vehicle: { deletedAt: null, carrier: { deletedAt: null } },
    });
  });

  it('null when nothing matches', async () => {
    const h = harness();
    h.tx.trailerAttachment.findMany.mockResolvedValue([]);

    await expect(h.repo.findVisible('trailer', 'x')).resolves.toBeNull();
  });
});

describe('decide', () => {
  it('is a conditional UPDATE on (id, pending, live) and returns the row count', async () => {
    const h = harness();
    h.tx.carrierAttachment.updateMany.mockResolvedValue({ count: 0 });
    const reviewedAt = new Date('2026-10-30T09:00:00Z');

    const n = await h.repo.decide('carrier', 'c-att', {
      status: 'rejected',
      reviewedById: 'u-v',
      reviewedAt,
      rejectReason: 'zły plik',
    });

    expect(n).toBe(0);
    expect(h.tx.carrierAttachment.updateMany).toHaveBeenCalledWith({
      where: { id: 'c-att', status: 'pending', deletedAt: null },
      data: { status: 'rejected', reviewedById: 'u-v', reviewedAt, rejectReason: 'zły plik' },
    });
  });

  it.each(['vehicle', 'trailer', 'driver'] as const)('%s goes to its own table', async (kind) => {
    const h = harness();
    const d = { vehicle: h.tx.vehicleAttachment, trailer: h.tx.trailerAttachment, driver: h.tx.driverAttachment }[kind];

    await expect(
      h.repo.decide(kind, 'x', { status: 'approved', reviewedById: 'u', reviewedAt: new Date(), rejectReason: null }),
    ).resolves.toBe(1);
    expect(d.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('carrierRecipient', () => {
  it('returns the login row with role, lider and the override lists', async () => {
    const h = harness();

    await expect(h.repo.carrierRecipient('c-1')).resolves.toEqual({
      userId: 'u-1',
      email: 'a@b.pl',
      role: 'przewoznik',
      lider: false,
      extraPermissions: ['carrier_documents.add'],
      deniedPermissions: [],
    });
  });

  it('null for an unknown carrier', async () => {
    const h = harness();
    h.tx.carrier.findFirst.mockResolvedValue(null as never);

    await expect(h.repo.carrierRecipient('nope')).resolves.toBeNull();
  });
});

// Owner decision 2026-11-23 (e) — the approve's «nieważny» → «ważny» UPDATE.
describe('markTrailerCertXlValid', () => {
  it('one conditional UPDATE on the live trailer: certXl true AND certXlValid false → true; certXl untouched', async () => {
    const h = harness();
    await expect(h.repo.markTrailerCertXlValid('tr-1')).resolves.toBe(true);
    expect(h.tx.trailer.updateMany).toHaveBeenCalledWith({
      where: { id: 'tr-1', deletedAt: null, certXl: true, certXlValid: false },
      data: { certXlValid: true },
    });
  });

  it('no row matched (already ważny, «Brak», deleted) → false', async () => {
    const h = harness();
    h.tx.trailer.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(h.repo.markTrailerCertXlValid('tr-1')).resolves.toBe(false);
  });
});
