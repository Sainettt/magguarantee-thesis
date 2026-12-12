/**
 * DB-backed regression for the "empty scope → 0 rows" filters (prod 500,
 * 2026-11-06). A dyspozytor without a team (every dyspozytor right after the
 * first Google login) and an opiekun supervising no carrier are scoped with an
 * impossible id. Those ids used to be free-form strings
 * (`'__no_dispatch_team__'`, `'__no_such_vehicle__'`, …); every id / FK column
 * is `@db.Uuid`, so Prisma threw P2023 «Error creating UUID» before the query
 * ran and the route answered 500 instead of an empty list.
 *
 * The unit specs mock the repositories, which accept any string — that is why
 * this slipped through. This spec runs each repository query that receives
 * the sentinel against real Postgres and expects an empty result.
 *
 * Read-only (creates no rows). Skipped when `DATABASE_URL` is not set.
 */

import { prisma } from '@magguarantee/database';

import { NO_MATCH_ID } from '../src/common/utils/no-match-id';
import { DelegationsRepository } from '../src/modules/delegations/delegations.repository';
import { DriversRepository } from '../src/modules/drivers/drivers.repository';
import { GpsRepository } from '../src/modules/integrations/gps/gps.repository';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TrailersRepository } from '../src/modules/trailers/trailers.repository';
import {
  NO_TEAM_SENTINEL,
  VehiclesRepository,
} from '../src/modules/vehicles/vehicles.repository';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('empty-scope sentinel', () => {
  it('is a valid uuid (id columns are @db.Uuid)', () => {
    expect(NO_MATCH_ID).toMatch(UUID_RE);
    expect(NO_TEAM_SENTINEL).toBe(NO_MATCH_ID);
  });
});

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('empty scope — real Prisma queries (prod 500, 2026-11-06)', () => {
  const prismaService = new PrismaService();
  const delegations = new DelegationsRepository(prismaService);
  const vehicles = new VehiclesRepository(prismaService);
  const drivers = new DriversRepository(prismaService);
  const trailers = new TrailersRepository(prismaService);
  const gps = new GpsRepository(prismaService);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // T3 (2026-11-13): the scope is a LIST of teams; `[]` becomes the sentinel.
  describe('dyspozytor without a team', () => {
    it('GET /delegations → []', async () => {
      await expect(
        delegations.list({ dispatchTeamIds: [], limit: 50 }),
      ).resolves.toEqual([]);
    });

    it('GET /vehicles → []', async () => {
      await expect(
        vehicles.list({ dispatchTeamIds: [], limit: 50 }),
      ).resolves.toEqual([]);
    });

    it('GET /vehicles with the admin single-team sentinel → [] (unchanged)', async () => {
      await expect(
        vehicles.list({ dispatchTeamId: NO_TEAM_SENTINEL, limit: 50 }),
      ).resolves.toEqual([]);
    });

    it('km-report board → []', async () => {
      await expect(
        vehicles.listActiveForBoard({ dispatchTeamIds: [] }),
      ).resolves.toEqual([]);
    });

    it('GPS map → []', async () => {
      await expect(
        gps.findManyForGps({ kind: 'dyspozytor', teamIds: [] }),
      ).resolves.toEqual([]);
    });
  });

  describe('opiekun supervising no carrier', () => {
    it('GET /vehicles → []', async () => {
      await expect(vehicles.list({ carrierIds: [], limit: 50 })).resolves.toEqual(
        [],
      );
    });

    it('km-report board → []', async () => {
      await expect(
        vehicles.listActiveForBoard({ carrierIds: [] }),
      ).resolves.toEqual([]);
    });

    it('GET /drivers → []', async () => {
      await expect(drivers.list({ carrierIds: [], limit: 50 })).resolves.toEqual(
        [],
      );
    });

    it('GET /trailers → []', async () => {
      await expect(
        trailers.list({ carrierIds: [], limit: 50 }),
      ).resolves.toEqual([]);
    });
  });
});
