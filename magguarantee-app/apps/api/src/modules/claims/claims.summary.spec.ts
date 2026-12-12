// docs/42 stage 2 (docs/14 §27.7, §27.7.1) — `GET /claims/summary` and the
// `GET /claims?sort=` order.
//
// The summary runs the REAL `ClaimsRepository.summary` over a small in-memory
// Prisma fake that evaluates the `where` it receives (`groupBy` / `aggregate`
// are exactly the two calls the soft-delete extension does NOT filter, so the
// explicit `deletedAt: null` is part of what is tested). The service picks the
// scope (`_scopeListFilters`, the list's own) and the Europe/Warsaw month.

import { ForbiddenException } from '@nestjs/common';

import type { ClaimStatus } from '@magguarantee/shared';

import type { AuditWriter } from '../audit/audit.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import { ClaimsRepository } from './claims.repository';
import { ClaimsService } from './claims.service';
import type { NrZglService } from './nr-zgl.service';
import { makeAuthUser } from '../../common/testing/make-auth-user';

const CARRIER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CARRIER_ID = '22222222-2222-4222-8222-222222222222';
const CARRIER_USER = 'u-przewoznik-1';

/** The columns the summary reads. */
interface SummaryRow {
  carrierId: string;
  status: ClaimStatus;
  statusBeforeReklamacja: ClaimStatus | null;
  decidedAt: Date | null;
  statusChangedAt: Date | null;
  deletedAt: Date | null;
  paymentEur: number;
  amountApproved: number | null;
}

function row(overrides: Partial<SummaryRow>): SummaryRow {
  return {
    carrierId: CARRIER_ID,
    status: 'NA_WERYFIKACJI',
    statusBeforeReklamacja: null,
    decidedAt: null,
    statusChangedAt: null,
    deletedAt: null,
    paymentEur: 0,
    amountApproved: null,
    ...overrides,
  };
}

/** Prisma `Decimal`-like — the repository converts with `toNumber()`. */
function decimal(n: number): { toNumber(): number } {
  return { toNumber: () => n };
}

/** Evaluates the subset of Prisma `where` the summary uses. */
function matches(where: Record<string, unknown>, r: SummaryRow): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') {
      return (cond as Record<string, unknown>[]).some((c) => matches(c, r));
    }
    const value = r[key as keyof SummaryRow];
    if (cond === null) return value === null;
    if (typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { in?: unknown[]; gte?: Date; lt?: Date };
      if (c.in && !c.in.includes(value)) return false;
      if (c.gte && !(value instanceof Date && value >= c.gte)) return false;
      if (c.lt && !(value instanceof Date && value < c.lt)) return false;
      return true;
    }
    return value === cond;
  });
}

function makePrisma(rows: SummaryRow[]): {
  prisma: PrismaService;
  groupBy: jest.Mock;
  aggregate: jest.Mock;
} {
  const groupBy = jest.fn(async (args: { where: Record<string, unknown> }) => {
    const hits = rows.filter((r) => matches(args.where, r));
    const statuses = [...new Set(hits.map((r) => r.status))];
    return statuses.map((status) => {
      const group = hits.filter((r) => r.status === status);
      return {
        status,
        _count: { _all: group.length },
        _sum: { paymentEur: decimal(group.reduce((acc, r) => acc + r.paymentEur, 0)) },
      };
    });
  });
  const aggregate = jest.fn(async (args: { where: Record<string, unknown> }) => {
    const hits = rows.filter((r) => matches(args.where, r));
    return {
      _count: { _all: hits.length },
      _sum: {
        amountApproved:
          hits.length === 0 ? null : decimal(hits.reduce((acc, r) => acc + (r.amountApproved ?? 0), 0)),
      },
    };
  });
  const prisma = { tx: { claim: { groupBy, aggregate } } } as unknown as PrismaService;
  return { prisma, groupBy, aggregate };
}

function auth(role: AuthUser['role'], sub = `u-${role}`): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: 'actor',
    email: 'actor@example.com',
    name: 'Actor',
    mustChangePassword: false,
  });
}

function makeService(rows: SummaryRow[]) {
  const fake = makePrisma(rows);
  const repo = new ClaimsRepository(fake.prisma);
  const carriers = {
    findIdByUserId: jest.fn(async (userId: string) => (userId === CARRIER_USER ? CARRIER_ID : null)),
  } as unknown as CarriersRepository;
  const noop = {} as unknown;
  const service = new ClaimsService(
    repo,
    carriers,
    noop as VehiclesRepository,
    noop as DriversRepository,
    noop as TrailersRepository,
    noop as KmCalcService,
    noop as NrZglService,
    fake.prisma,
    noop as AuditWriter,
  );
  return { service, ...fake };
}

const CARRIER = auth('przewoznik', CARRIER_USER);

describe('ClaimsService.summary — the «Wnioski» tiles (docs/42 stage 2)', () => {
  afterEach(() => jest.useRealTimers());
  const at = (iso: string): void => {
    jest.useFakeTimers().setSystemTime(new Date(iso));
  };

  it('no wnioski → zeros, with the current Warsaw month', async () => {
    at('2026-12-15T12:00:00.000Z');
    const { service } = makeService([]);
    await expect(service.summary(CARRIER)).resolves.toEqual({
      pending: { count: 0, sumEur: 0, awaitingAuthorizationCount: 0 },
      accepted: { month: '2026-12', count: 0, sumEur: 0 },
    });
  });

  it('pending = NA_WERYFIKACJI + OCZEKUJE_NA_AUTORYZACJE, Σ paymentEur, awaiting counted apart', async () => {
    at('2026-12-15T12:00:00.000Z');
    const { service } = makeService([
      row({ status: 'NA_WERYFIKACJI', paymentEur: 100.1 }),
      row({ status: 'NA_WERYFIKACJI', paymentEur: 0.2 }),
      row({ status: 'OCZEKUJE_NA_AUTORYZACJE', paymentEur: 900 }),
      // Not pending:
      row({ status: 'ZAAKCEPTOWANO', paymentEur: 5_000 }),
      row({ status: 'ODRZUCONO', paymentEur: 5_000 }),
      row({ status: 'REKLAMACJA', statusBeforeReklamacja: 'ODRZUCONO', paymentEur: 5_000 }),
      // Soft-deleted (groupBy is not filtered by the extension):
      row({ status: 'NA_WERYFIKACJI', paymentEur: 5_000, deletedAt: new Date('2026-12-01T00:00:00Z') }),
    ]);
    const out = await service.summary(CARRIER);
    expect(out.pending).toEqual({ count: 3, sumEur: 1_000.3, awaitingAuthorizationCount: 1 });
  });

  it('accepted: by the Warsaw month of decidedAt — 2026-11-30T23:30Z is December, 22:30Z is not', async () => {
    at('2026-12-15T12:00:00.000Z');
    const { service } = makeService([
      row({ status: 'ZAAKCEPTOWANO', decidedAt: new Date('2026-11-30T23:30:00Z'), amountApproved: 300 }),
      // 23:30 on 30 November in Warsaw — last month:
      row({ status: 'ZAAKCEPTOWANO', decidedAt: new Date('2026-11-30T22:30:00Z'), amountApproved: 7_000 }),
      // Last second of December in Warsaw (22:59:59Z on the 31st) still counts:
      row({ status: 'ZAAKCEPTOWANO', decidedAt: new Date('2026-12-31T22:59:59Z'), amountApproved: 0.5 }),
    ]);
    const out = await service.summary(CARRIER);
    expect(out.accepted).toEqual({ month: '2026-12', count: 2, sumEur: 300.5 });
  });

  it('at 2026-11-30T23:30Z the current month is already December', async () => {
    at('2026-11-30T23:30:00.000Z');
    const { service, aggregate } = makeService([]);
    const out = await service.summary(CARRIER);
    expect(out.accepted.month).toBe('2026-12');
    const where = (aggregate.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where.decidedAt).toEqual({
      gte: new Date('2026-11-30T23:00:00.000Z'),
      lt: new Date('2026-12-31T23:00:00.000Z'),
    });
  });

  it('at 2026-12-31T23:30Z the current month is January of the next year', async () => {
    at('2026-12-31T23:30:00.000Z');
    const { service } = makeService([
      row({ status: 'ZAAKCEPTOWANO', decidedAt: new Date('2026-12-31T23:10:00Z'), amountApproved: 40 }),
      row({ status: 'ZAAKCEPTOWANO', decidedAt: new Date('2026-12-31T22:50:00Z'), amountApproved: 60 }),
    ]);
    const out = await service.summary(CARRIER);
    expect(out.accepted).toEqual({ month: '2027-01', count: 1, sumEur: 40 });
  });

  it('a reklamacja after the decision does not move the wniosek to another month', async () => {
    // Decided in November; the reklamacja was decided in December — its roll-back
    // re-stamped `statusChangedAt`, not `decidedAt`.
    const decidedInNovember = row({
      status: 'ZAAKCEPTOWANO',
      statusBeforeReklamacja: 'ZAAKCEPTOWANO',
      decidedAt: new Date('2026-11-20T10:00:00Z'),
      statusChangedAt: new Date('2026-12-05T10:00:00Z'),
      amountApproved: 250,
    });
    at('2026-12-15T12:00:00.000Z');
    expect((await makeService([decidedInNovember]).service.summary(CARRIER)).accepted).toEqual({
      month: '2026-12',
      count: 0,
      sumEur: 0,
    });
    at('2026-11-25T12:00:00.000Z');
    expect((await makeService([decidedInNovember]).service.summary(CARRIER)).accepted).toEqual({
      month: '2026-11',
      count: 1,
      sumEur: 250,
    });
  });

  it('a pending reklamacja on an accepted wniosek still counts as accepted; on a rejected one it does not', async () => {
    at('2026-12-15T12:00:00.000Z');
    const decidedAt = new Date('2026-12-03T10:00:00Z');
    const { service } = makeService([
      row({ status: 'REKLAMACJA', statusBeforeReklamacja: 'ZAAKCEPTOWANO', decidedAt, amountApproved: 120 }),
      row({ status: 'REKLAMACJA', statusBeforeReklamacja: 'ODRZUCONO', decidedAt, amountApproved: null }),
      row({ status: 'ODRZUCONO', decidedAt, amountApproved: null }),
    ]);
    expect((await service.summary(CARRIER)).accepted).toEqual({ month: '2026-12', count: 1, sumEur: 120 });
  });

  it('a wniosek decided before the column existed (decidedAt null) is not counted', async () => {
    at('2026-12-15T12:00:00.000Z');
    const { service } = makeService([
      row({ status: 'ZAAKCEPTOWANO', decidedAt: null, statusChangedAt: new Date('2026-12-02T10:00:00Z'), amountApproved: 99 }),
    ]);
    expect((await service.summary(CARRIER)).accepted.count).toBe(0);
  });

  it('soft-deleted accepted wnioski are not counted (aggregate is not filtered by the extension)', async () => {
    at('2026-12-15T12:00:00.000Z');
    const { service } = makeService([
      row({
        status: 'ZAAKCEPTOWANO',
        decidedAt: new Date('2026-12-02T10:00:00Z'),
        amountApproved: 99,
        deletedAt: new Date('2026-12-03T10:00:00Z'),
      }),
    ]);
    expect((await service.summary(CARRIER)).accepted.count).toBe(0);
  });

  describe('scope — the same as GET /claims', () => {
    const decidedAt = new Date('2026-12-02T10:00:00Z');
    const rows = [
      row({ carrierId: CARRIER_ID, status: 'NA_WERYFIKACJI', paymentEur: 10 }),
      row({ carrierId: OTHER_CARRIER_ID, status: 'NA_WERYFIKACJI', paymentEur: 20 }),
      row({ carrierId: CARRIER_ID, status: 'ZAAKCEPTOWANO', decidedAt, amountApproved: 1 }),
      row({ carrierId: OTHER_CARRIER_ID, status: 'ZAAKCEPTOWANO', decidedAt, amountApproved: 2 }),
    ];
    beforeEach(() => at('2026-12-15T12:00:00.000Z'));

    it('przewoznik: own carrier only (Carrier.userId)', async () => {
      const { service, groupBy } = makeService(rows);
      const out = await service.summary(CARRIER);
      expect(out.pending).toMatchObject({ count: 1, sumEur: 10 });
      expect(out.accepted).toMatchObject({ count: 1, sumEur: 1 });
      const where = (groupBy.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
      expect(where).toMatchObject({ carrierId: CARRIER_ID, deletedAt: null });
    });

    it.each(['admin', 'pracownik'] as const)('%s: every carrier', async (role) => {
      const { service, groupBy } = makeService(rows);
      const out = await service.summary(auth(role));
      expect(out.pending).toMatchObject({ count: 2, sumEur: 30 });
      expect(out.accepted).toMatchObject({ count: 2, sumEur: 3 });
      const where = (groupBy.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
      expect(where).not.toHaveProperty('carrierId');
    });

    it.each(['opiekun', 'planista', 'dyspozytor', 'eksport', 'weryfikator'] as const)(
      '%s: 403, nothing read',
      async (role) => {
        const { service, groupBy, aggregate } = makeService(rows);
        await expect(service.summary(auth(role))).rejects.toBeInstanceOf(ForbiddenException);
        expect(groupBy).not.toHaveBeenCalled();
        expect(aggregate).not.toHaveBeenCalled();
      },
    );

    it('przewoznik without a carrier profile: 403, nothing read', async () => {
      const { service, groupBy } = makeService(rows);
      await expect(service.summary(auth('przewoznik', 'u-orphan'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(groupBy).not.toHaveBeenCalled();
    });
  });
});

describe('ClaimsRepository.list — ?sort (docs/42 stage 2)', () => {
  function capture(): { repo: ClaimsRepository; findMany: jest.Mock } {
    const findMany = jest.fn(async () => []);
    const repo = new ClaimsRepository({ tx: { claim: { findMany } } } as unknown as PrismaService);
    return { repo, findMany };
  }
  const argsOf = (findMany: jest.Mock): Record<string, unknown> =>
    (findMany.mock.calls[0] as unknown as [Record<string, unknown>])[0];

  it('absent → exactly the order every list had before (createdAt desc)', async () => {
    const { repo, findMany } = capture();
    await repo.list({ limit: 50, cursor: 'claim-9' });
    expect(argsOf(findMany)).toMatchObject({
      orderBy: { createdAt: 'desc' },
      take: 51,
      skip: 1,
      cursor: { id: 'claim-9' },
    });
  });

  it('newest → createdAt desc, id desc; the cursor stays the id', async () => {
    const { repo, findMany } = capture();
    await repo.list({ limit: 20, sort: 'newest', cursor: 'claim-3' });
    expect(argsOf(findMany)).toMatchObject({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor: { id: 'claim-3' },
    });
  });

  it('oldest → createdAt asc, id asc', async () => {
    const { repo, findMany } = capture();
    await repo.list({ limit: 20, sort: 'oldest' });
    expect(argsOf(findMany).orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
  });

  it('the service passes ?sort through the list scope unchanged', async () => {
    const { repo, findMany } = capture();
    const noop = {} as unknown;
    const service = new ClaimsService(
      repo,
      { findIdByUserId: jest.fn(async () => CARRIER_ID) } as unknown as CarriersRepository,
      noop as VehiclesRepository,
      noop as DriversRepository,
      noop as TrailersRepository,
      noop as KmCalcService,
      noop as NrZglService,
      noop as PrismaService,
      noop as AuditWriter,
    );
    await service.list(CARRIER, { limit: 50, sort: 'oldest' });
    expect(argsOf(findMany)).toMatchObject({
      where: { carrierId: CARRIER_ID },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });
});
