// docs/39 §4.10 (stage 1, 2026-11-24) — `carrierArchived` on the wniosek DTOs.
//
// Wnioski of an archived carrier stay in every list (decision 7) with the
// «Archiwum» badge. The repository reads `carrier.deletedAt` through the
// nested `carrier` relation (not filtered by the soft-delete extension) and
// maps it to `ClaimRow.carrierArchived`; the service puts it on both the list
// item (`GET /claims`) and the full DTO (`GET /claims/:nrZgl`, …). The list
// itself does NOT filter the archived carrier out.

import type { AuditWriter } from '../audit/audit.service';
import type { CarriersRepository } from '../carriers/carriers.repository';
import type { DriversRepository } from '../drivers/drivers.repository';
import type { KmCalcService } from '../km-calc/km-calc.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TrailersRepository } from '../trailers/trailers.repository';
import type { VehiclesRepository } from '../vehicles/vehicles.repository';
import { ClaimsRepository, type ClaimRow } from './claims.repository';
import { ClaimsService } from './claims.service';
import type { NrZglService } from './nr-zgl.service';

const ARCHIVED_AT = new Date('2026-11-20T08:00:00.000Z');

/** Minimal raw row covering every column `flatten()` reads. */
function rawRow(carrier: Record<string, unknown> | null): Record<string, unknown> {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    nrZgl: 'GWA/001/11/26',
    carrierId: 'c-1',
    carrier,
    vehicleId: null,
    vehicle: null,
    vehiclePlateSnapshot: 'WX12345',
    dateStart: new Date('2026-11-01T00:00:00.000Z'),
    dateEnd: new Date('2026-11-10T00:00:00.000Z'),
    timeFrom: '08:00',
    timeTo: '18:00',
    drivenDays: 10,
    mileage: 4_000,
    kmPerDay: 400,
    kmGuaranteed: 5_000,
    kmDifference: 1_000,
    paymentEur: 500,
    ratePerKmEffective: 0.5,
    breakdown: null,
    status: 'ZAAKCEPTOWANO',
    statusChangedAt: null,
    decidedById: null,
    decidedBy: null,
    // docs/42 stage 2 — the first decision stamp (null until decided).
    decidedAt: null,
    decidedFromAuthorization: false,
    verifiedAt: null,
    verifiedById: null,
    verifiedBy: null,
    comment: null,
    decisionComment: null,
    orderNumber: null,
    orderDate: null,
    amountApproved: 500,
    reklamacjaSubmitted: false,
    reklamacjaText: null,
    reklamacjaResponse: null,
    reklamacjaAmount: null,
    statusBeforeReklamacja: null,
    origDateStart: null,
    origDateEnd: null,
    origMileage: null,
    origPaymentEur: null,
    origTimeFrom: null,
    origTimeTo: null,
    origHoursAdjusted: null,
    hoursAdjustedValue: null,
    approverGateRequired: false,
    approverGateNotifiedAt: null,
    approverGateNotifiedAmount: null,
    approverGateClearedAt: null,
    approverGateClearedById: null,
    attachments: [],
    delegationId: null,
    delegation: null,
    periodAdjustedByVerifier: false,
    autoRecalcState: 'none',
    createdAt: new Date('2026-11-11T08:00:00.000Z'),
    updatedAt: new Date('2026-11-11T08:00:00.000Z'),
    deletedAt: null,
  };
}

const carrierOf = (deletedAt: Date | null) => ({
  id: 'c-1',
  deletedAt,
  user: { login: 'pwz1', name: 'Pwz' },
});

function makeRepo(rows: Record<string, unknown>[]) {
  const findMany = jest.fn(async (_args: unknown) => rows);
  const prisma = {
    get tx() {
      return { claim: { findMany } };
    },
  } as unknown as PrismaService;
  return { repo: new ClaimsRepository(prisma), findMany };
}

function makeService(): ClaimsService {
  const noop = {} as unknown;
  return new ClaimsService(
    noop as ClaimsRepository,
    noop as CarriersRepository,
    noop as VehiclesRepository,
    noop as DriversRepository,
    noop as TrailersRepository,
    noop as KmCalcService,
    noop as NrZglService,
    noop as PrismaService,
    noop as AuditWriter,
  );
}

describe('ClaimsRepository — carrierArchived (docs/39 §4.10)', () => {
  it('selects `carrier.deletedAt` in the include and does NOT filter the archived carrier out', async () => {
    const { repo, findMany } = makeRepo([]);

    await repo.list({ carrierId: 'c-1', limit: 50 });

    const args = findMany.mock.calls[0]![0] as {
      where: Record<string, unknown>;
      include: { carrier: { select: Record<string, unknown> } };
    };
    expect(args.include.carrier.select).toMatchObject({ id: true, deletedAt: true });
    expect(args.where).toEqual({ carrierId: 'c-1' });
  });

  it('maps an archived carrier to `carrierArchived: true`, a live one to `false`', async () => {
    const { repo } = makeRepo([rawRow(carrierOf(ARCHIVED_AT)), rawRow(carrierOf(null)), rawRow(null)]);

    const rows = await repo.list({ limit: 50 });

    expect(rows.map((r) => r.carrierArchived)).toEqual([true, false, false]);
    expect(rows[0]!.carrier).toEqual({ id: 'c-1', login: 'pwz1', name: 'Pwz' });
  });
});

describe('ClaimsService — carrierArchived on the list item and the full DTO', () => {
  async function row(deletedAt: Date | null): Promise<ClaimRow> {
    const { repo } = makeRepo([rawRow(carrierOf(deletedAt))]);
    return (await repo.list({ limit: 50 }))[0]!;
  }

  it('an archived carrier → `true` on both', async () => {
    const svc = makeService();
    const r = await row(ARCHIVED_AT);

    expect(svc.toListItem(r).carrierArchived).toBe(true);
    expect(svc.toDto(r).carrierArchived).toBe(true);
  });

  it('a live carrier (or a hand-built row without the flag) → `false`', async () => {
    const svc = makeService();
    const r = await row(null);
    const { carrierArchived: _dropped, ...withoutFlag } = r;

    expect(svc.toListItem(r).carrierArchived).toBe(false);
    expect(svc.toDto(r).carrierArchived).toBe(false);
    expect(svc.toListItem(withoutFlag as ClaimRow).carrierArchived).toBe(false);
  });
});
