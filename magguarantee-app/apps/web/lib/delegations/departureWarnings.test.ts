// docs/14 §22.4 (docs/33 §4.5 / §4.6) — the non-blocking trip-form warnings:
// the 48 h boundary of the carrier's new-wyjazd form (exactly the threshold
// is NOT late — the same shared rule the api snapshots) and the two GPS
// warnings (carrier form, weryfikator «W trasie» dialog).

import { describe, expect, it } from 'vitest';

import {
  fleetVehicleLacksGps,
  inTransitGpsState,
  isDepartureLateNotice,
} from './departureWarnings';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-11-09T10:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();

describe('isDepartureLateNotice — the 48 h warning', () => {
  it('exactly the threshold → no warning', () => {
    expect(isDepartureLateNotice(at(NOW + 48 * HOUR), NOW, 48)).toBe(false);
  });

  it('one minute short of the threshold → warning', () => {
    expect(isDepartureLateNotice(at(NOW + 48 * HOUR - 60_000), NOW, 48)).toBe(true);
  });

  it('later than the threshold → no warning', () => {
    expect(isDepartureLateNotice(at(NOW + 72 * HOUR), NOW, 48)).toBe(false);
  });

  it('follows the configured threshold (eligibility minNoticeHours)', () => {
    expect(isDepartureLateNotice(at(NOW + 30 * HOUR), NOW, 24)).toBe(false);
    expect(isDepartureLateNotice(at(NOW + 30 * HOUR), NOW, 36)).toBe(true);
    expect(isDepartureLateNotice(at(NOW + 1), NOW, 0)).toBe(false);
  });

  it('re-evaluates as time passes (same date, later now)', () => {
    const departure = at(NOW + 49 * HOUR);
    expect(isDepartureLateNotice(departure, NOW, 48)).toBe(false);
    expect(isDepartureLateNotice(departure, NOW + 2 * HOUR, 48)).toBe(true);
  });

  it('empty or unparsable value → no warning', () => {
    expect(isDepartureLateNotice('', NOW, 48)).toBe(false);
    expect(isDepartureLateNotice(undefined, NOW, 48)).toBe(false);
    expect(isDepartureLateNotice('not a date', NOW, 48)).toBe(false);
  });
});

describe('fleetVehicleLacksGps — carrier new-wyjazd form', () => {
  const vehicles = [
    { id: 'with', gpsDevice: { id: 'd1', number: 'GPS-1' } },
    { id: 'without', gpsDevice: null },
  ];

  it('warns only for a chosen tractor without a registry device', () => {
    expect(fleetVehicleLacksGps(vehicles, 'without')).toBe(true);
    expect(fleetVehicleLacksGps(vehicles, 'with')).toBe(false);
  });

  it('nothing chosen / unknown id → no warning', () => {
    expect(fleetVehicleLacksGps(vehicles, '')).toBe(false);
    expect(fleetVehicleLacksGps(vehicles, undefined)).toBe(false);
    expect(fleetVehicleLacksGps(vehicles, 'other')).toBe(false);
    expect(fleetVehicleLacksGps([], 'without')).toBe(false);
  });
});

describe('inTransitGpsState — weryfikator «W trasie» dialog', () => {
  it('no device → the warning box', () => {
    expect(inTransitGpsState({ hasGpsDevice: false, gpsDeviceNumber: null })).toEqual({
      kind: 'missing',
    });
  });

  it('a device → its number', () => {
    expect(
      inTransitGpsState({ hasGpsDevice: true, gpsDeviceNumber: ' GPS-0042 ' }),
    ).toEqual({ kind: 'device', number: 'GPS-0042' });
  });

  it('no vehicle, or a device without a number in the payload → say nothing', () => {
    expect(inTransitGpsState(null)).toEqual({ kind: 'unknown' });
    expect(inTransitGpsState({ hasGpsDevice: true, gpsDeviceNumber: null })).toEqual({
      kind: 'unknown',
    });
  });
});
