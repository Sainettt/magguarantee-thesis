// docs/31 §3 п. 18; §6.2 (stage 10) — «Auto z GPS» on the device registry: a
// mounted (`uzywany`) device; since 2026-11-20 (docs/37 decision 8) with or
// without an approved umowa GPS. `hasApprovedGpsContract` stays the registry
// hint (approved live umowa, expired still counts). `hasGpsDeviceNumber` stays the number rule of the
// stage-9 backfill and of `GpsDeviceNumberSchema`.

import { describe, expect, it } from 'vitest';

import type { AgreementScanLike } from '../src/domain/agreement-effective';
import {
  GPS_DEVICE_PLACEHOLDER,
  GPS_SCAN_CATEGORY,
  hasApprovedGpsContract,
  hasGpsDeviceNumber,
  isGpsEffective,
  type GpsDeviceLike,
} from '../src/domain/gps-effective';
import * as barrel from '../src';

function gpsScan(overrides: Partial<AgreementScanLike> = {}): AgreementScanLike {
  return {
    category: 'gps',
    status: 'approved',
    expiresAt: '2027-12-31',
    deletedAt: null,
    ...overrides,
  };
}

const MOUNTED: GpsDeviceLike = { status: 'uzywany' };

describe('hasGpsDeviceNumber', () => {
  it.each([
    ['+48600100200', true],
    ['  123 ', true],
    ['4412 553 101', true],
    ['unknown', true],
    ['', false],
    ['   ', false],
    [null, false],
    [undefined, false],
    [GPS_DEVICE_PLACEHOLDER, false],
    [` ${GPS_DEVICE_PLACEHOLDER} `, false],
  ])('%j → %s', (value, expected) => {
    expect(hasGpsDeviceNumber(value)).toBe(expected);
  });
});

describe('hasApprovedGpsContract', () => {
  it('an approved live umowa GPS — also an expired one — counts', () => {
    expect(hasApprovedGpsContract([gpsScan()])).toBe(true);
    expect(hasApprovedGpsContract([gpsScan({ expiresAt: '2020-01-01' })])).toBe(true);
  });

  it('pending / rejected / deleted / porozumienie scans do not', () => {
    expect(hasApprovedGpsContract([gpsScan({ status: 'pending' })])).toBe(false);
    expect(hasApprovedGpsContract([gpsScan({ status: 'rejected' })])).toBe(false);
    expect(hasApprovedGpsContract([gpsScan({ deletedAt: new Date('2026-10-01T00:00:00Z') })])).toBe(false);
    expect(hasApprovedGpsContract([gpsScan({ category: 'agreement' })])).toBe(false);
    expect(hasApprovedGpsContract([])).toBe(false);
  });

  it('one counting scan among others is enough', () => {
    expect(
      hasApprovedGpsContract([gpsScan({ status: 'rejected' }), gpsScan({ category: 'agreement' }), gpsScan()]),
    ).toBe(true);
  });
});

describe('isGpsEffective', () => {
  // docs/37 §5.2 decision 8 (2026-11-20): a mounted device is «z GPS» with or
  // without an approved umowa GPS — the missing umowa is only the mark
  // `gpsAgreementScan`.
  it('mounted device → z GPS', () => {
    expect(isGpsEffective({ gpsDevice: MOUNTED })).toBe(true);
  });

  it('a mounted device WITHOUT any umowa GPS still counts (decision 8)', () => {
    const vehicle: { gpsDevice: GpsDeviceLike; attachments: AgreementScanLike[] } = {
      gpsDevice: MOUNTED,
      attachments: [],
    };
    expect(isGpsEffective(vehicle)).toBe(true);
  });

  it.each(['pending', 'rejected'] as const)(
    'a mounted device with only a %s umowa still counts — the file is not read',
    (status) => {
      const vehicle = { gpsDevice: MOUNTED, attachments: [gpsScan({ status })] };
      expect(isGpsEffective(vehicle)).toBe(true);
    },
  );

  it('no device → not z GPS even with an approved umowa', () => {
    const vehicle = { gpsDevice: null, attachments: [gpsScan()] };
    expect(isGpsEffective(vehicle)).toBe(false);
  });

  it.each(['wolny', 'serwis'] as const)('a %s device (not mounted) does not count', (status) => {
    expect(isGpsEffective({ gpsDevice: { status } })).toBe(false);
  });

  it('is exported from the package barrel', () => {
    expect(barrel.isGpsEffective).toBe(isGpsEffective);
    expect(barrel.hasApprovedGpsContract).toBe(hasApprovedGpsContract);
    expect(barrel.GPS_SCAN_CATEGORY).toBe(GPS_SCAN_CATEGORY);
  });
});
