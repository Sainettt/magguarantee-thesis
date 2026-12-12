// Test fixture — a complete `DelegationDto` (docs/33 fields included) with
// per-test overrides. Used by the `lib/delegations/*.test.ts` suites only.

import type { DelegationDto } from '@magguarantee/shared';

const VEHICLE: NonNullable<DelegationDto['vehicle']> = {
  id: '11111111-1111-4111-8111-111111111111',
  plateNumber: 'WGM1234',
  sideNumber: '117',
  agreement: true,
  hasGpsDevice: true,
  gpsDeviceNumber: 'GPS-0042',
  rateDe: null,
  rateUe: null,
  rateExport: null,
  rateImport: null,
  ratesPlusTolls: null,
  dispatchTeam: null,
  planner: {
    id: '22222222-2222-4222-8222-222222222222',
    login: 'jnowak',
    name: 'Jan Nowak',
  },
};

export function makeDelegation(
  overrides: Partial<DelegationDto> = {},
): DelegationDto {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    vehicleId: VEHICLE.id,
    vehicle: VEHICLE,
    trailerId: '44444444-4444-4444-8444-444444444444',
    trailer: { id: '44444444-4444-4444-8444-444444444444', plateNumber: 'WGM9X' },
    driverId: '55555555-5555-4555-8555-555555555555',
    driver: {
      id: '55555555-5555-4555-8555-555555555555',
      firstName: 'Adam',
      lastName: 'Kowalski',
    },
    carrierId: '66666666-6666-4666-8666-666666666666',
    carrier: { id: '66666666-6666-4666-8666-666666666666', login: 'trans', name: 'Trans' },
    plannerId: VEHICLE.planner?.id ?? null,
    planner: VEHICLE.planner,
    driverNameSnapshot: 'Adam Kowalski',
    driverPhoneSnapshot: '+48 600 000 000',
    departureAt: '2026-11-05T07:00:00.000Z',
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: '2026-11-09',
    returnCountry: 'PL',
    returnPostalCode: '00-001',
    status: 'zgloszony',
    actualDepartureAt: null,
    actualReturnAt: null,
    reportedById: null,
    reportedBy: { id: '77777777-7777-4777-8777-777777777777', login: 'trans', name: 'Trans' },
    reportedAt: '2026-11-02T07:00:00.000Z',
    verifiedById: null,
    verifiedBy: null,
    verifiedAt: null,
    readyById: null,
    readyBy: null,
    readyAt: null,
    spedOrderNumber: null,
    notes: null,
    claimId: null,
    cancelReason: null,
    cancelledAt: null,
    cancelledBy: null,
    restoredAt: null,
    restoredBy: null,
    lateNotice: false,
    hasGpsAtDeparture: false,
    gpsDeviceNumberAtDeparture: null,
    breakAnchorAt: null,
    breakDeadlineAt: null,
    pastBreakDeadline: null,
    plannedPastBreakDeadline: null,
    createdAt: '2026-11-02T07:00:00.000Z',
    updatedAt: '2026-11-02T07:00:00.000Z',
    ...overrides,
  };
}

/** A departed (`zjechal`) wyjazd with every internal-only fact set — the
 *  shape an internal role receives. */
export function makeDepartedInternal(
  overrides: Partial<DelegationDto> = {},
): DelegationDto {
  return makeDelegation({
    status: 'zjechal',
    actualDepartureAt: '2026-11-06T08:00:00.000Z',
    actualReturnAt: '2026-11-09T18:00:00.000Z',
    hasGpsAtDeparture: true,
    gpsDeviceNumberAtDeparture: 'GPS-0042',
    breakAnchorAt: '2026-10-20',
    breakDeadlineAt: '2026-11-03',
    pastBreakDeadline: true,
    plannedPastBreakDeadline: true,
    ...overrides,
  });
}

/** What the CARRIER receives for the same wyjazd — the api scrubs the
 *  internal-only fields (decision 17: wire = visibility). */
export function scrubForCarrier(d: DelegationDto): DelegationDto {
  return {
    ...d,
    gpsDeviceNumberAtDeparture: null,
    breakAnchorAt: null,
    breakDeadlineAt: null,
    pastBreakDeadline: null,
    plannedPastBreakDeadline: null,
    vehicle: d.vehicle ? { ...d.vehicle, gpsDeviceNumber: null } : null,
  };
}
