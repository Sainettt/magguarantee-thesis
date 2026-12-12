import { describe, expect, it } from 'vitest';

import {
  assessGpsInput,
  buildGpsSuggestions,
  exactGpsIdMatch,
  gpsDeviceNumberPatch,
  type GpsLookup,
  type GpsLookupDevice,
} from './deviceInput';

const VEHICLE = 'veh-self';

const dev = (
  id: string,
  number: string,
  status: GpsLookupDevice['status'],
  vehicle: GpsLookupDevice['vehicle'] = null,
  notes: string | null = null,
  gpsId: string | null = null,
): GpsLookupDevice => ({ id, number, gpsId, status, vehicle, notes });

const FREE_117 = dev('d-117', '4412 553 117', 'wolny', null, 'sprawny, po teście');
const FREE_118 = dev('d-118', '4412 553 118', 'wolny');
const USED_101 = dev('d-101', '4412 553 101', 'uzywany', {
  id: 'veh-other',
  plateNumber: 'WX 11113',
  sideNumber: '117',
});
const SERVICE_130 = dev('d-130', '4412 553 130', 'serwis');
const OWN_140 = dev('d-140', '4412 553 140', 'uzywany', { id: VEHICLE, plateNumber: 'WGM1234' });

const settled = (...devices: GpsLookupDevice[]): GpsLookup => ({ settled: true, devices });
const pending: GpsLookup = { settled: false, devices: [] };

describe('assessGpsInput — the status line and the conflict (§20.9.3)', () => {
  it('create, empty field → nothing', () => {
    expect(assessGpsInput({ input: '  ', current: null, vehicleId: null, lookup: pending })).toEqual({
      line: 'none',
      previous: null,
      conflict: null,
    });
  });

  it('a free device from the registry', () => {
    expect(
      assessGpsInput({ input: '4412 553 117 ', current: null, vehicleId: null, lookup: settled(FREE_117) }),
    ).toEqual({ line: 'free', previous: null, conflict: null });
  });

  it('an unknown number → a new device', () => {
    expect(
      assessGpsInput({ input: '4412 553 120', current: null, vehicleId: null, lookup: settled(FREE_117) }),
    ).toEqual({ line: 'new', previous: null, conflict: null });
  });

  it('a substring match is not a match — the api links exact numbers only', () => {
    expect(
      assessGpsInput({ input: '4412 553 1', current: null, vehicleId: null, lookup: settled(FREE_117) })
        .line,
    ).toBe('new');
  });

  it('nothing while the lookup is behind the text', () => {
    expect(
      assessGpsInput({ input: '4412 553 101', current: null, vehicleId: null, lookup: pending }),
    ).toEqual({ line: 'none', previous: null, conflict: null });
  });

  it('mounted in another vehicle → a blocking conflict naming the vehicle (plate first)', () => {
    expect(
      assessGpsInput({ input: '4412 553 101', current: null, vehicleId: VEHICLE, lookup: settled(USED_101) }),
    ).toEqual({
      line: 'none',
      previous: null,
      conflict: { kind: 'mounted', vehicle: 'WX 11113 · 117' },
    });
  });

  it('docs/32 — a holder without a side number is named by its plate alone', () => {
    const usedNoSide = dev('d-102', '4412 553 102', 'uzywany', {
      id: 'veh-x',
      plateNumber: 'PO 777',
      sideNumber: null,
    });
    expect(
      assessGpsInput({ input: '4412 553 102', current: null, vehicleId: VEHICLE, lookup: settled(usedNoSide) })
        .conflict,
    ).toEqual({ kind: 'mounted', vehicle: 'PO 777' });
  });

  it('in service → a blocking conflict', () => {
    expect(
      assessGpsInput({ input: '4412 553 130', current: null, vehicleId: null, lookup: settled(SERVICE_130) })
        .conflict,
    ).toEqual({ kind: 'service' });
  });

  it('edit, number unchanged → nothing (no lookup needed)', () => {
    expect(
      assessGpsInput({
        input: '4412 553 140',
        current: { id: 'd-140', number: '4412 553 140' },
        vehicleId: VEHICLE,
        lookup: pending,
      }),
    ).toEqual({ line: 'none', previous: null, conflict: null });
  });

  it('edit, field cleared → the device returns as free', () => {
    expect(
      assessGpsInput({
        input: '',
        current: { id: 'd-140', number: '4412 553 140' },
        vehicleId: VEHICLE,
        lookup: pending,
      }),
    ).toEqual({ line: 'removed', previous: '4412 553 140', conflict: null });
  });

  it('edit, replaced by a free / a new device → the previous one returns as free', () => {
    const current = { id: 'd-140', number: '4412 553 140' };
    expect(
      assessGpsInput({ input: '4412 553 117', current, vehicleId: VEHICLE, lookup: settled(FREE_117) }),
    ).toEqual({ line: 'free', previous: '4412 553 140', conflict: null });
    expect(
      assessGpsInput({ input: '9999', current, vehicleId: VEHICLE, lookup: settled() }),
    ).toEqual({ line: 'new', previous: '4412 553 140', conflict: null });
  });

  it('a `uzywany` device on this very vehicle is not a conflict', () => {
    expect(
      assessGpsInput({ input: '4412 553 140', current: null, vehicleId: VEHICLE, lookup: settled(OWN_140) })
        .conflict,
    ).toBeNull();
  });

  it('a 409 sticks to the number it was about, and only to it', () => {
    const serverConflict = { kind: 'mounted' as const, number: '4412 553 120', vehicle: '12 · PO 777' };
    expect(
      assessGpsInput({
        input: '4412 553 120',
        current: null,
        vehicleId: null,
        lookup: settled(),
        serverConflict,
      }).conflict,
    ).toEqual({ kind: 'mounted', vehicle: '12 · PO 777' });
    expect(
      assessGpsInput({
        input: '4412 553 121',
        current: null,
        vehicleId: null,
        lookup: settled(),
        serverConflict,
      }),
    ).toEqual({ line: 'new', previous: null, conflict: null });
    expect(
      assessGpsInput({
        input: '4412 553 130',
        current: null,
        vehicleId: null,
        lookup: pending,
        serverConflict: { kind: 'service', number: '4412 553 130' },
      }).conflict,
    ).toEqual({ kind: 'service' });
  });
});

describe('buildGpsSuggestions — the combobox list', () => {
  it('empty text: the free devices (and the current one, ✓)', () => {
    const s = buildGpsSuggestions({
      input: '',
      current: { id: 'd-140', number: '4412 553 140' },
      vehicleId: VEHICLE,
      lookup: settled(FREE_117, FREE_118),
    });
    expect(s.current?.number).toBe('4412 553 140');
    expect(s.free.map((d) => d.id)).toEqual(['d-117', 'd-118']);
    expect(s.blocked).toBeNull();
    expect(s.addNew).toBeNull();
  });

  it('the exact free match comes first', () => {
    const s = buildGpsSuggestions({
      input: '4412 553 118',
      current: null,
      vehicleId: null,
      lookup: settled(FREE_117, FREE_118),
    });
    expect(s.free.map((d) => d.id)).toEqual(['d-118', 'd-117']);
    expect(s.addNew).toBeNull();
  });

  it('an exact used / service match is a disabled item, never «Dodaj nowe»', () => {
    const used = buildGpsSuggestions({
      input: '4412 553 101',
      current: null,
      vehicleId: VEHICLE,
      lookup: settled(USED_101),
    });
    expect(used.blocked?.id).toBe('d-101');
    expect(used.addNew).toBeNull();
    const service = buildGpsSuggestions({
      input: '4412 553 130',
      current: null,
      vehicleId: null,
      lookup: settled(SERVICE_130),
    });
    expect(service.blocked?.id).toBe('d-130');
  });

  it('«Dodaj nowe» when no device has exactly this number (only once settled)', () => {
    expect(
      buildGpsSuggestions({ input: ' 4412 553 120 ', current: null, vehicleId: null, lookup: settled(FREE_117) })
        .addNew,
    ).toBe('4412 553 120');
    expect(
      buildGpsSuggestions({ input: '4412 553 120', current: null, vehicleId: null, lookup: pending }).addNew,
    ).toBeNull();
  });

  it('the current device is not offered as «new» and is hidden when the text does not match it', () => {
    const current = { id: 'd-140', number: '4412 553 140' };
    const same = buildGpsSuggestions({ input: '4412 553 140', current, vehicleId: VEHICLE, lookup: settled(OWN_140) });
    expect(same.addNew).toBeNull();
    expect(same.blocked).toBeNull();
    expect(same.current).toEqual(current);
    const other = buildGpsSuggestions({ input: '999', current, vehicleId: VEHICLE, lookup: settled() });
    expect(other.current).toBeNull();
  });

  it('caps the free group', () => {
    const many = Array.from({ length: 80 }, (_, i) => dev(`d-${i}`, `N-${i}`, 'wolny'));
    expect(
      buildGpsSuggestions({ input: '', current: null, vehicleId: null, lookup: settled(...many), limit: 20 })
        .free,
    ).toHaveLength(20);
  });
});

describe('gpsDeviceNumberPatch — the PATCH part', () => {
  it('unchanged → not sent', () => {
    expect(gpsDeviceNumberPatch('4412 553 140', '4412 553 140')).toBeUndefined();
    expect(gpsDeviceNumberPatch('4412 553 140', ' 4412 553 140 ')).toBeUndefined();
    expect(gpsDeviceNumberPatch(null, '')).toBeUndefined();
    expect(gpsDeviceNumberPatch(null, undefined)).toBeUndefined();
  });

  it('cleared → the empty part (take the device off)', () => {
    expect(gpsDeviceNumberPatch('4412 553 140', '')).toBe('');
    expect(gpsDeviceNumberPatch('4412 553 140', undefined)).toBe('');
    expect(gpsDeviceNumberPatch('4412 553 140', '   ')).toBe('');
  });

  it('a new number → the trimmed number', () => {
    expect(gpsDeviceNumberPatch('4412 553 140', ' 4412 553 117')).toBe('4412 553 117');
    expect(gpsDeviceNumberPatch(null, '4412 553 120')).toBe('4412 553 120');
  });
});

// ─── Stage 13 / 17 — the device ID «ID urządzenia» (docs/14, note after §20.9.4) ───

const A_FREE = dev('d-a', 'MOB1234101', 'wolny', null, null, '86120345');
const B_FREE_NO_ID = dev('d-b', 'MOB1234117', 'wolny', null, 'sprawny, po teście');
const C_USED = dev(
  'd-c',
  'MOB1234102',
  'uzywany',
  { id: 'veh-other', plateNumber: 'WX 11113' },
  null,
  '86120346',
);
const D_SERVICE = dev('d-d', 'MOB1234130', 'serwis', null, 'nie łapie GSM', '86120399');
const E_OWN = dev('d-e', 'MOB1234140', 'uzywany', { id: VEHICLE, plateNumber: 'WGM1234' }, null, '86120400');
const F_LETTERS = dev('d-f', 'MOB1234150', 'wolny', null, null, 'AB-12');
/** A device whose NUMBER equals A's ID (the api: a number match always wins). */
const X_NUMBER_IS_A_ID = dev('d-x', '86120345', 'wolny');
const CURRENT_E = { id: 'd-e', number: 'MOB1234140', gpsId: '86120400' };

describe('exactGpsIdMatch', () => {
  it('matches the whole trimmed ID, case-sensitively; never an empty text or a missing ID', () => {
    expect(exactGpsIdMatch([A_FREE, B_FREE_NO_ID], '86120345')?.id).toBe('d-a');
    expect(exactGpsIdMatch([A_FREE], '8612034')).toBeNull();
    expect(exactGpsIdMatch([F_LETTERS], 'ab-12')).toBeNull();
    expect(exactGpsIdMatch([F_LETTERS], 'AB-12')?.id).toBe('d-f');
    expect(exactGpsIdMatch([B_FREE_NO_ID], '')).toBeNull();
  });
});

describe('assessGpsInput — a text that is a device ID (stage 13)', () => {
  it('the exact ID of a free device → the blocking `gpsId` conflict naming its number', () => {
    expect(
      assessGpsInput({ input: ' 86120345 ', current: null, vehicleId: null, lookup: settled(A_FREE) }),
    ).toEqual({
      line: 'none',
      previous: null,
      conflict: { kind: 'gpsId', value: '86120345', number: 'MOB1234101' },
    });
  });

  it('the ID of a used / in-service device is the same `gpsId` conflict (not mounted / service)', () => {
    expect(
      assessGpsInput({ input: '86120346', current: null, vehicleId: VEHICLE, lookup: settled(C_USED) })
        .conflict,
    ).toEqual({ kind: 'gpsId', value: '86120346', number: 'MOB1234102' });
    expect(
      assessGpsInput({ input: '86120399', current: null, vehicleId: null, lookup: settled(D_SERVICE) })
        .conflict,
    ).toEqual({ kind: 'gpsId', value: '86120399', number: 'MOB1234130' });
  });

  it('edit — even the own device ID is refused in the number field (no «previous» line)', () => {
    expect(
      assessGpsInput({ input: '86120400', current: CURRENT_E, vehicleId: VEHICLE, lookup: settled(E_OWN) }),
    ).toEqual({
      line: 'none',
      previous: null,
      conflict: { kind: 'gpsId', value: '86120400', number: 'MOB1234140' },
    });
  });

  it('a number match always wins over an ID match', () => {
    expect(
      assessGpsInput({
        input: '86120345',
        current: null,
        vehicleId: null,
        lookup: settled(A_FREE, X_NUMBER_IS_A_ID),
      }),
    ).toEqual({ line: 'free', previous: null, conflict: null });
  });

  it('a part of an ID or another letter case is not an ID → a new device', () => {
    expect(
      assessGpsInput({ input: '8612034', current: null, vehicleId: null, lookup: settled(A_FREE) }).line,
    ).toBe('new');
    expect(
      assessGpsInput({ input: 'ab-12', current: null, vehicleId: null, lookup: settled(F_LETTERS) }).line,
    ).toBe('new');
  });

  it('no verdict while the lookup is behind the text', () => {
    expect(
      assessGpsInput({ input: '86120345', current: null, vehicleId: null, lookup: pending }),
    ).toEqual({ line: 'none', previous: null, conflict: null });
  });

  it('a 409 `GPS_DEVICE_NUMBER_IS_GPS_ID` sticks to the text it was about and names the holder', () => {
    const serverConflict = { kind: 'gpsId' as const, number: '86120345', device: 'MOB1234101' };
    expect(
      assessGpsInput({ input: '86120345', current: null, vehicleId: null, lookup: pending, serverConflict })
        .conflict,
    ).toEqual({ kind: 'gpsId', value: '86120345', number: 'MOB1234101' });
    expect(
      assessGpsInput({
        input: 'MOB1234101',
        current: null,
        vehicleId: null,
        lookup: settled(A_FREE),
        serverConflict,
      }),
    ).toEqual({ line: 'free', previous: null, conflict: null });
    // The holder unknown (a code-only 409) — still a conflict, without the number.
    expect(
      assessGpsInput({
        input: '86120345',
        current: null,
        vehicleId: null,
        lookup: pending,
        serverConflict: { kind: 'gpsId', number: '86120345', device: null },
      }).conflict,
    ).toEqual({ kind: 'gpsId', value: '86120345', number: null });
  });
});

describe('buildGpsSuggestions — matching and ranking by ID (stage 13)', () => {
  it('exact number → exact ID → the rest by number ↑ (whatever order the api sent)', () => {
    const rest3 = dev('r-3', 'MOB0003', 'wolny');
    const rest1 = dev('r-1', 'MOB0001', 'wolny');
    const byId = dev('by-id', 'MOB0009', 'wolny', null, null, 'X1');
    const byNumber = dev('by-number', 'X1', 'wolny');
    const s = buildGpsSuggestions({
      input: 'X1',
      current: null,
      vehicleId: null,
      lookup: settled(rest3, byId, rest1, byNumber),
    });
    expect(s.free.map((d) => d.id)).toEqual(['by-number', 'by-id', 'r-1', 'r-3']);
    expect(s.addNew).toBeNull();
  });

  it('the exact ID of a free device: first in the list, no «Dodaj nowe», nothing blocked', () => {
    const s = buildGpsSuggestions({
      input: '86120345',
      current: null,
      vehicleId: null,
      lookup: settled(B_FREE_NO_ID, A_FREE),
    });
    expect(s.free.map((d) => d.id)).toEqual(['d-a', 'd-b']);
    expect(s.addNew).toBeNull();
    expect(s.blocked).toBeNull();
  });

  it('the exact ID of a used / in-service device: the disabled item, no «Dodaj nowe»', () => {
    const used = buildGpsSuggestions({
      input: '86120346',
      current: null,
      vehicleId: VEHICLE,
      lookup: settled(C_USED, B_FREE_NO_ID),
    });
    expect(used.blocked?.id).toBe('d-c');
    expect(used.addNew).toBeNull();
    const service = buildGpsSuggestions({
      input: '86120399',
      current: null,
      vehicleId: null,
      lookup: settled(D_SERVICE),
    });
    expect(service.blocked?.id).toBe('d-d');
    expect(service.addNew).toBeNull();
  });

  it('a number match is the blocked item even when another device has that text as its ID', () => {
    const usedNumber = dev('d-n', '86120345', 'uzywany', { id: 'veh-other', plateNumber: 'PO 777' });
    const s = buildGpsSuggestions({
      input: '86120345',
      current: null,
      vehicleId: VEHICLE,
      lookup: settled(A_FREE, usedNumber),
    });
    expect(s.blocked?.id).toBe('d-n');
    expect(s.free.map((d) => d.id)).toEqual(['d-a']);
    expect(s.addNew).toBeNull();
  });

  it('the current device is matched (✓) by its ID too, never blocked, never «new»', () => {
    const part = buildGpsSuggestions({
      input: '8612040',
      current: CURRENT_E,
      vehicleId: VEHICLE,
      lookup: settled(E_OWN),
    });
    expect(part.current).toEqual(CURRENT_E);
    const exact = buildGpsSuggestions({
      input: '86120400',
      current: CURRENT_E,
      vehicleId: VEHICLE,
      lookup: settled(E_OWN),
    });
    expect(exact.current).toEqual(CURRENT_E);
    expect(exact.blocked).toBeNull();
    expect(exact.addNew).toBeNull();
  });

  it('a part of an ID still offers «Dodaj nowe» (only the WHOLE ID is refused)', () => {
    const s = buildGpsSuggestions({
      input: '8612',
      current: null,
      vehicleId: null,
      lookup: settled(A_FREE),
    });
    expect(s.free.map((d) => d.id)).toEqual(['d-a']);
    expect(s.addNew).toBe('8612');
  });

  it('IDs compare case-sensitively, like the api: another case is a new number', () => {
    const s = buildGpsSuggestions({
      input: 'ab-12',
      current: null,
      vehicleId: null,
      lookup: settled(F_LETTERS),
    });
    expect(s.addNew).toBe('ab-12');
  });
});
