// Repository-level unit test for the delegation vehicle mini's km-guarantee
// rates. Prisma returns `Decimal` for `Vehicle.{rateDe,rateUe,rateExport,
// rateImport}`; the repository's `flatten` normalises them to `number | null`
// via the shared `decimalToNumber` helper (byte-identical to the vehicles /
// trailers repos). These tests pin that Decimal→number conversion at the seam
// it actually happens — `findById` runs `flatten` over the raw Prisma row.

import { NO_MATCH_ID } from '../../common/utils/no-match-id';
import { PrismaService } from '../prisma/prisma.service';
import { DelegationsRepository } from './delegations.repository';

// A Prisma `Decimal`-like stand-in: an object exposing `.toNumber()`. The raw
// Prisma client returns exactly this shape for `@db.Decimal` columns.
function decimal(n: number): { toNumber(): number } {
  return { toNumber: () => n };
}

/**
 * Builds a raw Prisma-shaped delegation row (the `include: includeShape()`
 * projection) with the four vehicle rates set to the supplied values. Rates may
 * be Decimal-like, a plain number, or null — mirroring what the client can hand
 * back after the soft-delete extension widens the inferred type.
 */
function rawRow(rates: {
  rateDe: { toNumber(): number } | number | null;
  rateUe: { toNumber(): number } | number | null;
  rateExport: { toNumber(): number } | number | null;
  rateImport: { toNumber(): number } | number | null;
}) {
  const d = new Date('2026-05-19T08:00:00.000Z');
  return {
    id: 'deleg-1',
    vehicleId: 'veh-1',
    vehicle: {
      id: 'veh-1',
      plateNumber: 'PL123',
      agreement: true,
      ...rates,
      ratesPlusTolls: true,
      plannerId: null,
      dispatchTeamId: null,
      dispatchTeam: null,
      planner: { id: 'plan-now', login: 'plan.now', name: 'Plan Now' },
    },
    // docs/29 — the trip's own planista (snapshot).
    plannerId: 'plan-trip',
    planner: { id: 'plan-trip', login: 'plan.trip', name: 'Plan Trip' },
    trailerId: 'trl-1',
    trailer: { id: 'trl-1', plateNumber: 'TR1' },
    driverId: 'drv-1',
    driver: { id: 'drv-1', firstName: 'Jan', lastName: 'Kowalski' },
    carrierId: 'carrier-1',
    carrier: { id: 'carrier-1', user: { login: 'pwz', name: 'Pwz' } },
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: '111',
    departureAt: d,
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-05-25T00:00:00.000Z'),
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zgloszony' as const,
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: 'user-1',
    reportedBy: { id: 'user-1', login: 'pwz', name: 'Pwz' },
    reportedAt: d,
    verifiedById: null,
    verifiedBy: null,
    verifiedAt: null,
    readyById: null,
    readyBy: null,
    readyAt: null,
    spedOrderNumber: null,
    notes: null,
    claim: null,
    createdAt: d,
    updatedAt: d,
    deletedAt: null,
  };
}

function makeRepo(row: ReturnType<typeof rawRow>): DelegationsRepository {
  const prisma = {
    tx: {
      delegation: {
        findFirst: jest.fn(async () => row),
      },
    },
  } as unknown as PrismaService;
  return new DelegationsRepository(prisma);
}

describe('DelegationsRepository — vehicle rate Decimal→number mapping', () => {
  it('converts Decimal-like rates to numbers on the flattened vehicle mini', async () => {
    const repo = makeRepo(
      rawRow({
        rateDe: decimal(1.05),
        rateUe: decimal(1.15),
        rateExport: decimal(1.25),
        rateImport: decimal(1.35),
      }),
    );
    const out = await repo.findById('deleg-1');
    expect(out?.vehicle?.rateDe).toBe(1.05);
    expect(out?.vehicle?.rateUe).toBe(1.15);
    expect(out?.vehicle?.rateExport).toBe(1.25);
    expect(out?.vehicle?.rateImport).toBe(1.35);
    // The mapped values are real numbers, not the Decimal wrapper.
    expect(typeof out?.vehicle?.rateDe).toBe('number');
    // «+ opłaty drogowe» is a plain boolean — carried through as is.
    expect(out?.vehicle?.ratesPlusTolls).toBe(true);
  });

  it('passes plain-number rates through unchanged', async () => {
    const repo = makeRepo(
      rawRow({ rateDe: 2, rateUe: 3, rateExport: 4, rateImport: 5 }),
    );
    const out = await repo.findById('deleg-1');
    expect(out?.vehicle?.rateDe).toBe(2);
    expect(out?.vehicle?.rateImport).toBe(5);
  });

  it('maps a missing (null) rate to null', async () => {
    const repo = makeRepo(
      rawRow({
        rateDe: null,
        rateUe: decimal(1.1),
        rateExport: null,
        rateImport: null,
      }),
    );
    const out = await repo.findById('deleg-1');
    expect(out?.vehicle?.rateDe).toBeNull();
    expect(out?.vehicle?.rateUe).toBe(1.1);
    expect(out?.vehicle?.rateExport).toBeNull();
    expect(out?.vehicle?.rateImport).toBeNull();
  });
});

// ── T3 (2026-11-13) — the vehicle team's dispatchers from team_members ──

describe('DelegationsRepository — vehicle dispatch team roster (T3)', () => {
  it('lists the team dispatchers from the membership rows, by login', async () => {
    const base = rawRow({ rateDe: null, rateUe: null, rateExport: null, rateImport: null });
    const row = {
      ...base,
      vehicle: {
        ...base.vehicle,
        dispatchTeamId: 'team-1',
        dispatchTeam: {
          id: 'team-1',
          name: '1.2.3',
          active: true,
          members: [
            { user: { id: 'd-2', name: 'Zofia', login: 'zofia' } },
            { user: { id: 'd-1', name: null, login: 'adam' } },
          ],
        },
      },
    } as unknown as ReturnType<typeof rawRow>;
    const out = await makeRepo(row).findById('deleg-1');
    expect(out?.vehicle?.dispatchTeam).toEqual({
      id: 'team-1',
      name: '1.2.3',
      active: true,
      dispatchers: [
        { id: 'd-1', name: null, login: 'adam' },
        { id: 'd-2', name: 'Zofia', login: 'zofia' },
      ],
    });
  });
});

// ── docs/29 — the planista snapshot on the trip ─────────────

describe('DelegationsRepository — planista snapshot (docs/29)', () => {
  const RATES = { rateDe: null, rateUe: null, rateExport: null, rateImport: null };

  function makeCapturingRepo(): {
    repo: DelegationsRepository;
    findMany: jest.Mock;
    updateMany: jest.Mock;
  } {
    const findMany = jest.fn(async () => [rawRow(RATES)]);
    const updateMany = jest.fn(async () => ({ count: 2 }));
    const prisma = {
      tx: {
        delegation: {
          findFirst: jest.fn(async () => rawRow(RATES)),
          findMany,
          updateMany,
        },
      },
    } as unknown as PrismaService;
    return { repo: new DelegationsRepository(prisma), findMany, updateMany };
  }

  it('maps the trip snapshot AND keeps the vehicle’s current planista apart', async () => {
    const { repo } = makeCapturingRepo();
    const out = await repo.findById('deleg-1');
    expect(out?.plannerId).toBe('plan-trip');
    expect(out?.planner).toEqual({ id: 'plan-trip', login: 'plan.trip', name: 'Plan Trip' });
    expect(out?.vehicle?.planner?.id).toBe('plan-now');
  });

  it('the planista list scope filters the trip column, not the vehicle relation', async () => {
    const { repo, findMany } = makeCapturingRepo();
    await repo.list({ plannerId: 'plan-trip', limit: 50 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0]
      .where;
    expect(where.plannerId).toBe('plan-trip');
    expect(where.vehicle).toBeUndefined();
  });

  it('the dyspozytor scope still reads the vehicle’s live team — IN his teams (T3)', async () => {
    const { repo, findMany } = makeCapturingRepo();
    await repo.list({ dispatchTeamIds: ['team-1', 'team-2'], limit: 50 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0]
      .where;
    expect(where.vehicle).toEqual({ dispatchTeamId: { in: ['team-1', 'team-2'] } });
    expect(where.plannerId).toBeUndefined();
  });

  it('a dyspozytor in no team: [] → an impossible id, never "no filter"', async () => {
    const { repo, findMany } = makeCapturingRepo();
    await repo.list({ dispatchTeamIds: [], limit: 50 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0]
      .where;
    expect(where.vehicle).toEqual({ dispatchTeamId: NO_MATCH_ID });
  });

  it('reassignPlannerSnapshot moves only the given statuses of the old planista on this vehicle', async () => {
    const { repo, updateMany } = makeCapturingRepo();
    const moved = await repo.reassignPlannerSnapshot({
      vehicleId: 'veh-1',
      fromPlannerId: 'p-old',
      toPlannerId: 'p-new',
      statuses: ['zgloszony', 'gotowy'],
    });
    expect(moved).toBe(2);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        vehicleId: 'veh-1',
        plannerId: 'p-old',
        status: { in: ['zgloszony', 'gotowy'] },
      },
      data: { plannerId: 'p-new' },
    });
  });
});

// ── docs/33 — GPS device, porozumienie scans, snapshots ─────

describe('DelegationsRepository — docs/33 time-rule fields', () => {
  const RATES = { rateDe: null, rateUe: null, rateExport: null, rateImport: null };
  const SCAN = { category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null };

  function withVehicle(vehicleExtra: Record<string, unknown>, rowExtra: Record<string, unknown> = {}) {
    const base = rawRow(RATES);
    return { ...base, ...rowExtra, vehicle: { ...base.vehicle, ...vehicleExtra } };
  }

  function repoOver(row: unknown): DelegationsRepository {
    const prisma = {
      tx: { delegation: { findFirst: jest.fn(async () => row) } },
    } as unknown as PrismaService;
    return new DelegationsRepository(prisma);
  }

  it('maps the live mounted device number and the porozumienie scans', async () => {
    const out = await repoOver(
      withVehicle({
        attachments: [SCAN],
        gpsDevice: { number: 'GPS-7', status: 'uzywany', deletedAt: null },
      }),
    ).findById('deleg-1');
    expect(out?.vehicle?.gpsDeviceNumber).toBe('GPS-7');
    expect(out?.vehicle?.agreementScans).toEqual([SCAN]);
  });

  it.each([
    ['soft-deleted device', { number: 'GPS-7', status: 'uzywany', deletedAt: new Date('2026-11-01T00:00:00Z') }],
    ['free device', { number: 'GPS-7', status: 'wolny', deletedAt: null }],
    ['device in service', { number: 'GPS-7', status: 'serwis', deletedAt: null }],
    ['no device', null],
  ])('%s → no live device', async (_label, gpsDevice) => {
    const out = await repoOver(withVehicle({ gpsDevice })).findById('deleg-1');
    expect(out?.vehicle?.gpsDeviceNumber).toBeNull();
  });

  it('maps the cancel / restore stamps and the snapshots; a row without them reads null / false', async () => {
    const stamped = await repoOver(
      withVehicle(
        {},
        {
          cancelledAt: new Date('2026-11-12T05:55:00Z'),
          cancelledById: null,
          cancelledBy: null,
          cancelReason: 'auto_stale',
          restoredAt: new Date('2026-11-12T09:00:00Z'),
          restoredById: 'admin-1',
          restoredBy: { id: 'admin-1', login: 'admin', name: 'Admin' },
          gpsDeviceNumberAtDeparture: 'GPS-7',
          breakAnchorAt: new Date('2026-11-02T00:00:00Z'),
          breakDeadlineAt: new Date('2026-11-17T00:00:00Z'),
          lateNotice: true,
        },
      ),
    ).findById('deleg-1');
    expect(stamped).toMatchObject({
      cancelReason: 'auto_stale',
      restoredById: 'admin-1',
      restoredBy: { login: 'admin' },
      gpsDeviceNumberAtDeparture: 'GPS-7',
      breakAnchorAt: new Date('2026-11-02T00:00:00Z'),
      lateNotice: true,
    });
    const bare = await repoOver(rawRow(RATES)).findById('deleg-1');
    expect(bare).toMatchObject({
      cancelReason: null,
      cancelledAt: null,
      restoredBy: null,
      gpsDeviceNumberAtDeparture: null,
      breakAnchorAt: null,
      breakDeadlineAt: null,
      lateNotice: false,
    });
    expect(bare?.vehicle?.agreementScans).toEqual([]);
  });

  it('the include asks for live agreement scans and the device status', async () => {
    const findFirst = jest.fn(async () => rawRow(RATES));
    const repo = new DelegationsRepository({
      tx: { delegation: { findFirst } },
    } as unknown as PrismaService);
    await repo.findById('deleg-1');
    const args = (findFirst.mock.calls[0] as unknown as [
      { include: { vehicle: { select: Record<string, unknown> } } },
    ])[0];
    expect(args.include.vehicle.select.attachments).toEqual({
      where: { category: 'agreement', deletedAt: null },
      select: { category: true, status: true, expiresAt: true, deletedAt: true },
    });
    expect(args.include.vehicle.select.gpsDevice).toEqual({
      select: { number: true, status: true, deletedAt: true },
    });
  });

  describe('findDepartureSnapshotInputs (markInTransit, ambient tx)', () => {
    const OCP = {
      category: 'insurance',
      status: 'approved',
      expiresAt: null,
      createdAt: new Date('2026-10-01T10:00:00Z'),
      deletedAt: null,
    };

    function snapshotRepo(opts: {
      device?: { number: string } | null;
      maxReturn?: Date | null;
      trip?: Record<string, unknown> | null;
    }) {
      const gpsFindFirst = jest.fn(async () => opts.device ?? null);
      const aggregate = jest.fn(async () => ({ _max: { actualReturnAt: opts.maxReturn ?? null } }));
      const delegationFindFirst = jest.fn(async () => opts.trip ?? null);
      const vehicleFindFirst = jest.fn(async () => null);
      const repo = new DelegationsRepository({
        tx: {
          gpsDevice: { findFirst: gpsFindFirst },
          delegation: { aggregate, findFirst: delegationFindFirst },
          vehicle: { findFirst: vehicleFindFirst },
        },
      } as unknown as PrismaService);
      return { repo, gpsFindFirst, aggregate, delegationFindFirst, vehicleFindFirst };
    }

    it('reads a live mounted device, the other zjechał trips and the trip documents', async () => {
      const { repo, gpsFindFirst, aggregate, delegationFindFirst, vehicleFindFirst } = snapshotRepo({});
      await repo.findDepartureSnapshotInputs('veh-1', 'deleg-1');
      expect(gpsFindFirst).toHaveBeenCalledWith({
        where: { vehicleId: 'veh-1', status: 'uzywany', deletedAt: null },
        select: { number: true },
      });
      expect(aggregate).toHaveBeenCalledWith({
        where: {
          vehicleId: 'veh-1',
          id: { not: 'deleg-1' },
          status: 'zjechal',
          deletedAt: null,
          actualReturnAt: { not: null },
        },
        _max: { actualReturnAt: true },
      });
      // Decision 2026-11-18 — the departing trip's OWN vehicle and carrier,
      // live files of any status (the shared predicates judge the status).
      expect(delegationFindFirst).toHaveBeenCalledWith({
        where: { id: 'deleg-1' },
        select: {
          vehicle: {
            select: {
              agreement: true,
              attachments: {
                where: { category: 'agreement', deletedAt: null },
                select: { category: true, status: true, expiresAt: true, deletedAt: true },
              },
            },
          },
          carrier: {
            select: {
              registryKind: true,
              cabotageDe: true,
              attachments: {
                where: { deletedAt: null },
                select: { category: true, status: true, expiresAt: true, createdAt: true, deletedAt: true },
              },
            },
          },
        },
      });
      // 2026-11-12: the break counts from the last return only — the former
      // agreement read for the break anchor (`agreementSince`) is gone.
      expect(vehicleFindFirst).not.toHaveBeenCalled();
    });

    it('maps the answers', async () => {
      const scan = { category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null };
      const found = await snapshotRepo({
        device: { number: 'GPS-7' },
        maxReturn: new Date('2026-11-02T23:30:00Z'),
        trip: {
          vehicle: { agreement: true, attachments: [scan] },
          carrier: { registryKind: 'krs', cabotageDe: true, attachments: [OCP] },
        },
      }).repo.findDepartureSnapshotInputs('veh-1', 'deleg-1');
      expect(found).toEqual({
        gpsDeviceNumber: 'GPS-7',
        lastReturnAt: new Date('2026-11-02T23:30:00Z'),
        agreement: { agreement: true, attachments: [scan] },
        carrierDocuments: { registryKind: 'krs', cabotageDe: true, files: [OCP] },
      });
    });

    it('nothing found → all empty (no device, no anchor, no documents)', async () => {
      const empty = await snapshotRepo({}).repo.findDepartureSnapshotInputs('veh-1', 'deleg-1');
      expect(empty).toEqual({
        gpsDeviceNumber: null,
        lastReturnAt: null,
        agreement: { agreement: null, attachments: [] },
        carrierDocuments: { registryKind: null, cabotageDe: false, files: [] },
      });
    });
  });

  it('update() passes the document snapshots through; findById maps them (null when absent)', async () => {
    const update = jest.fn(async () => ({
      ...rawRow(RATES),
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: false,
    }));
    const repo = new DelegationsRepository({
      tx: { delegation: { update } },
    } as unknown as PrismaService);
    const out = await repo.update('deleg-1', {
      status: 'w_trasie',
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: false,
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'deleg-1' },
        data: expect.objectContaining({
          status: 'w_trasie',
          agreementEffectiveAtDeparture: true,
          carrierDocsCompleteAtDeparture: false,
        }),
      }),
    );
    expect(out).toMatchObject({
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: false,
    });
    const bare = await repoOver(rawRow(RATES)).findById('deleg-1');
    expect(bare).toMatchObject({
      agreementEffectiveAtDeparture: null,
      carrierDocsCompleteAtDeparture: null,
    });
  });

  it('an update without the snapshot keys leaves them undefined (Prisma: untouched)', async () => {
    const update = jest.fn(async () => rawRow(RATES));
    const repo = new DelegationsRepository({
      tx: { delegation: { update } },
    } as unknown as PrismaService);
    await repo.update('deleg-1', { status: 'zjechal' });
    const data = (update.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data.agreementEffectiveAtDeparture).toBeUndefined();
    expect(data.carrierDocsCompleteAtDeparture).toBeUndefined();
    expect(data.gpsDeviceNumberAtDeparture).toBeUndefined();
  });

  it('findAppConfigValues returns key → value of the rows that exist', async () => {
    const findMany = jest.fn(async () => [{ key: 'delegation_min_notice_hours', value: '48' }]);
    const repo = new DelegationsRepository({
      tx: { appConfig: { findMany } },
    } as unknown as PrismaService);
    const out = await repo.findAppConfigValues([
      'delegation_min_notice_hours',
      'delegation_stale_grace_working_days',
    ]);
    expect(out).toEqual(new Map([['delegation_min_notice_hours', '48']]));
    expect(findMany).toHaveBeenCalledWith({
      where: { key: { in: ['delegation_min_notice_hours', 'delegation_stale_grace_working_days'] } },
      select: { key: true, value: true },
    });
  });
});

// ── docs/33 stage 4 — ?cancelReason and «Przywróć» ──────────

describe('DelegationsRepository — docs/33 stage 4 (filter, restore)', () => {
  const RATES = { rateDe: null, rateUe: null, rateExport: null, rateImport: null };

  it('list: ?cancelReason is a plain column predicate that ANDs with the rest', async () => {
    const findMany = jest.fn(async () => [rawRow(RATES)]);
    const repo = new DelegationsRepository({
      tx: { delegation: { findMany } },
    } as unknown as PrismaService);
    await repo.list({ status: 'anulowany', cancelReason: 'auto_stale', carrierOpiekunId: 'op-1', limit: 50 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({
      status: 'anulowany',
      cancelReason: 'auto_stale',
      carrier: { opiekunId: 'op-1' },
    });
  });

  it('list: no ?cancelReason → no predicate on the column', async () => {
    const findMany = jest.fn(async () => [rawRow(RATES)]);
    const repo = new DelegationsRepository({
      tx: { delegation: { findMany } },
    } as unknown as PrismaService);
    await repo.list({ limit: 50 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).not.toHaveProperty('cancelReason');
  });

  describe('findRestoreVehicleState', () => {
    function repoWith(vehicle: unknown): { repo: DelegationsRepository; findFirst: jest.Mock } {
      const findFirst = jest.fn(async () => vehicle);
      const repo = new DelegationsRepository({
        tx: { vehicle: { findFirst } },
      } as unknown as PrismaService);
      return { repo, findFirst };
    }
    const liveCarrier = { deletedAt: null, user: { active: true, deletedAt: null } };

    it('reads the live vehicle on the ambient tx with its planista, team (stage A) and carrier', async () => {
      const { repo, findFirst } = repoWith({
        active: true,
        plannerId: 'p-now',
        dispatchTeamId: 't-now',
        carrier: liveCarrier,
      });
      await expect(repo.findRestoreVehicleState('veh-1')).resolves.toEqual({
        vehicle: { active: true, plannerId: 'p-now', dispatchTeamId: 't-now' },
        carrierInactive: false,
      });
      expect(findFirst).toHaveBeenCalledWith({
        where: { id: 'veh-1', deletedAt: null },
        select: {
          active: true,
          plannerId: true,
          dispatchTeamId: true,
          carrier: { select: { deletedAt: true, user: { select: { active: true, deletedAt: true } } } },
        },
      });
    });

    it('a soft-deleted vehicle reads as null', async () => {
      const { repo } = repoWith(null);
      await expect(repo.findRestoreVehicleState('veh-1')).resolves.toEqual({
        vehicle: null,
        carrierInactive: false,
      });
    });

    it.each([
      ['a soft-deleted carrier', { deletedAt: new Date(), user: { active: true, deletedAt: null } }],
      ['an inactive login user', { deletedAt: null, user: { active: false, deletedAt: null } }],
      ['a soft-deleted login user', { deletedAt: null, user: { active: true, deletedAt: new Date() } }],
    ])('%s → carrierInactive', async (_label, carrier) => {
      const { repo } = repoWith({ active: true, plannerId: null, carrier });
      const out = await repo.findRestoreVehicleState('veh-1');
      expect(out.carrierInactive).toBe(true);
    });

    it('a switched-off vehicle is returned as such (the service decides)', async () => {
      const { repo } = repoWith({ active: false, plannerId: 'p-now', dispatchTeamId: null, carrier: liveCarrier });
      const out = await repo.findRestoreVehicleState('veh-1');
      expect(out.vehicle).toEqual({ active: false, plannerId: 'p-now', dispatchTeamId: null });
    });
  });

  describe('restoreAutoCancelled — the conditional write', () => {
    function repoWith(count: number): { repo: DelegationsRepository; updateMany: jest.Mock } {
      const updateMany = jest.fn(async () => ({ count }));
      const repo = new DelegationsRepository({
        tx: { delegation: { updateMany } },
      } as unknown as PrismaService);
      return { repo, updateMany };
    }
    const AT = new Date('2026-11-10T09:30:00.000Z');

    it('only an anulowany + auto_stale + never-restored live row; writes stamp + planista only', async () => {
      const { repo, updateMany } = repoWith(1);
      await expect(
        repo.restoreAutoCancelled('deleg-1', { restoredAt: AT, restoredById: 'admin-1', plannerId: 'p-now' }),
      ).resolves.toBe(true);
      expect(updateMany).toHaveBeenCalledWith({
        where: {
          id: 'deleg-1',
          status: 'anulowany',
          cancelReason: 'auto_stale',
          restoredAt: null,
          deletedAt: null,
        },
        data: { status: 'zgloszony', restoredAt: AT, restoredById: 'admin-1', plannerId: 'p-now' },
      });
    });

    it('matched nothing (double click / race) → false', async () => {
      const { repo } = repoWith(0);
      await expect(
        repo.restoreAutoCancelled('deleg-1', { restoredAt: AT, restoredById: 'admin-1', plannerId: null }),
      ).resolves.toBe(false);
    });
  });
});

// docs/39 §4.10 — the wyjazdy of an archived carrier stay listed with the
// «Archiwum» badge: the include reads `carrier.deletedAt` (the nested relation
// is not filtered by the soft-delete extension) and `flatten` maps it.
describe('DelegationsRepository — carrierArchived (docs/39 §4.10)', () => {
  const ARCHIVED_AT = new Date('2026-11-20T08:00:00.000Z');
  const RATES = { rateDe: null, rateUe: null, rateExport: null, rateImport: null };

  it('the include selects `carrier.deletedAt`', async () => {
    const findFirst = jest.fn(async () => rawRow(RATES));
    const repo = new DelegationsRepository({ tx: { delegation: { findFirst } } } as unknown as PrismaService);

    await repo.findById('deleg-1');

    const args = (findFirst.mock.calls[0] as unknown as [{ include: { carrier: { select: Record<string, unknown> } } }])[0];
    expect(args.include.carrier.select).toMatchObject({ id: true, deletedAt: true });
  });

  it('an archived carrier → `carrierArchived: true`; live / no `deletedAt` read → `false`', async () => {
    const archived = { ...rawRow(RATES), carrier: { id: 'carrier-1', deletedAt: ARCHIVED_AT, user: { login: 'pwz', name: 'Pwz' } } };
    const live = { ...rawRow(RATES), carrier: { id: 'carrier-1', deletedAt: null, user: { login: 'pwz', name: 'Pwz' } } };

    expect((await makeRepo(archived).findById('deleg-1'))?.carrierArchived).toBe(true);
    expect((await makeRepo(live).findById('deleg-1'))?.carrierArchived).toBe(false);
    expect((await makeRepo(rawRow(RATES)).findById('deleg-1'))?.carrierArchived).toBe(false);
  });
});

// docs/42 stage 2 (docs/14 §27.6) — the carrier's «Wyjazdy» list: departure
// order with an id tiebreak (the cursor stays the id), and a word search over
// plate / side number / driver. Staff lists are pinned unchanged.
describe('DelegationsRepository.list — carrier list mode (docs/42 stage 2)', () => {
  const RATES = { rateDe: null, rateUe: null, rateExport: null, rateImport: null };

  function capture(): { repo: DelegationsRepository; findMany: jest.Mock } {
    const findMany = jest.fn(async () => [rawRow(RATES)]);
    const repo = new DelegationsRepository({
      tx: { delegation: { findMany } },
    } as unknown as PrismaService);
    return { repo, findMany };
  }

  function argsOf(findMany: jest.Mock): Record<string, unknown> {
    return (findMany.mock.calls[0] as unknown as [Record<string, unknown>])[0];
  }

  const wordOr = (word: string): Record<string, unknown> => ({
    OR: [
      { vehicle: { plateNumber: { contains: word, mode: 'insensitive' } } },
      { vehicle: { sideNumber: { contains: word, mode: 'insensitive' } } },
      { driverNameSnapshot: { contains: word, mode: 'insensitive' } },
    ],
  });

  it('carrier: departureAt desc, id desc; the cursor is still the id', async () => {
    const { repo, findMany } = capture();
    await repo.list({ carrierId: 'carrier-1', carrierPortal: true, cursor: 'deleg-9', limit: 20 });
    const args = argsOf(findMany);
    expect(args.orderBy).toEqual([{ departureAt: 'desc' }, { id: 'desc' }]);
    expect(args).toMatchObject({ take: 21, skip: 1, cursor: { id: 'deleg-9' } });
  });

  it('carrier q: every word must hit plate / side number / driver (AND of ORs)', async () => {
    const { repo, findMany } = capture();
    await repo.list({ carrierId: 'carrier-1', carrierPortal: true, q: '  Kowalski   WX1 ', limit: 50 });
    const where = argsOf(findMany).where as Record<string, unknown>;
    expect(where.AND).toEqual([wordOr('Kowalski'), wordOr('WX1')]);
    expect(where).not.toHaveProperty('OR');
    expect(where.carrierId).toBe('carrier-1');
  });

  it('carrier q: one word → one clause; countries and carrier name are not searched', async () => {
    const { repo, findMany } = capture();
    await repo.list({ carrierId: 'carrier-1', carrierPortal: true, q: 'PL', limit: 50 });
    const where = argsOf(findMany).where as Record<string, unknown>;
    expect(where.AND).toEqual([wordOr('PL')]);
    expect(JSON.stringify(where)).not.toContain('departureCountry');
    expect(JSON.stringify(where)).not.toContain('login');
  });

  it('carrier q of only whitespace → no text predicate at all', async () => {
    const { repo, findMany } = capture();
    await repo.list({ carrierId: 'carrier-1', carrierPortal: true, q: '   ', limit: 50 });
    const where = argsOf(findMany).where as Record<string, unknown>;
    expect(where).not.toHaveProperty('AND');
    expect(where).not.toHaveProperty('OR');
  });

  it('carrier claimable picker: same order, the picker predicate stays', async () => {
    const { repo, findMany } = capture();
    await repo.list({ carrierId: 'carrier-1', carrierPortal: true, claimableOnly: true, limit: 50 });
    const args = argsOf(findMany);
    expect(args.orderBy).toEqual([{ departureAt: 'desc' }, { id: 'desc' }]);
    expect(args.where).toMatchObject({ status: 'zjechal', claim: { is: null } });
  });

  it('staff (no carrier mode): createdAt desc and the single-string q over seven fields', async () => {
    const { repo, findMany } = capture();
    await repo.list({ q: 'Jan Kow', cursor: 'deleg-3', limit: 50 });
    const args = argsOf(findMany);
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
    expect(args).toMatchObject({ skip: 1, cursor: { id: 'deleg-3' } });
    const where = args.where as Record<string, unknown>;
    expect(where).not.toHaveProperty('AND');
    expect(where.OR).toEqual([
      { departureCountry: { contains: 'Jan Kow', mode: 'insensitive' } },
      { returnCountry: { contains: 'Jan Kow', mode: 'insensitive' } },
      { driverNameSnapshot: { contains: 'Jan Kow', mode: 'insensitive' } },
      { vehicle: { plateNumber: { contains: 'Jan Kow', mode: 'insensitive' } } },
      { vehicle: { sideNumber: { contains: 'Jan Kow', mode: 'insensitive' } } },
      { carrier: { user: { name: { contains: 'Jan Kow', mode: 'insensitive' } } } },
      { carrier: { user: { login: { contains: 'Jan Kow', mode: 'insensitive' } } } },
    ]);
  });

  it('claimNrZgl: read next to the claim id; null without a wniosek', async () => {
    const { repo, findMany } = capture();
    findMany.mockResolvedValueOnce([
      { ...rawRow(RATES), claim: { id: 'claim-1', nrZgl: 'GWA/007/11/26' } },
      { ...rawRow(RATES), id: 'deleg-2', claim: null },
    ]);
    const rows = await repo.list({ limit: 50 });
    expect(rows.map((r) => [r.claimId, r.claimNrZgl])).toEqual([
      ['claim-1', 'GWA/007/11/26'],
      [null, null],
    ]);
    const include = argsOf(findMany).include as Record<string, unknown>;
    expect(include.claim).toEqual({ select: { id: true, nrZgl: true } });
  });
});
