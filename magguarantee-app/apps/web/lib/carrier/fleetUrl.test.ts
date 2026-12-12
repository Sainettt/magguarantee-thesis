import { describe, expect, it } from 'vitest';

import {
  filterFleetVehicles,
  fleetTabParam,
  fleetVehicleMatches,
  parseFleetTab,
  parseVehicleParam,
  resolveVehicleParam,
} from './fleetUrl';

const A = { id: '11111111-1111-4111-8111-111111111111', plateNumber: 'WGM 1234', sideNumber: '117' };
const B = { id: '22222222-2222-4222-8222-222222222222', plateNumber: 'GDA5678', sideNumber: null };
const C = { id: '33333333-3333-4333-8333-333333333333', plateNumber: 'WX 9012', sideNumber: 'B-204' };

describe('`?tab=` of «Flota»', () => {
  it('reads the three tabs, anything else is «Ciągniki»', () => {
    expect(parseFleetTab('drivers')).toBe('drivers');
    expect(parseFleetTab('trailers')).toBe('trailers');
    expect(parseFleetTab('vehicles')).toBe('vehicles');
    expect(parseFleetTab('naczepy')).toBe('vehicles');
    expect(parseFleetTab(null)).toBe('vehicles');
  });

  it('the default tab leaves the address', () => {
    expect(fleetTabParam('vehicles')).toBeNull();
    expect(fleetTabParam('drivers')).toBe('drivers');
  });
});

describe('«Ciągniki» search — §25.3 over the plate and the side number', () => {
  it('a blank query keeps every tractor (the same list back)', () => {
    const list = [A, B, C];
    expect(filterFleetVehicles(list, '')).toBe(list);
    expect(filterFleetVehicles(list, '   ')).toBe(list);
  });

  it('by the plate — with or without its space, any case', () => {
    expect(filterFleetVehicles([A, B, C], 'wgm')).toEqual([A]);
    expect(filterFleetVehicles([A, B, C], 'WGM1234')).toEqual([A]);
    expect(filterFleetVehicles([A, B, C], 'gda 5678')).toEqual([B]);
    expect(filterFleetVehicles([A, B, C], '5678')).toEqual([B]);
    expect(filterFleetVehicles([A, B, C], 'xyz')).toEqual([]);
  });

  it('by the side number, also run together', () => {
    expect(filterFleetVehicles([A, B, C], '117')).toEqual([A]);
    expect(filterFleetVehicles([A, B, C], 'b204')).toEqual([C]);
  });

  it('every word must be found, in any order and in different fields', () => {
    expect(fleetVehicleMatches(A, '117 wgm')).toBe(true);
    expect(fleetVehicleMatches(A, '117 gda')).toBe(false);
  });

  it('the carrier name is not searched (there is none in the haystack)', () => {
    expect(fleetVehicleMatches(B, 'trans')).toBe(false);
  });
});

describe('`?vehicle={id}` — the tractor card', () => {
  it('parses a UUID only', () => {
    expect(parseVehicleParam(A.id)).toBe(A.id);
    expect(parseVehicleParam(` ${A.id} `)).toBe(A.id);
    expect(parseVehicleParam('WGM1234')).toBeNull();
    expect(parseVehicleParam('')).toBeNull();
    expect(parseVehicleParam(null)).toBeNull();
  });

  it('no parameter → nothing to do', () => {
    expect(resolveVehicleParam({ raw: null, items: [A] })).toEqual({ kind: 'none' });
  });

  it('a malformed id is dropped at once, even before the fleet loads', () => {
    expect(resolveVehicleParam({ raw: 'abc', items: undefined })).toEqual({ kind: 'drop' });
  });

  it('waits for the fleet, then opens the current row', () => {
    expect(resolveVehicleParam({ raw: A.id, items: undefined })).toEqual({ kind: 'wait' });
    expect(resolveVehicleParam({ raw: A.id, items: [B, A] })).toEqual({ kind: 'open', target: A });
  });

  it('an id the fleet does not hold (someone else’s, deleted) is dropped silently', () => {
    expect(
      resolveVehicleParam({ raw: '99999999-9999-4999-8999-999999999999', items: [A, B] }),
    ).toEqual({ kind: 'drop' });
    expect(resolveVehicleParam({ raw: A.id, items: [] })).toEqual({ kind: 'drop' });
  });
});
