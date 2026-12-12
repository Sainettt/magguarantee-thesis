// docs/14 §27.10 (docs/42 stage 6, P7) — the carrier's four «Flota» tiles:
// «Długo stojące» = `nieaktywna ∪ do_usuniecia`, `wylaczona` out of the total,
// `bez_wyjazdu` in the total without a tile of its own; the merged yellow list.

import { VehicleLifecycleStatusSchema, type VehicleLifecycleStatus } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  CARRIER_FLEET_BUCKET_STATUSES,
  carrierFleetBucketOf,
  carrierFleetCounts,
  carrierLongIdleList,
  filterCarrierFleetByBucket,
  type CarrierFleetVehicle,
} from './fleetBuckets';

function v(
  plateNumber: string,
  lifecycleStatus: VehicleLifecycleStatus,
  daysSinceReturn: number | null = null,
): CarrierFleetVehicle {
  return { plateNumber, sideNumber: null, lifecycleStatus, daysSinceReturn };
}

const FLEET = [
  v('A1', 'aktywna'),
  v('A2', 'aktywna'),
  v('B1', 'bez_wyjazdu'),
  v('S1', 'stojaca', 3),
  v('N1', 'nieaktywna', 17),
  v('D1', 'do_usuniecia', 40),
  v('N2', 'nieaktywna', 28),
  v('D2', 'do_usuniecia', 29),
  v('W1', 'wylaczona'),
];

describe('carrierFleetBucketOf — every status has exactly one place', () => {
  it('maps the six statuses (no «Do usunięcia» tile)', () => {
    expect(
      Object.fromEntries(VehicleLifecycleStatusSchema.options.map((s) => [s, carrierFleetBucketOf(s)])),
    ).toEqual({
      aktywna: 'aktywna',
      bez_wyjazdu: null,
      stojaca: 'stojaca',
      nieaktywna: 'longIdle',
      do_usuniecia: 'longIdle',
      wylaczona: null,
    });
  });

  it('«Długo stojące» is nieaktywna ∪ do_usuniecia (P7)', () => {
    expect(CARRIER_FLEET_BUCKET_STATUSES.longIdle).toEqual(['nieaktywna', 'do_usuniecia']);
  });
});

describe('carrierFleetCounts — the four tiles', () => {
  it('counts 29+ inside «Długo stojące»; wylaczona out of the total; bez_wyjazdu in it', () => {
    expect(carrierFleetCounts(FLEET)).toEqual({ total: 8, aktywna: 2, stojaca: 1, longIdle: 4 });
  });

  it('the total is the tiles plus bez_wyjazdu', () => {
    const c = carrierFleetCounts(FLEET);
    const bezWyjazdu = FLEET.filter((x) => x.lifecycleStatus === 'bez_wyjazdu').length;
    expect(c.total).toBe(c.aktywna + c.stojaca + c.longIdle + bezWyjazdu);
  });

  it('an empty fleet is all zeros', () => {
    expect(carrierFleetCounts([])).toEqual({ total: 0, aktywna: 0, stojaca: 0, longIdle: 0 });
  });

  it('only disabled tractors → total 0', () => {
    expect(carrierFleetCounts([v('W1', 'wylaczona'), v('W2', 'wylaczona')]).total).toBe(0);
  });
});

describe('filterCarrierFleetByBucket — the pressed tile', () => {
  it('no tile → the same list back', () => {
    expect(filterCarrierFleetByBucket(FLEET, null)).toBe(FLEET);
  });

  it('«Długo stojące» shows 15–28 and 29+ together, in the list order', () => {
    expect(filterCarrierFleetByBucket(FLEET, 'longIdle').map((x) => x.plateNumber)).toEqual([
      'N1',
      'D1',
      'N2',
      'D2',
    ]);
  });

  it('the shown rows equal the tile figure for every bucket', () => {
    const c = carrierFleetCounts(FLEET);
    expect(filterCarrierFleetByBucket(FLEET, 'aktywna')).toHaveLength(c.aktywna);
    expect(filterCarrierFleetByBucket(FLEET, 'stojaca')).toHaveLength(c.stojaca);
    expect(filterCarrierFleetByBucket(FLEET, 'longIdle')).toHaveLength(c.longIdle);
  });

  it('bez_wyjazdu and wylaczona are in no tile', () => {
    for (const bucket of ['aktywna', 'stojaca', 'longIdle'] as const) {
      const plates = filterCarrierFleetByBucket(FLEET, bucket).map((x) => x.plateNumber);
      expect(plates).not.toContain('B1');
      expect(plates).not.toContain('W1');
    }
  });
});

describe('carrierLongIdleList — the merged yellow list', () => {
  it('15+ days, longest first, 29+ flagged', () => {
    expect(carrierLongIdleList(FLEET)).toEqual([
      { plateNumber: 'D1', sideNumber: null, days: 40, idle29: true },
      { plateNumber: 'D2', sideNumber: null, days: 29, idle29: true },
      { plateNumber: 'N2', sideNumber: null, days: 28, idle29: false },
      { plateNumber: 'N1', sideNumber: null, days: 17, idle29: false },
    ]);
  });

  it('a missing day count reads 0 (never NaN)', () => {
    expect(carrierLongIdleList([v('N9', 'nieaktywna', null)])[0]?.days).toBe(0);
  });

  it('nothing long idle → empty (the banner is not drawn)', () => {
    expect(carrierLongIdleList([v('A1', 'aktywna'), v('S1', 'stojaca', 2)])).toEqual([]);
  });
});
