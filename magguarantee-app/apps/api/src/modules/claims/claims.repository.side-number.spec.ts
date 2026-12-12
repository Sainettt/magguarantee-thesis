// docs/32 (2026-11-05) — the tractor's side number on the claims read surface.
//
//  - `list({ q })` matches the vehicle's LIVE side number next to `nrZgl`, the
//    plate SNAPSHOT and the order number (there is no snapshot of the side
//    number — a claim whose vehicle is gone simply does not match on it);
//  - the include selects `vehicle.sideNumber` and `flatten()` carries it on
//    `ClaimRow.vehicle` (null when unset, `vehicle: null` when the vehicle is
//    gone) — the plate snapshot stays the legal value.

import type { PrismaService } from '../prisma/prisma.service';
import { ClaimsRepository } from './claims.repository';

/** Minimal raw row covering every column `flatten()` reads. */
function makeRawRow(vehicle: Record<string, unknown> | null): Record<string, unknown> {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    nrZgl: 'GWA/001/04/26',
    carrierId: 'c-1',
    carrier: null,
    vehicleId: vehicle ? 'v-1' : null,
    vehicle,
    vehiclePlateSnapshot: 'WX12345',
    dateStart: new Date('2026-04-01T00:00:00.000Z'),
    dateEnd: new Date('2026-04-20T00:00:00.000Z'),
    timeFrom: '08:00',
    timeTo: '18:00',
    drivenDays: 20,
    mileage: 8_000,
    kmPerDay: 400,
    kmGuaranteed: 10_800,
    kmDifference: 2_800,
    paymentEur: 1_400,
    ratePerKmEffective: 0.5,
    breakdown: null,
    status: 'NA_WERYFIKACJI',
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
    amountApproved: null,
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
    createdAt: new Date('2026-04-21T08:00:00.000Z'),
    updatedAt: new Date('2026-04-21T08:00:00.000Z'),
    deletedAt: null,
  };
}

function makeRepo(rows: Record<string, unknown>[]) {
  const findMany = jest.fn(async (_args: unknown) => rows);
  const prisma = {
    get tx() {
      return { claim: { findMany } };
    },
  } as unknown as PrismaService;
  return { repo: new ClaimsRepository(prisma), findMany };
}

type FindManyArgs = {
  where: Record<string, unknown>;
  include: { vehicle: unknown };
};

const argsOf = (findMany: jest.Mock): FindManyArgs =>
  findMany.mock.calls[0]![0] as FindManyArgs;

describe('ClaimsRepository.list — q matches the side number too (docs/32)', () => {
  it('ORs nrZgl, the plate snapshot, the live vehicle side number and the order number', async () => {
    const { repo, findMany } = makeRepo([]);

    await repo.list({ q: '117', limit: 50 });

    expect(argsOf(findMany).where).toEqual({
      OR: [
        { nrZgl: { contains: '117', mode: 'insensitive' } },
        { vehiclePlateSnapshot: { contains: '117', mode: 'insensitive' } },
        { vehicle: { sideNumber: { contains: '117', mode: 'insensitive' } } },
        { orderNumber: { contains: '117', mode: 'insensitive' } },
      ],
    });
  });

  it('without q there is no OR', async () => {
    const { repo, findMany } = makeRepo([]);
    await repo.list({ status: 'NA_WERYFIKACJI', limit: 50 });
    expect(argsOf(findMany).where).toEqual({ status: 'NA_WERYFIKACJI' });
  });
});

describe('ClaimsRepository — the vehicle mini carries the live side number', () => {
  it('selects vehicle.sideNumber in the include', async () => {
    const { repo, findMany } = makeRepo([]);
    await repo.list({ limit: 50 });
    expect(argsOf(findMany).include.vehicle).toEqual({
      select: { id: true, plateNumber: true, sideNumber: true },
    });
  });

  it('flattens it onto ClaimRow.vehicle (null when unset, vehicle null when gone)', async () => {
    const { repo } = makeRepo([
      makeRawRow({ id: 'v-1', plateNumber: 'WX12345', sideNumber: '117' }),
      makeRawRow({ id: 'v-1', plateNumber: 'WX12345', sideNumber: null }),
      makeRawRow(null),
    ]);

    const rows = await repo.list({ limit: 50 });

    expect(rows.map((r) => r.vehicle)).toEqual([
      { id: 'v-1', plateNumber: 'WX12345', sideNumber: '117' },
      { id: 'v-1', plateNumber: 'WX12345', sideNumber: null },
      null,
    ]);
    // The legal value stays the snapshot.
    expect(rows.every((r) => r.vehiclePlateSnapshot === 'WX12345')).toBe(true);
  });
});
