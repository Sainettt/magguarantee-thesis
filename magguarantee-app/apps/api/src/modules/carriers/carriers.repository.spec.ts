// `CarriersRepository` — the «Do uzupełnienia» read side (docs/36 §2, §7):
// `pendingFields` of the carrier row and `pendingFleet`, the count of its
// ACTIVE, non-soft-deleted vehicles / trailers / drivers with a non-empty
// `pendingFields`. Prisma allows one filtered `_count` per relation (already
// the active counts), so the pending children come from filtered nested
// selects of the id — asserted here on the query shape the repository sends
// and on the mapping of what comes back.

import type { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';
import { CarriersRepository } from './carriers.repository';

const NOW = new Date('2026-11-18T10:00:00.000Z');

/** A carrier row as `include: includeShape()` returns it. */
function prismaRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c-1',
    userId: 'u-c-1',
    company: null,
    nip: '',
    vatId: null,
    contactPerson: '',
    phone: '',
    ordersEmail: 'brak+pwz1@myfloat.invalid',
    accountEur: '',
    accountPln: null,
    paymentTerms: 30,
    insuranceValue: 0,
    numberOfVehicle: null,
    companyAddress: '',
    cabotageDe: false,
    registryKind: null,
    attachments: [],
    opiekunId: 'op-1',
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    user: { id: 'u-c-1', login: 'pwz1', email: 'brak+pwz1@myfloat.invalid', name: null, active: true },
    opiekun: { id: 'op-1', login: 'op', name: null },
    _count: { vehicles: 3, trailers: 1, drivers: 2 },
    ...extra,
  };
}

function repoReturning(row: Record<string, unknown>) {
  const findFirst = jest.fn(async () => row);
  const prisma = { tx: { carrier: { findFirst } } } as unknown as PrismaService;
  return { repo: new CarriersRepository(prisma), findFirst };
}

describe('CarriersRepository — pendingFields / pendingFleet', () => {
  it('asks only for ACTIVE, live children with a non-empty pendingFields (id only)', async () => {
    const { repo, findFirst } = repoReturning(prismaRow());
    await repo.findById('c-1');
    const args = (findFirst.mock.calls[0] as unknown[])[0] as {
      include: Record<string, unknown>;
    };
    const pendingChild = {
      where: { active: true, deletedAt: null, pendingFields: { isEmpty: false } },
      select: { id: true },
    };
    expect(args.include.vehicles).toEqual(pendingChild);
    expect(args.include.trailers).toEqual(pendingChild);
    expect(args.include.drivers).toEqual(pendingChild);
    // The active counts stay on `_count`, unchanged.
    expect(args.include._count).toEqual({
      select: {
        vehicles: { where: { active: true, deletedAt: null } },
        trailers: { where: { active: true, deletedAt: null } },
        drivers: { where: { active: true, deletedAt: null } },
      },
    });
  });

  it('maps the carrier marks and counts the pending children', async () => {
    const { repo } = repoReturning(
      prismaRow({
        pendingFields: ['nip', 'accountEur'],
        vehicles: [{ id: 'v-1' }, { id: 'v-2' }],
        trailers: [],
        drivers: [{ id: 'd-1' }],
      }),
    );
    const row = await repo.findById('c-1');
    expect(row?.pendingFields).toEqual(['nip', 'accountEur']);
    expect(row?.pendingFleet).toEqual({ vehicles: 2, trailers: 0, drivers: 1 });
    // The onboarding counts are the separate active `_count`s.
    expect(row?.counts).toEqual({ vehicles: 3, trailers: 1, drivers: 2 });
  });

  it('a row without the pending data reads as «nothing pending»', async () => {
    const { repo } = repoReturning(prismaRow());
    const row = await repo.findById('c-1');
    expect(row?.pendingFields).toEqual([]);
    expect(row?.pendingFleet).toEqual({ vehicles: 0, trailers: 0, drivers: 0 });
  });

  it('update writes pendingFields on the carrier row, e-mail on the user row', async () => {
    const carrierFindFirst = jest.fn(async () => ({ id: 'c-1', userId: 'u-c-1' }));
    const userUpdate = jest.fn(async () => ({}));
    const carrierUpdate = jest.fn(async () => prismaRow({ pendingFields: ['nip'] }));
    const prisma = {
      tx: {
        carrier: { findFirst: carrierFindFirst, update: carrierUpdate },
        user: { update: userUpdate },
      },
    } as unknown as PrismaService;
    const repo = new CarriersRepository(prisma);

    const row = await repo.update('c-1', { email: 'biuro@trans-pol.pl', pendingFields: ['nip'] });

    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: 'u-c-1' },
      data: { email: 'biuro@trans-pol.pl' },
    });
    expect(carrierUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c-1' }, data: { pendingFields: ['nip'] } }),
    );
    expect(row.pendingFields).toEqual(['nip']);
  });
});

// docs/36 §2, decision 12 — the opiekun aggregate carries the same readiness
// inputs as `findById`, in ONE `findMany` whose nested reads Prisma batches.
describe('CarriersRepository.listForOpiekunAggregate — readiness inputs', () => {
  function aggregateRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'c-1',
      company: null,
      nip: '1234567890',
      numberOfVehicle: 3,
      cabotageDe: false,
      registryKind: 'ceidg',
      pendingFields: [],
      user: { id: 'u-c-1', login: 'pwz1', name: 'Pwz', active: true },
      vehicles: [],
      trailers: [],
      drivers: [],
      attachments: [],
      _count: { vehicles: 1, drivers: 1, trailers: 1 },
      ...extra,
    };
  }

  function repoListing(rows: Record<string, unknown>[]) {
    const findMany = jest.fn(async () => rows);
    const prisma = { tx: { carrier: { findMany } } } as unknown as PrismaService;
    return { repo: new CarriersRepository(prisma), findMany };
  }

  it('asks in ONE findMany for the pending children, the approved documents and the vehicle marks', async () => {
    const { repo, findMany } = repoListing([]);
    await repo.listForOpiekunAggregate({ opiekunId: 'op-1' });
    expect(findMany).toHaveBeenCalledTimes(1);
    const args = (findMany.mock.calls[0] as unknown[])[0] as {
      where: Record<string, unknown>;
      include: Record<string, unknown>;
    };
    expect(args.where).toEqual({ opiekunId: 'op-1' });
    const pendingChild = {
      where: { active: true, deletedAt: null, pendingFields: { isEmpty: false } },
      select: { id: true },
    };
    expect(args.include.trailers).toEqual(pendingChild);
    expect(args.include.drivers).toEqual(pendingChild);
    // `vehicles` keeps the lifecycle shape (live, active or not) + the marks.
    expect(args.include.vehicles).toEqual({
      where: { deletedAt: null },
      select: { id: true, active: true, pendingFields: true },
    });
    expect(args.include.attachments).toEqual({
      where: { deletedAt: null, status: 'approved' },
      select: { category: true, status: true, expiresAt: true, createdAt: true },
    });
  });

  it('maps the marks, the documents and counts only ACTIVE marked vehicles', async () => {
    const { repo } = repoListing([
      aggregateRow({
        pendingFields: ['accountEur'],
        cabotageDe: true,
        registryKind: 'krs',
        vehicles: [
          { id: 'v-1', active: true, pendingFields: ['type'] },
          { id: 'v-2', active: false, pendingFields: ['certificateL'] },
          { id: 'v-3', active: true, pendingFields: [] },
        ],
        trailers: [{ id: 't-1' }],
        drivers: [{ id: 'd-1' }, { id: 'd-2' }],
        attachments: [
          { category: 'insurance', status: 'approved', expiresAt: null, createdAt: NOW },
        ],
      }),
    ]);
    const [row] = await repo.listForOpiekunAggregate({});
    expect(row?.pendingFields).toEqual(['accountEur']);
    expect(row?.pendingFleet).toEqual({ vehicles: 1, trailers: 1, drivers: 2 });
    expect(row?.cabotageDe).toBe(true);
    expect(row?.registryKind).toBe('krs');
    expect(row?.approvedDocuments).toEqual([
      { category: 'insurance', status: 'approved', expiresAt: null, createdAt: NOW },
    ]);
    // The lifecycle list still holds every live vehicle, marks stripped.
    expect(row?.vehicles).toEqual([
      { id: 'v-1', active: true },
      { id: 'v-2', active: false },
      { id: 'v-3', active: true },
    ]);
  });
});

// docs/36 decisions 10, 16 — the per-trip part of the wniosek / reklamacja
// block: the marks of the trip's records + the documents snapshot.
describe('CarriersRepository.findTripClaimData', () => {
  const clean = { pendingFields: [], deletedAt: null };

  function repoWithTrip(row: Record<string, unknown> | null) {
    const findFirst = jest.fn(async () => row);
    const prisma = { tx: { delegation: { findFirst } } } as unknown as PrismaService;
    return { repo: new CarriersRepository(prisma), findFirst };
  }

  it('reads the delegation: the documents snapshot + its three records, marks + deletedAt only', async () => {
    const { repo, findFirst } = repoWithTrip({
      carrierDocsCompleteAtDeparture: true,
      vehicle: clean,
      trailer: clean,
      driver: clean,
    });
    await expect(repo.findTripClaimData('deleg-1')).resolves.toEqual({
      pendingRecords: false,
      carrierDocsCompleteAtDeparture: true,
    });
    const record = { select: { pendingFields: true, deletedAt: true } };
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'deleg-1' },
      select: {
        carrierDocsCompleteAtDeparture: true,
        vehicle: record,
        trailer: record,
        driver: record,
      },
    });
  });

  it.each(['vehicle', 'trailer', 'driver'])('a marked %s of the trip → pendingRecords', async (key) => {
    const { repo } = repoWithTrip({
      carrierDocsCompleteAtDeparture: true,
      vehicle: clean,
      trailer: clean,
      driver: clean,
      [key]: { pendingFields: ['phone'], deletedAt: null },
    });
    await expect(repo.findTripClaimData('deleg-1')).resolves.toMatchObject({ pendingRecords: true });
  });

  it('a marked but soft-deleted record is ignored', async () => {
    const { repo } = repoWithTrip({
      carrierDocsCompleteAtDeparture: false,
      vehicle: { pendingFields: ['type'], deletedAt: NOW },
      trailer: clean,
      driver: clean,
    });
    await expect(repo.findTripClaimData('deleg-1')).resolves.toEqual({
      pendingRecords: false,
      carrierDocsCompleteAtDeparture: false,
    });
  });

  it('no snapshot (a trip that never departed / a pre-release one) → null', async () => {
    const { repo } = repoWithTrip({
      carrierDocsCompleteAtDeparture: null,
      vehicle: clean,
      trailer: clean,
      driver: clean,
    });
    await expect(repo.findTripClaimData('deleg-1')).resolves.toMatchObject({
      carrierDocsCompleteAtDeparture: null,
    });
  });

  it('no such (or a soft-deleted) delegation → null', async () => {
    const { repo } = repoWithTrip(null);
    await expect(repo.findTripClaimData('deleg-x')).resolves.toBeNull();
  });
});

// ── docs/39 stage 1 — the archive reads ──

describe('CarriersRepository — archive reads (docs/39 §4.2, §4.6, §4.9, §4.11)', () => {
  const AT = new Date('2026-11-20T08:00:00.000Z');

  it('list(): the archive filters `deletedAt: { not: null }` (the extension then stays out), newest archived first', async () => {
    const findMany = jest.fn(async (_a: unknown) => [prismaRow({ deletedAt: AT })]);
    const repo = new CarriersRepository({ tx: { carrier: { findMany } } } as unknown as PrismaService);

    const rows = await repo.list({ archived: true, opiekunId: 'op-1', q: 'pwz', limit: 50 });

    const args = findMany.mock.calls[0]?.[0] as { where: Record<string, unknown>; orderBy: unknown };
    expect(args.where).toMatchObject({ opiekunId: 'op-1', deletedAt: { not: null } });
    expect(args.where.OR).toBeDefined();
    expect(args.orderBy).toEqual([{ deletedAt: 'desc' }, { createdAt: 'desc' }]);
    expect(rows[0]?.deletedAt).toEqual(AT);
  });

  it('list(): without `archived` no `deletedAt` key — the extension keeps it live-only, order unchanged', async () => {
    const findMany = jest.fn(async (_a: unknown) => []);
    const repo = new CarriersRepository({ tx: { carrier: { findMany } } } as unknown as PrismaService);

    await repo.list({ limit: 50 });
    await repo.list({ archived: false, limit: 50 });

    for (const call of findMany.mock.calls) {
      const args = call[0] as { where: Record<string, unknown>; orderBy: unknown };
      expect(args.where).not.toHaveProperty('deletedAt');
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
    }
  });

  it('findArchivedById(): `deletedAt: { not: null }` — a live carrier is not an archived one', async () => {
    const { repo, findFirst } = repoReturning(prismaRow({ deletedAt: AT }));

    const row = await repo.findArchivedById('c-1');

    expect((findFirst.mock.calls[0] as unknown[])[0]).toMatchObject({
      where: { id: 'c-1', deletedAt: { not: null } },
    });
    expect(row?.deletedAt).toEqual(AT);
  });

  it('findOpenWork(): live wyjazdy zgloszony / gotowy / w_trasie and wnioski NA_WERYFIKACJI / REKLAMACJA / OCZEKUJE_NA_AUTORYZACJE', async () => {
    const delegationFind = jest.fn(async (_a: unknown) => [
      { id: 'd-1', status: 'w_trasie', departureAt: AT, vehicle: { plateNumber: 'WX 1', sideNumber: 'B7' } },
      { id: 'd-2', status: 'zgloszony', departureAt: AT, vehicle: null },
    ]);
    const claimFind = jest.fn(async (_a: unknown) => [
      { id: 'cl-1', nrZgl: 'GWA/001/11/26', status: 'REKLAMACJA' },
    ]);
    const repo = new CarriersRepository({
      tx: { delegation: { findMany: delegationFind }, claim: { findMany: claimFind } },
    } as unknown as PrismaService);

    const work = await repo.findOpenWork('c-1');

    expect((delegationFind.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({
      carrierId: 'c-1',
      status: { in: ['zgloszony', 'gotowy', 'w_trasie'] },
    });
    expect((claimFind.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({
      carrierId: 'c-1',
      status: { in: ['NA_WERYFIKACJI', 'REKLAMACJA', 'OCZEKUJE_NA_AUTORYZACJE'] },
    });
    expect(work).toEqual({
      delegations: [
        { id: 'd-1', status: 'w_trasie', plateNumber: 'WX 1', sideNumber: 'B7', departureAt: AT },
        { id: 'd-2', status: 'zgloszony', plateNumber: null, sideNumber: null, departureAt: AT },
      ],
      claims: [{ id: 'cl-1', nrZgl: 'GWA/001/11/26', status: 'REKLAMACJA' }],
    });
  });

  it('findArchivedFleet(): rows whose `deletedAt` EQUALS the archive stamp, three tables', async () => {
    const vehicle = jest.fn(async (_a: unknown) => [
      { id: 'v-1', plateNumber: 'WX 1', sideNumber: null, type: 'STD', active: false },
    ]);
    const trailer = jest.fn(async (_a: unknown) => [
      { id: 't-1', plateNumber: 'WX 9', active: true, trailerType: { name: 'Firanka' } },
    ]);
    const driver = jest.fn(async (_a: unknown) => [
      { id: 'd-1', firstName: 'Jan', lastName: 'Nowak', active: true },
    ]);
    const repo = new CarriersRepository({
      tx: { vehicle: { findMany: vehicle }, trailer: { findMany: trailer }, driver: { findMany: driver } },
    } as unknown as PrismaService);

    const fleet = await repo.findArchivedFleet('c-1', AT);

    for (const m of [vehicle, trailer, driver]) {
      expect((m.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ carrierId: 'c-1', deletedAt: AT });
    }
    expect(fleet).toEqual({
      vehicles: [{ id: 'v-1', plateNumber: 'WX 1', sideNumber: null, type: 'STD', active: false }],
      trailers: [{ id: 't-1', plateNumber: 'WX 9', trailerType: 'Firanka', active: true }],
      drivers: [{ id: 'd-1', firstName: 'Jan', lastName: 'Nowak', active: true }],
    });
  });

  it('findArchiveRecords(): ONE audit read; the newest archiveCarrier / deleteCarrier row per carrier, actor + reason', async () => {
    const findMany = jest.fn(async (_a: unknown) => [
      {
        targetKey: 'c-1',
        metadata: { reason: 'Nowszy', method: 'POST' },
        user: { id: 'u-2', login: 'op2', name: null },
      },
      { targetKey: 'c-1', metadata: { reason: 'Starszy' }, user: { id: 'u-1', login: 'op1', name: 'Op' } },
      { targetKey: 'c-2', metadata: { method: 'DELETE' }, user: null },
    ]);
    const repo = new CarriersRepository({ tx: { auditLog: { findMany } } } as unknown as PrismaService);

    const out = await repo.findArchiveRecords(['c-1', 'c-2', 'c-1']);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        action: { in: ['archiveCarrier', 'deleteCarrier'] },
        targetType: 'Carrier',
        targetKey: { in: ['c-1', 'c-2'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(out.get('c-1')).toEqual({ by: { id: 'u-2', login: 'op2', name: null }, reason: 'Nowszy' });
    expect(out.get('c-2')).toEqual({ by: null, reason: null });
  });

  it('findArchiveRecords(): no ids → no query', async () => {
    const findMany = jest.fn(async (_a: unknown) => []);
    const repo = new CarriersRepository({ tx: { auditLog: { findMany } } } as unknown as PrismaService);

    expect((await repo.findArchiveRecords([])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('isLoginOfArchivedCarrier(): an archived carrier whose (nested, unfiltered) user has the login', async () => {
    const findFirst = jest.fn(async (_a: unknown): Promise<{ id: string } | null> => ({ id: 'c-1' }));
    const repo = new CarriersRepository({ tx: { carrier: { findFirst } } } as unknown as PrismaService);

    await expect(repo.isLoginOfArchivedCarrier('pwz1')).resolves.toBe(true);
    expect(findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { deletedAt: { not: null }, user: { login: 'pwz1' } },
    });
    findFirst.mockResolvedValueOnce(null);
    await expect(repo.isLoginOfArchivedCarrier('free')).resolves.toBe(false);
  });

  it('listIdsForOpiekun(): live only by default; `includeArchived` opts in through the escape hatch', async () => {
    const findMany = jest.fn(async (_a: unknown) => [{ id: 'c-1' }]);
    const repo = new CarriersRepository({ tx: { carrier: { findMany } } } as unknown as PrismaService);

    await repo.listIdsForOpiekun('op-1');
    await repo.listIdsForOpiekun('op-1', { includeArchived: true });

    expect(findMany.mock.calls[0]?.[0]).toEqual({
      where: { opiekunId: 'op-1', deletedAt: null },
      select: { id: true },
    });
    expect(findMany.mock.calls[1]?.[0]).toEqual({
      where: { opiekunId: 'op-1' },
      select: { id: true },
      [INCLUDE_SOFT_DELETED]: true,
    });
  });
});

describe('CarriersRepository.listForLookup — the «Przewoźnik» picker (docs/41 §4.3)', () => {
  function repoWith(rows: unknown[]) {
    const findMany = jest.fn(async (_a: unknown) => rows);
    const repo = new CarriersRepository({ tx: { carrier: { findMany } } } as unknown as PrismaService);
    return { repo, findMany };
  }

  /** The fleet marks filter — the same as `CarrierRow.pendingFleet` (docs/36 §2, §7). */
  const PENDING_CHILD = { where: { active: true, deletedAt: null, pendingFields: { isEmpty: false } } };

  const LEAN_SELECT = {
    id: true,
    company: true,
    nip: true,
    pendingFields: true,
    user: { select: { login: true, name: true } },
    // Filtered counts only — no child rows (no `vehicles` / `trailers` /
    // `drivers` keys in the select).
    _count: { select: { vehicles: PENDING_CHILD, trailers: PENDING_CHILD, drivers: PENDING_CHILD } },
  };

  const NO_FLEET_MARKS = { vehicles: 0, trailers: 0, drivers: 0 };

  it('lean select + filtered fleet-mark counts, live rows only, no take / orderBy (the service sorts and caps)', async () => {
    const { repo, findMany } = repoWith([]);
    await repo.listForLookup({});
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]?.[0]).toEqual({
      where: { deletedAt: null },
      select: LEAN_SELECT,
    });
  });

  it('opiekun scope + q over login, name, company and NIP (case-insensitive)', async () => {
    const { repo, findMany } = repoWith([]);
    await repo.listForLookup({ opiekunId: 'op-1', q: 'trans' });
    const contains = { contains: 'trans', mode: 'insensitive' };
    expect(findMany.mock.calls[0]?.[0]).toEqual({
      where: {
        deletedAt: null,
        opiekunId: 'op-1',
        OR: [
          { user: { login: contains } },
          { user: { name: contains } },
          { company: contains },
          { nip: contains },
        ],
      },
      select: LEAN_SELECT,
    });
  });

  it('flattens the user, keeps the own marks and maps the counts to pendingFleet', async () => {
    const { repo } = repoWith([
      {
        id: 'c-1',
        company: 'TRANS-POL',
        nip: '1234563218',
        pendingFields: ['accountEur'],
        user: { login: 'transpol', name: 'Jan Kowalski' },
        _count: { vehicles: 2, trailers: 0, drivers: 1 },
      },
      {
        id: 'c-2',
        company: null,
        nip: '',
        pendingFields: [],
        user: { login: 'pwz2', name: null },
        _count: { vehicles: 0, trailers: 0, drivers: 0 },
      },
    ]);
    await expect(repo.listForLookup({})).resolves.toEqual([
      {
        id: 'c-1',
        login: 'transpol',
        name: 'Jan Kowalski',
        company: 'TRANS-POL',
        nip: '1234563218',
        pendingFields: ['accountEur'],
        pendingFleet: { vehicles: 2, trailers: 0, drivers: 1 },
      },
      {
        id: 'c-2',
        login: 'pwz2',
        name: null,
        company: null,
        nip: '',
        pendingFields: [],
        pendingFleet: NO_FLEET_MARKS,
      },
    ]);
  });

  describe('which children count — the `_count` filter applied to fixture children', () => {
    interface Child {
      active: boolean;
      deletedAt: Date | null;
      pendingFields: string[];
    }
    type ChildWhere = { active: boolean; deletedAt: null; pendingFields: { isEmpty: boolean } };

    /** Evaluates exactly the keys the repository sends — fails on any other. */
    function matches(child: Child, where: ChildWhere): boolean {
      expect(Object.keys(where).sort()).toEqual(['active', 'deletedAt', 'pendingFields']);
      return (
        child.active === where.active &&
        child.deletedAt === where.deletedAt &&
        (child.pendingFields.length === 0) === where.pendingFields.isEmpty
      );
    }

    /** A Prisma stand-in that answers `_count.select.<relation>.where` over `fleet`. */
    function repoOverFleet(fleet: Record<'vehicles' | 'trailers' | 'drivers', Child[]>) {
      const findMany = jest.fn(async (args: unknown) => {
        const counts = (args as { select: { _count: { select: Record<string, { where: ChildWhere }> } } })
          .select._count.select;
        const count = (rel: 'vehicles' | 'trailers' | 'drivers'): number => {
          const spec = counts[rel];
          if (!spec) throw new Error(`no _count for ${rel}`);
          return fleet[rel].filter((c) => matches(c, spec.where)).length;
        };
        return [
          {
            id: 'c-1',
            company: null,
            nip: '',
            pendingFields: [],
            user: { login: 'pwz1', name: null },
            _count: { vehicles: count('vehicles'), trailers: count('trailers'), drivers: count('drivers') },
          },
        ];
      });
      return new CarriersRepository({ tx: { carrier: { findMany } } } as unknown as PrismaService);
    }

    const marked = (over: Partial<Child> = {}): Child => ({
      active: true,
      deletedAt: null,
      pendingFields: ['type'],
      ...over,
    });

    it('an ACTIVE, live child with a mark counts — per relation', async () => {
      const repo = repoOverFleet({ vehicles: [marked()], trailers: [marked(), marked()], drivers: [marked()] });
      const [row] = await repo.listForLookup({});
      expect(row?.pendingFleet).toEqual({ vehicles: 1, trailers: 2, drivers: 1 });
    });

    it('an inactive, a soft-deleted or an unmarked child does not', async () => {
      const others: Child[] = [
        marked({ active: false }),
        marked({ deletedAt: new Date('2026-11-30T10:00:00.000Z') }),
        marked({ pendingFields: [] }),
      ];
      const repo = repoOverFleet({ vehicles: others, trailers: others, drivers: others });
      const [row] = await repo.listForLookup({});
      expect(row?.pendingFleet).toEqual(NO_FLEET_MARKS);
    });
  });
});
