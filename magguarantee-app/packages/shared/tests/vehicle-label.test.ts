// The vehicle identity label (2026-11-19): plate first, side number second; the
// plate alone when there is no side number.

import { describe, expect, it } from 'vitest';

import {
  formatVehicleLabel,
  normalizeSideNumber,
  vehicleLabelParts,
  vehicleMatchesQuery,
} from '../src/domain/vehicle-label';
import * as barrel from '../src';

describe('normalizeSideNumber', () => {
  it('keeps a real side number, trimmed', () => {
    expect(normalizeSideNumber(' 117 ')).toBe('117');
  });

  it.each([null, undefined, '', '   '])('treats %j as no side number', (value) => {
    expect(normalizeSideNumber(value)).toBeNull();
  });
});

describe('vehicleLabelParts', () => {
  it('puts the plate first and the side number second', () => {
    expect(vehicleLabelParts({ plateNumber: 'WGM1234', sideNumber: '117' })).toEqual({
      primary: 'WGM1234',
      secondary: '117',
    });
  });

  it('is the plate alone without a side number', () => {
    expect(vehicleLabelParts({ plateNumber: 'WGM1234', sideNumber: null })).toEqual({
      primary: 'WGM1234',
      secondary: null,
    });
    expect(vehicleLabelParts({ plateNumber: 'WGM1234' })).toEqual({
      primary: 'WGM1234',
      secondary: null,
    });
  });

  it('treats a blank side number as missing (no «—» placeholder)', () => {
    expect(vehicleLabelParts({ plateNumber: 'WGM1234', sideNumber: '  ' })).toEqual({
      primary: 'WGM1234',
      secondary: null,
    });
  });

  it('trims both numbers', () => {
    expect(vehicleLabelParts({ plateNumber: ' WGM1234 ', sideNumber: ' 117 ' })).toEqual({
      primary: 'WGM1234',
      secondary: '117',
    });
  });
});

describe('formatVehicleLabel', () => {
  it('joins plate and side number with « · »', () => {
    expect(formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: '117' })).toBe(
      'WGM1234 · 117',
    );
  });

  it('is the plate alone without a side number', () => {
    expect(formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: null })).toBe('WGM1234');
    expect(formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: '' })).toBe('WGM1234');
  });

  it('never prints a «bok» prefix', () => {
    expect(formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: '117' })).not.toMatch(
      /bok/i,
    );
  });
});

describe('vehicleMatchesQuery', () => {
  const vehicle = { plateNumber: 'WGM1234', sideNumber: 'M-117' };

  it('matches by plate, case-insensitively', () => {
    expect(vehicleMatchesQuery(vehicle, 'wgm12')).toBe(true);
  });

  it('matches by side number, case-insensitively', () => {
    expect(vehicleMatchesQuery(vehicle, 'm-11')).toBe(true);
  });

  it('does not match an unrelated query', () => {
    expect(vehicleMatchesQuery(vehicle, 'XYZ')).toBe(false);
  });

  it('matches everything on an empty query', () => {
    expect(vehicleMatchesQuery(vehicle, '  ')).toBe(true);
  });

  it('copes with a missing side number', () => {
    expect(vehicleMatchesQuery({ plateNumber: 'WGM1234', sideNumber: null }, '117')).toBe(false);
  });
});

describe('barrel export', () => {
  it('exposes the helpers from the package root', () => {
    expect(barrel.formatVehicleLabel).toBe(formatVehicleLabel);
    expect(barrel.vehicleLabelParts).toBe(vehicleLabelParts);
    expect(barrel.vehicleMatchesQuery).toBe(vehicleMatchesQuery);
  });
});
