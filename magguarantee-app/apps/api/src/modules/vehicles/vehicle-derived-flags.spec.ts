import {
  computeVehicleAssignmentFlag,
  computeVehicleDerivedFlags,
} from './vehicle-derived-flags';

const agreementScan = [
  { category: 'agreement' as const, status: 'approved' as const, expiresAt: '2027-12-31' },
];
// A live attachment that is NOT a porozumienie scan — proves the derived flags
// key off the `agreement` category specifically, not "any attachment present".
const nonAgreementScan = [
  { category: 'gps' as const, status: 'approved' as const, expiresAt: '2027-12-31' },
];

describe('computeVehicleDerivedFlags', () => {
  it('no fuel card, no agreement → both flags false', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: false,
        agreement: null,
        attachments: [],
      }),
    ).toEqual({ fuelCardBlocked: false, agreementScanMissing: false });
  });

  it('fuel card + no agreement flag → fuelCardBlocked, no agreementScanMissing', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: false,
        attachments: [],
      }),
    ).toEqual({ fuelCardBlocked: true, agreementScanMissing: false });
  });

  it('fuel card + approved scan but agreement flag off → still blocked (flag is half of «na porozumieniu»)', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: false,
        attachments: agreementScan,
      }),
    ).toEqual({ fuelCardBlocked: true, agreementScanMissing: false });
  });

  it('fuel card + agreement=true but NO scan → blocked + scan missing', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: true,
        attachments: nonAgreementScan,
      }),
    ).toEqual({ fuelCardBlocked: true, agreementScanMissing: true });
  });

  it('fuel card + agreement=true + live scan → not blocked, scan present', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: true,
        attachments: agreementScan,
      }),
    ).toEqual({ fuelCardBlocked: false, agreementScanMissing: false });
  });

  it('a pending or rejected porozumienie scan does not count (docs/30 §3 row 3)', () => {
    for (const status of ['pending', 'rejected'] as const) {
      expect(
        computeVehicleDerivedFlags({
          fuelCard: true,
          agreement: true,
          attachments: [{ category: 'agreement', status, expiresAt: '2027-12-31' }],
        }),
      ).toEqual({ fuelCardBlocked: true, agreementScanMissing: true });
    }
  });

  it('a soft-deleted approved scan does not count', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: true,
        attachments: [
          {
            category: 'agreement',
            status: 'approved',
            expiresAt: '2027-12-31',
            deletedAt: new Date('2026-11-01T10:00:00.000Z'),
          },
        ],
      }),
    ).toEqual({ fuelCardBlocked: true, agreementScanMissing: true });
  });

  it('an approved but EXPIRED scan still counts (docs/31 §3 п. 26)', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: true,
        agreement: true,
        attachments: [{ category: 'agreement', status: 'approved', expiresAt: '2020-01-31' }],
      }),
    ).toEqual({ fuelCardBlocked: false, agreementScanMissing: false });
  });

  it('agreement=true but no scan, no fuel card → only agreementScanMissing', () => {
    expect(
      computeVehicleDerivedFlags({
        fuelCard: false,
        agreement: true,
        attachments: [],
      }),
    ).toEqual({ fuelCardBlocked: false, agreementScanMissing: true });
  });
});

// Stage A (2026-11-13) — «czeka na przypisanie»: no planista OR no team.
describe('computeVehicleAssignmentFlag', () => {
  it.each([
    ['planista and team', { plannerId: 'p-1', dispatchTeamId: 't-1' }, false],
    ['no planista', { plannerId: null, dispatchTeamId: 't-1' }, true],
    ['no team', { plannerId: 'p-1', dispatchTeamId: null }, true],
    ['neither', { plannerId: null, dispatchTeamId: null }, true],
  ])('%s', (_label, row, expected) => {
    expect(computeVehicleAssignmentFlag(row)).toEqual({ awaitingAssignment: expected });
  });
});
