// The three pickers of the carrier's new-wyjazd form when some records cannot
// be picked — docs/14 §7.9.22 C («czeka na przypisanie», tractors) and
// §19.13.2 («czeka na uzupełnienie danych», all three kinds; BR1, BR3, BR5):
// order, disabled options, the hints, the screen choice, the deep link, the
// draft and the live re-check.

import { describe, expect, it } from 'vitest';

import {
  FORM_FIELD_ORDER,
  RECORD_FIELD,
  carrierRecordPicker,
  delegationFormScreen,
  firstKindInFormOrder,
  isUnavailableRecordId,
  recordUnavailableReason,
  unavailableDeepLinkVehicle,
  unavailableSelections,
  type CarrierFleetLike,
} from './carrierVehiclePicker';

/** A tractor: `a` = awaiting assignment, `b` = departureBlocked. */
const veh = (id: string, flags: { a?: boolean; b?: boolean } = {}) => ({
  id,
  awaitingAssignment: flags.a ?? false,
  departureBlocked: flags.b ?? false,
});
/** A trailer / driver — no assignment of its own. */
const rec = (id: string, blocked = false) => ({ id, departureBlocked: blocked });

describe('recordUnavailableReason — BR1: «danych» wins the one text slot', () => {
  it('blocked beats awaiting; either alone; neither → null', () => {
    expect(recordUnavailableReason(veh('x', { a: true, b: true }))).toBe('blocked');
    expect(recordUnavailableReason(veh('x', { b: true }))).toBe('blocked');
    expect(recordUnavailableReason(veh('x', { a: true }))).toBe('awaiting');
    expect(recordUnavailableReason(veh('x'))).toBeNull();
    expect(recordUnavailableReason(rec('t', true))).toBe('blocked');
    expect(recordUnavailableReason(rec('t'))).toBeNull();
  });
});

describe('carrierRecordPicker — tractors', () => {
  it('selectable first (fleet order kept), unavailable last (fleet order kept), each with its reason', () => {
    const picker = carrierRecordPicker([
      veh('a', { a: true }),
      veh('b'),
      veh('c', { b: true }),
      veh('d'),
      veh('e', { a: true, b: true }),
    ]);
    expect(picker.options.map((o) => [o.record.id, o.reason])).toEqual([
      ['b', null],
      ['d', null],
      ['a', 'awaiting'],
      ['c', 'blocked'],
      ['e', 'blocked'],
    ]);
    expect(picker.someBlocked).toBe(true);
    expect(picker.someAwaiting).toBe(true);
    expect(picker.noneAvailable).toBe(false);
  });

  it('hints follow the option TEXTS: a tractor both awaiting and blocked reads «danych» only', () => {
    const picker = carrierRecordPicker([veh('a'), veh('b', { a: true, b: true })]);
    expect(picker.someBlocked).toBe(true);
    expect(picker.someAwaiting).toBe(false);
  });

  it('nobody unavailable → no hint, no block, order as the fleet', () => {
    const picker = carrierRecordPicker([veh('a'), veh('b')]);
    expect(picker.options.map((o) => o.record.id)).toEqual(['a', 'b']);
    expect(picker.options.every((o) => o.reason === null)).toBe(true);
    expect(picker.someBlocked).toBe(false);
    expect(picker.someAwaiting).toBe(false);
    expect(picker.noneAvailable).toBe(false);
  });

  it('every tractor unavailable (any mix) → none available', () => {
    expect(carrierRecordPicker([veh('a', { a: true }), veh('b', { a: true })]).noneAvailable).toBe(
      true,
    );
    expect(carrierRecordPicker([veh('a', { a: true }), veh('b', { b: true })]).noneAvailable).toBe(
      true,
    );
  });

  it('an empty list is not «none available» (an incomplete fleet is the readiness block)', () => {
    const picker = carrierRecordPicker([]);
    expect(picker.noneAvailable).toBe(false);
    expect(picker.someBlocked).toBe(false);
    expect(picker.options).toEqual([]);
  });

  it('keeps the original objects (labels are built from them)', () => {
    const tractor = { ...veh('a', { b: true }), plateNumber: 'WGM1234', sideNumber: '117' };
    expect(carrierRecordPicker([tractor]).options[0]?.record).toBe(tractor);
  });
});

describe('carrierRecordPicker — trailers and drivers (no assignment of their own)', () => {
  it('blocked last and disabled; the hint; never «awaiting»', () => {
    const picker = carrierRecordPicker([rec('t1', true), rec('t2'), rec('t3')]);
    expect(picker.options.map((o) => [o.record.id, o.reason])).toEqual([
      ['t2', null],
      ['t3', null],
      ['t1', 'blocked'],
    ]);
    expect(picker.someBlocked).toBe(true);
    expect(picker.someAwaiting).toBe(false);
    expect(picker.noneAvailable).toBe(false);
  });

  it('all blocked → none available', () => {
    expect(carrierRecordPicker([rec('d1', true), rec('d2', true)]).noneAvailable).toBe(true);
  });
});

// ─── The screen instead of the form (BR3, «Приоритет экранов») ───────────────

function fleet(partial: Partial<CarrierFleetLike> = {}): CarrierFleetLike {
  return {
    vehicles: [veh('v1')],
    trailers: [rec('t1')],
    drivers: [rec('d1')],
    ...partial,
  };
}

describe('delegationFormScreen', () => {
  it('everything has a selectable record → the form', () => {
    expect(delegationFormScreen({ carrierNotReady: false, fleet: fleet() })).toEqual({
      screen: 'form',
    });
  });

  it('some unavailable records but each kind keeps one → still the form', () => {
    const f = fleet({
      vehicles: [veh('v1', { b: true }), veh('v2', { a: true }), veh('v3')],
      trailers: [rec('t1', true), rec('t2')],
      drivers: [rec('d1', true), rec('d2')],
    });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f }).screen).toBe('form');
  });

  it('CARRIER_NOT_READY wins over everything', () => {
    const f = fleet({ vehicles: [veh('v1', { a: true })], trailers: [rec('t1', true)] });
    expect(delegationFormScreen({ carrierNotReady: true, fleet: f })).toEqual({
      screen: 'notReady',
    });
  });

  it('only tractors missing, all merely awaiting assignment → the old «czekają na przypisanie» screen', () => {
    const f = fleet({ vehicles: [veh('v1', { a: true }), veh('v2', { a: true })] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'awaiting',
    });
  });

  it('only tractors missing, one of them blocked → the new screen, assignment yes', () => {
    const f = fleet({ vehicles: [veh('v1', { a: true }), veh('v2', { b: true })] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['vehicle'],
      assignment: true,
    });
  });

  it('a tractor BOTH awaiting and blocked is not «merely awaiting» → the new screen', () => {
    const f = fleet({ vehicles: [veh('v1', { a: true, b: true })] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['vehicle'],
      assignment: true,
    });
  });

  it('only tractors missing, all blocked → the new screen, assignment no', () => {
    const f = fleet({ vehicles: [veh('v1', { b: true })] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['vehicle'],
      assignment: false,
    });
  });

  it('only trailers missing → the new screen naming the trailers', () => {
    const f = fleet({ trailers: [rec('t1', true), rec('t2', true)] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['trailer'],
      assignment: false,
    });
  });

  it('only drivers missing → the new screen naming the drivers', () => {
    const f = fleet({ drivers: [rec('d1', true)] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toMatchObject({
      screen: 'unavailable',
      kinds: ['driver'],
    });
  });

  it('awaiting tractors + blocked trailers → ONE screen, kinds in ciągnik → naczepa → kierowca order', () => {
    const f = fleet({
      vehicles: [veh('v1', { a: true })],
      trailers: [rec('t1', true)],
      drivers: [rec('d1', true)],
    });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['vehicle', 'trailer', 'driver'],
      assignment: true,
    });
  });

  it('assignment is about TRACTORS among the kinds: an awaiting tractor with others free does not count', () => {
    const f = fleet({
      vehicles: [veh('v1', { a: true }), veh('v2')],
      trailers: [rec('t1', true)],
    });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f })).toEqual({
      screen: 'unavailable',
      kinds: ['trailer'],
      assignment: false,
    });
  });

  it('a kind without records at all is not a reason for this screen (readiness handles it)', () => {
    const f = fleet({ drivers: [] });
    expect(delegationFormScreen({ carrierNotReady: false, fleet: f }).screen).toBe('form');
  });
});

// ─── Deep link, draft, live re-check ─────────────────────────────────────────

describe('unavailableDeepLinkVehicle — `?vehicleId=` to a tractor that cannot be picked', () => {
  const vehicles = [veh('a'), veh('b', { a: true }), veh('c', { b: true }), veh('d', { a: true, b: true })];

  it('names the tractor and its reason (the note picks Clock / FileClock by it)', () => {
    expect(unavailableDeepLinkVehicle('b', vehicles)).toEqual({ vehicle: vehicles[1], reason: 'awaiting' });
    expect(unavailableDeepLinkVehicle('c', vehicles)).toEqual({ vehicle: vehicles[2], reason: 'blocked' });
    // BR1 — both flags: «danych».
    expect(unavailableDeepLinkVehicle('d', vehicles)?.reason).toBe('blocked');
    expect(unavailableDeepLinkVehicle(['c', 'a'], vehicles)?.reason).toBe('blocked');
  });

  it('a selectable tractor, an unknown id or no param → null', () => {
    expect(unavailableDeepLinkVehicle('a', vehicles)).toBeNull();
    expect(unavailableDeepLinkVehicle('zzz', vehicles)).toBeNull();
    expect(unavailableDeepLinkVehicle(undefined, vehicles)).toBeNull();
    expect(unavailableDeepLinkVehicle('', vehicles)).toBeNull();
  });
});

describe('isUnavailableRecordId — a draft holding such a record loses that field', () => {
  it('true only for an unavailable record of the list', () => {
    const vehicles = [veh('a'), veh('b', { a: true }), veh('c', { b: true })];
    expect(isUnavailableRecordId('b', vehicles)).toBe(true);
    expect(isUnavailableRecordId('c', vehicles)).toBe(true);
    expect(isUnavailableRecordId('a', vehicles)).toBe(false);
    expect(isUnavailableRecordId('zzz', vehicles)).toBe(false);
    expect(isUnavailableRecordId('', vehicles)).toBe(false);
    expect(isUnavailableRecordId(undefined, vehicles)).toBe(false);
  });

  it('works the same for trailers and drivers', () => {
    expect(isUnavailableRecordId('t1', [rec('t1', true), rec('t2')])).toBe(true);
    expect(isUnavailableRecordId('t2', [rec('t1', true), rec('t2')])).toBe(false);
  });
});

describe('unavailableSelections — BR5 (live re-read) and the «Zgłoś» pre-check', () => {
  const f = fleet({
    vehicles: [veh('v1'), veh('v2', { a: true }), veh('v3', { b: true })],
    trailers: [rec('t1'), rec('t2', true)],
    drivers: [rec('d1'), rec('d2', true)],
  });

  it('every picked record that cannot go, in FORM order (Ciągnik → Kierowca → Naczepa)', () => {
    expect(
      unavailableSelections({ vehicleId: 'v3', trailerId: 't2', driverId: 'd2' }, f),
    ).toEqual([
      { kind: 'vehicle', field: 'vehicleId', reason: 'blocked' },
      { kind: 'driver', field: 'driverId', reason: 'blocked' },
      { kind: 'trailer', field: 'trailerId', reason: 'blocked' },
    ]);
  });

  it('a tractor that started to await assignment gets its own reason', () => {
    expect(unavailableSelections({ vehicleId: 'v2', trailerId: 't1', driverId: 'd1' }, f)).toEqual([
      { kind: 'vehicle', field: 'vehicleId', reason: 'awaiting' },
    ]);
  });

  it('available, empty or unknown ids → nothing', () => {
    expect(unavailableSelections({ vehicleId: 'v1', trailerId: 't1', driverId: 'd1' }, f)).toEqual(
      [],
    );
    expect(unavailableSelections({ vehicleId: '', trailerId: undefined, driverId: null }, f)).toEqual(
      [],
    );
    expect(unavailableSelections({ vehicleId: 'zzz', trailerId: 'zzz', driverId: 'zzz' }, f)).toEqual(
      [],
    );
  });
});

describe('the 422 focus order (BR6)', () => {
  it('fields per kind', () => {
    expect(RECORD_FIELD).toEqual({ vehicle: 'vehicleId', trailer: 'trailerId', driver: 'driverId' });
    expect(FORM_FIELD_ORDER).toEqual(['vehicle', 'driver', 'trailer']);
  });

  it('the first of the kinds in FORM order, whatever the api order', () => {
    expect(firstKindInFormOrder(['vehicle', 'trailer', 'driver'])).toBe('vehicle');
    expect(firstKindInFormOrder(['trailer', 'driver'])).toBe('driver');
    expect(firstKindInFormOrder(['trailer'])).toBe('trailer');
    expect(firstKindInFormOrder([])).toBeNull();
  });
});
