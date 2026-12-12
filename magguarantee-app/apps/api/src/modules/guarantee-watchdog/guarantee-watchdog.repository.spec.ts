// GuaranteeWatchdogRepository — the scope query after docs/31 §4.5
// (2026-11-04): vehicles «na porozumieniu» = flag + approved live porozumienie
// scan, decided by the SHARED predicate in TypeScript (not in SQL); the scans
// ride the same read (no N+1); the last-return lookup covers only the vehicles
// that passed. Plus `findLiveVehicleIds` for the cron's out-of-scope pass, and
// (docs/33 stage 3a) the active outing the watchdog reads — live rows only,
// with status + planned departure. Prisma is a recording fake.

import type { PrismaService } from '../prisma/prisma.service';
import {
  GuaranteeWatchdogRepository,
  pickWatchdogDelegation,
} from './guarantee-watchdog.repository';

const CARRIER = {
  id: 'car-1',
  opiekunId: 'op-1',
  userId: 'usr-1',
  user: { name: 'TransLogis', login: 'translogis' },
};

function scan(overrides: Record<string, unknown> = {}) {
  return {
    category: 'agreement',
    status: 'approved',
    expiresAt: new Date('2027-12-31T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function vehicle(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    plateNumber: `WX ${id}`,
    sideNumber: null,
    agreement: true,
    attachments: [scan()],
    carrier: CARRIER,
    delegations: [],
    ...overrides,
  };
}

function harness(vehicles: unknown[], liveIds: string[] = []) {
  const client = {
    vehicle: {
      findMany: jest.fn(async (args: { select: Record<string, unknown> }) =>
        'attachments' in args.select
          ? vehicles
          : liveIds.map((id) => ({ id })),
      ),
    },
    delegation: {
      groupBy: jest.fn(async () => [
        {
          vehicleId: 'v-ok',
          _max: { actualReturnAt: new Date('2026-10-20T15:00:00.000Z') },
        },
      ]),
    },
  };
  const repo = new GuaranteeWatchdogRepository({ client } as unknown as PrismaService);
  return { repo, client };
}

type FindManyArgs = {
  where: Record<string, unknown>;
  select: {
    attachments: { where: Record<string, unknown> };
    delegations: Record<string, unknown>;
  };
};

describe('findGuaranteedVehiclesInScope', () => {
  it('keeps only vehicles «na porozumieniu» — flag + approved live scan (expired counts)', async () => {
    const h = harness([
      vehicle('v-ok'),
      vehicle('v-expired', {
        attachments: [scan({ expiresAt: new Date('2020-01-31T00:00:00.000Z') })],
      }),
      vehicle('v-pending', { attachments: [scan({ status: 'pending' })] }),
      vehicle('v-rejected', { attachments: [scan({ status: 'rejected' })] }),
      vehicle('v-none', { attachments: [] }),
      vehicle('v-flag-null', { agreement: null }),
    ]);

    const rows = await h.repo.findGuaranteedVehiclesInScope();

    expect(rows.map((r) => r.vehicleId)).toEqual(['v-ok', 'v-expired']);
  });

  it('reads the live agreement scans in the same query; SQL only narrows (no status rule in SQL)', async () => {
    const h = harness([vehicle('v-ok')]);

    await h.repo.findGuaranteedVehiclesInScope();

    expect(h.client.vehicle.findMany).toHaveBeenCalledTimes(1);
    const args = h.client.vehicle.findMany.mock.calls[0]?.[0] as unknown as FindManyArgs;
    expect(args.where).toEqual({
      agreement: true,
      active: true,
      deletedAt: null,
      carrier: { deletedAt: null },
    });
    // Nested reads bypass the soft-delete extension → live filter explicit.
    // The status rule stays in the shared predicate, not here.
    expect(args.select.attachments.where).toEqual({
      category: 'agreement',
      deletedAt: null,
    });
  });

  it('looks up last returns only for the vehicles that passed the predicate', async () => {
    const h = harness([
      vehicle('v-ok'),
      vehicle('v-pending', { attachments: [scan({ status: 'pending' })] }),
    ]);

    await h.repo.findGuaranteedVehiclesInScope();

    const groupArgs = h.client.delegation.groupBy.mock.calls[0] as unknown as [
      { where: { vehicleId: { in: string[] } } },
    ];
    expect(groupArgs[0].where.vehicleId.in).toEqual(['v-ok']);
  });

  // 2026-11-12: the counter starts at the first zjechał only. The scans and
  // `agreementSince` still decide the scope but no longer date anything, so
  // neither rides the row, and the approval stamps are not even read.
  it('maps the row: identity, active outing, last return — no agreement anchor inputs', async () => {
    const h = harness([vehicle('v-ok')]);

    const [row] = await h.repo.findGuaranteedVehiclesInScope();

    expect(row).toEqual({
      vehicleId: 'v-ok',
      plateNumber: 'WX v-ok',
      sideNumber: null,
      activeDelegation: null,
      lastReturnAt: new Date('2026-10-20T15:00:00.000Z'),
      carrier: { id: 'car-1', name: 'TransLogis', opiekunId: 'op-1', userId: 'usr-1' },
    });
    const args = h.client.vehicle.findMany.mock.calls[0]?.[0] as unknown as {
      select: Record<string, unknown> & { attachments: { select: Record<string, unknown> } };
    };
    expect(args.select).not.toHaveProperty('agreementSince');
    expect(args.select.attachments.select).toEqual({
      category: true,
      status: true,
      expiresAt: true,
      deletedAt: true,
    });
  });

  it('a never-returned vehicle «na porozumieniu» stays in scope with lastReturnAt null', async () => {
    const h = harness([vehicle('v-new')]);

    const [row] = await h.repo.findGuaranteedVehiclesInScope();

    expect(row).toMatchObject({ vehicleId: 'v-new', lastReturnAt: null });
  });

  // docs/33 §4.3 (stage 3a). Nested relation reads bypass the soft-delete
  // extension: before the fix this select had no `deletedAt` filter, so a
  // SOFT-DELETED active wyjazd silenced the counter. The fake does not filter,
  // so the guarantee is the `where` the repository sends.
  it('reads the active outings live only (deletedAt: null) with status + planned departure — soft-delete regression', async () => {
    const h = harness([vehicle('v-ok')]);

    await h.repo.findGuaranteedVehiclesInScope();

    const args = h.client.vehicle.findMany.mock.calls[0]?.[0] as unknown as FindManyArgs;
    expect(args.select.delegations).toEqual({
      where: {
        status: { in: ['zgloszony', 'gotowy', 'w_trasie'] },
        deletedAt: null,
      },
      select: { id: true, status: true, departureAt: true },
    });
  });

  it('maps the active outing: id, status, planned departure (true UTC, unchanged)', async () => {
    const departureAt = new Date('2026-11-22T23:30:00.000Z');
    const h = harness([
      vehicle('v-ok', { delegations: [{ id: 'd-1', status: 'zgloszony', departureAt }] }),
    ]);

    const [row] = await h.repo.findGuaranteedVehiclesInScope();

    expect(row?.activeDelegation).toEqual({ id: 'd-1', status: 'zgloszony', departureAt });
  });

  it('skips the last-return query when nothing is in scope', async () => {
    const h = harness([vehicle('v-pending', { attachments: [scan({ status: 'pending' })] })]);

    expect(await h.repo.findGuaranteedVehiclesInScope()).toEqual([]);
    expect(h.client.delegation.groupBy).not.toHaveBeenCalled();
  });
});

describe('pickWatchdogDelegation (≤ 1 active per vehicle is app-level only)', () => {
  const at = (iso: string) => new Date(iso);

  it('no rows → null', () => {
    expect(pickWatchdogDelegation([])).toBeNull();
  });

  it('one active row → that row', () => {
    expect(
      pickWatchdogDelegation([{ id: 'd-1', status: 'gotowy', departureAt: at('2026-11-23T06:00:00Z') }]),
    ).toEqual({ id: 'd-1', status: 'gotowy', departureAt: at('2026-11-23T06:00:00Z') });
  });

  it('anomaly: w_trasie wins over an earlier-planned zgloszony (it always silences)', () => {
    expect(
      pickWatchdogDelegation([
        { id: 'd-zgl', status: 'zgloszony', departureAt: at('2026-11-02T08:00:00Z') },
        { id: 'd-route', status: 'w_trasie', departureAt: at('2026-12-01T08:00:00Z') },
      ])?.id,
    ).toBe('d-route');
  });

  it('anomaly: two declared outings → the earliest planned departure', () => {
    expect(
      pickWatchdogDelegation([
        { id: 'd-late', status: 'zgloszony', departureAt: at('2026-12-01T08:00:00Z') },
        { id: 'd-early', status: 'gotowy', departureAt: at('2026-11-10T08:00:00Z') },
      ])?.id,
    ).toBe('d-early');
  });

  it('terminal statuses are ignored', () => {
    expect(
      pickWatchdogDelegation([
        { id: 'd-z', status: 'zjechal', departureAt: at('2026-11-02T08:00:00Z') },
        { id: 'd-a', status: 'anulowany', departureAt: at('2026-11-03T08:00:00Z') },
      ]),
    ).toBeNull();
  });
});

describe('findLiveVehicleIds', () => {
  it('returns the alive subset (active, not deleted, carrier alive) in one query', async () => {
    const h = harness([], ['v-1']);

    const live = await h.repo.findLiveVehicleIds(['v-1', 'v-2']);

    expect([...live]).toEqual(['v-1']);
    expect(h.client.vehicle.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['v-1', 'v-2'] },
        active: true,
        deletedAt: null,
        carrier: { deletedAt: null },
      },
      select: { id: true },
    });
  });

  it('no ids → no query', async () => {
    const h = harness([]);

    expect((await h.repo.findLiveVehicleIds([])).size).toBe(0);
    expect(h.client.vehicle.findMany).not.toHaveBeenCalled();
  });
});

// docs/39 §5 — an archived carrier leaves the watchdog's episode list too.
// `GuaranteeIdleEpisode` is no soft-delete model and the `carrier` relation
// filter is nested, so the carrier's `deletedAt: null` must be explicit.
describe('GuaranteeWatchdogRepository.listEpisodes — archived carriers excluded (docs/39 §5)', () => {
  function episodesHarness() {
    const findMany = jest.fn(async (_args: unknown) => []);
    const repo = new GuaranteeWatchdogRepository({
      client: { guaranteeIdleEpisode: { findMany } },
    } as unknown as PrismaService);
    const where = () => (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
    return { repo, where };
  }

  it('admin (no scope): `carrier.deletedAt: null` only', async () => {
    const { repo, where } = episodesHarness();
    await repo.listEpisodes({ limit: 50 });
    expect(where()).toEqual({ carrier: { deletedAt: null } });
  });

  it('opiekun scope: merged with `carrier.opiekunId`', async () => {
    const { repo, where } = episodesHarness();
    await repo.listEpisodes({ opiekunScopeId: 'op-1', state: 'violated' as never, limit: 50 });
    expect(where()).toEqual({ state: 'violated', carrier: { deletedAt: null, opiekunId: 'op-1' } });
  });

  it('carrier `/me` scope: merged with `carrier.userId`; a carrierId filter stays top-level', async () => {
    const { repo, where } = episodesHarness();
    await repo.listEpisodes({ carrierUserScopeId: 'usr-1', carrierId: 'car-1', limit: 50 });
    expect(where()).toEqual({ carrierId: 'car-1', carrier: { deletedAt: null, userId: 'usr-1' } });
  });
});
