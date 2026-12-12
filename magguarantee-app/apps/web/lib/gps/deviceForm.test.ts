// docs/14 §20.9.2 + the stage-13 note after §20.9.4 (docs/31 stage 17) — the
// pure part of <GpsDeviceFormDialog>: when «ID urządzenia» is required, the
// resolver schema per mode, the error-key mapping, the «no ID yet» hint and
// the request bodies (the PATCH carries only what changed). Since 2026-11-06
// (docs/14 «Поправка 2026-11-06» before §20.10) also the admin rename: the
// number is validated on edit only with `gps_devices.rename`, and the PATCH
// carries `number` only with the right AND when it changed.

import { describe, expect, it } from 'vitest';
import {
  GPS_DEVICE_GPS_ID_MAX,
  GPS_DEVICE_NUMBER_MAX,
  GPS_DEVICE_PLACEHOLDER,
} from '@magguarantee/shared';

import {
  gpsDeviceCreateBody,
  gpsDeviceFormSchema,
  gpsDeviceUpdateBody,
  gpsIdErrorKey,
  isGpsIdRequired,
  numberErrorKey,
  showGpsIdMissingHint,
} from './deviceForm';

const WITH_ID = { number: 'MOB1234101', gpsId: '86120345', notes: 'sprawny, po teście' };
const NO_ID = { number: '4412 553 101', gpsId: null, notes: null };

/** The Zod issue code of the `gpsId` field, or `null` when it passes. */
function gpsIdIssue(device: typeof WITH_ID | typeof NO_ID | null, values: Record<string, unknown>) {
  const res = gpsDeviceFormSchema(device).safeParse(values);
  if (res.success) return null;
  return res.error.issues.find((i) => i.path[0] === 'gpsId')?.code ?? null;
}

const LONG = 'x'.repeat(GPS_DEVICE_GPS_ID_MAX + 1);
const MAX = 'x'.repeat(GPS_DEVICE_GPS_ID_MAX);

describe('isGpsIdRequired', () => {
  it('create → required; edit → required iff the device already has an ID', () => {
    expect(isGpsIdRequired(null)).toBe(true);
    expect(isGpsIdRequired(WITH_ID)).toBe(true);
    expect(isGpsIdRequired(NO_ID)).toBe(false);
  });
});

describe('gpsDeviceFormSchema', () => {
  it('create: the ID is required (blank after trim → too_small), ≤ max', () => {
    const base = { number: 'MOB1234101', notes: '' };
    expect(gpsIdIssue(null, { ...base, gpsId: '' })).toBe('too_small');
    expect(gpsIdIssue(null, { ...base, gpsId: '   ' })).toBe('too_small');
    expect(gpsIdIssue(null, { ...base, gpsId: LONG })).toBe('too_big');
    expect(gpsIdIssue(null, { ...base, gpsId: MAX })).toBeNull();
    expect(gpsIdIssue(null, { ...base, gpsId: ' 86120345 ' })).toBeNull();
  });

  it('create: the parsed ID is trimmed', () => {
    const res = gpsDeviceFormSchema(null).safeParse({
      number: 'MOB1234101',
      gpsId: ' 86120345 ',
      notes: '',
    });
    expect(res.success && res.data.gpsId).toBe('86120345');
  });

  it('edit of a device WITH an ID: it cannot be cleared', () => {
    expect(gpsIdIssue(WITH_ID, { gpsId: '', notes: '' })).toBe('too_small');
    expect(gpsIdIssue(WITH_ID, { gpsId: '  ', notes: '' })).toBe('too_small');
    expect(gpsIdIssue(WITH_ID, { gpsId: 'NEW-1', notes: '' })).toBeNull();
    expect(gpsIdIssue(WITH_ID, { gpsId: LONG, notes: '' })).toBe('too_big');
  });

  it('edit of a device WITHOUT an ID: empty is fine, a value obeys the max', () => {
    expect(gpsIdIssue(NO_ID, { gpsId: '', notes: '' })).toBeNull();
    expect(gpsIdIssue(NO_ID, { gpsId: '   ', notes: '' })).toBeNull();
    expect(gpsIdIssue(NO_ID, { gpsId: LONG, notes: '' })).toBe('too_big');
    expect(gpsIdIssue(NO_ID, { gpsId: MAX, notes: '' })).toBeNull();
  });

  it('edit: the read-only number held by the form is ignored (non-strict copy)', () => {
    expect(
      gpsDeviceFormSchema(WITH_ID).safeParse({ number: 'MOB1234101', gpsId: 'A', notes: '' }).success,
    ).toBe(true);
    // Without `gps_devices.rename` the number is not validated at all.
    for (const number of ['', '   ', GPS_DEVICE_PLACEHOLDER, 'x'.repeat(GPS_DEVICE_NUMBER_MAX + 1)]) {
      expect(gpsDeviceFormSchema(WITH_ID, false).safeParse({ number, gpsId: 'A', notes: '' }).success).toBe(
        true,
      );
    }
  });
});

describe('gpsDeviceFormSchema — admin rename (2026-11-06)', () => {
  /** The Zod issue code of the `number` field on edit with the right, or `null` when it passes. */
  function numberIssue(number: unknown) {
    const res = gpsDeviceFormSchema(WITH_ID, true).safeParse({ number, gpsId: '86120345', notes: '' });
    if (res.success) return null;
    return res.error.issues.find((i) => i.path[0] === 'number')?.code ?? null;
  }

  it('the number obeys the create rule: trim, 1–32, not the placeholder', () => {
    expect(numberIssue('')).toBe('too_small');
    expect(numberIssue('   ')).toBe('too_small');
    expect(numberIssue('x'.repeat(GPS_DEVICE_NUMBER_MAX + 1))).toBe('too_big');
    expect(numberIssue(GPS_DEVICE_PLACEHOLDER)).toBe('custom');
    expect(numberIssue('x'.repeat(GPS_DEVICE_NUMBER_MAX))).toBeNull();
    expect(numberIssue('MOB1234101')).toBeNull();
    // Inner spaces are part of the number.
    expect(numberIssue('4412 553 120')).toBeNull();
  });

  it('the parsed number is trimmed; the ID rule of the device still applies', () => {
    const res = gpsDeviceFormSchema(WITH_ID, true).safeParse({
      number: ' MOB999 ',
      gpsId: '86120345',
      notes: '',
    });
    expect(res.success && 'number' in res.data && res.data.number).toBe('MOB999');
    const cleared = gpsDeviceFormSchema(WITH_ID, true).safeParse({
      number: 'MOB999',
      gpsId: '',
      notes: '',
    });
    expect(cleared.success).toBe(false);
  });

  it('create ignores the flag (the number is always required there)', () => {
    expect(gpsDeviceFormSchema(null, false).safeParse({ number: '', gpsId: 'A', notes: '' }).success).toBe(
      false,
    );
  });
});

describe('numberErrorKey', () => {
  it('too_big → numberTooLong; custom → numberPlaceholder; anything else → numberRequired', () => {
    expect(numberErrorKey('too_big')).toBe('numberTooLong');
    expect(numberErrorKey('custom')).toBe('numberPlaceholder');
    expect(numberErrorKey('too_small')).toBe('numberRequired');
    expect(numberErrorKey('invalid_type')).toBe('numberRequired');
  });
});

describe('gpsIdErrorKey', () => {
  it('too_big → gpsIdTooLong; anything else (too_small, invalid_type) → gpsIdRequired', () => {
    expect(gpsIdErrorKey('too_big')).toBe('gpsIdTooLong');
    expect(gpsIdErrorKey('too_small')).toBe('gpsIdRequired');
    expect(gpsIdErrorKey('invalid_type')).toBe('gpsIdRequired');
  });
});

describe('showGpsIdMissingHint', () => {
  it('only when editing a device without an ID and the field is empty', () => {
    expect(showGpsIdMissingHint(NO_ID, '')).toBe(true);
    expect(showGpsIdMissingHint(NO_ID, '  ')).toBe(true);
    expect(showGpsIdMissingHint(NO_ID, undefined)).toBe(true);
    expect(showGpsIdMissingHint(NO_ID, '8612')).toBe(false);
    expect(showGpsIdMissingHint(WITH_ID, '')).toBe(false);
    expect(showGpsIdMissingHint(null, '')).toBe(false);
  });
});

describe('gpsDeviceCreateBody', () => {
  it('trims the number and the ID; a blank note → null', () => {
    expect(gpsDeviceCreateBody({ number: ' MOB1234101 ', gpsId: ' 86120345 ', notes: '  ' })).toEqual({
      number: 'MOB1234101',
      gpsId: '86120345',
      notes: null,
    });
    expect(gpsDeviceCreateBody({ number: 'MOB1', gpsId: 'A', notes: null })).toEqual({
      number: 'MOB1',
      gpsId: 'A',
      notes: null,
    });
    expect(gpsDeviceCreateBody({ number: 'MOB1', gpsId: 'A', notes: ' po teście ' }).notes).toBe(
      'po teście',
    );
  });
});

describe('gpsDeviceUpdateBody — only what changed', () => {
  it('nothing changed → null (no request)', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: '86120345', notes: 'sprawny, po teście' })).toBeNull();
    expect(
      gpsDeviceUpdateBody(WITH_ID, { gpsId: ' 86120345 ', notes: ' sprawny, po teście ' }),
    ).toBeNull();
    expect(gpsDeviceUpdateBody(NO_ID, { gpsId: '', notes: '' })).toBeNull();
    // The resolver may hand back a `null` note for an empty field.
    expect(gpsDeviceUpdateBody(NO_ID, { gpsId: '  ', notes: null })).toBeNull();
  });

  it('the ID only when changed (trimmed); the note stays out', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: ' NEW-1 ', notes: 'sprawny, po teście' })).toEqual({
      gpsId: 'NEW-1',
    });
    expect(gpsDeviceUpdateBody(NO_ID, { gpsId: '86120345', notes: '' })).toEqual({
      gpsId: '86120345',
    });
  });

  it('the note only when changed; blank = clear (null)', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: '86120345', notes: 'nie łapie GSM' })).toEqual({
      notes: 'nie łapie GSM',
    });
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: '86120345', notes: '   ' })).toEqual({ notes: null });
    expect(gpsDeviceUpdateBody(NO_ID, { gpsId: '', notes: 'nowa' })).toEqual({ notes: 'nowa' });
  });

  it('both changed → both keys', () => {
    expect(gpsDeviceUpdateBody(NO_ID, { gpsId: 'A1', notes: 'po teście' })).toEqual({
      gpsId: 'A1',
      notes: 'po teście',
    });
  });

  it('never sends a blank ID — a set ID is not cleared by the UI', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: '', notes: 'x' })).toEqual({ notes: 'x' });
    expect(gpsDeviceUpdateBody(WITH_ID, { gpsId: undefined, notes: 'x' })).toEqual({ notes: 'x' });
  });
});

describe('gpsDeviceUpdateBody — the number (admin rename, 2026-11-06)', () => {
  const SAME = { gpsId: '86120345', notes: 'sprawny, po teście' };

  it('without `gps_devices.rename` the number is NEVER sent, changed or not', () => {
    // The api answers 403 to a `number` key without the right, even unchanged.
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'MOB999' })).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'MOB999' }, false)).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'MOB1234101' }, false)).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { number: 'MOB999', gpsId: 'NEW-1', notes: 'x' }, false)).toEqual({
      gpsId: 'NEW-1',
      notes: 'x',
    });
  });

  it('with the right, an unchanged number (after trim) is not sent', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'MOB1234101' }, true)).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: '  MOB1234101 ' }, true)).toBeNull();
    expect(gpsDeviceUpdateBody(NO_ID, { number: '4412 553 101', gpsId: '', notes: '' }, true)).toBeNull();
    // Only the ID changed → the number stays out of the body.
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'MOB1234101', gpsId: 'NEW-1' }, true)).toEqual({
      gpsId: 'NEW-1',
    });
  });

  it('with the right, a changed number is sent trimmed (case and inner spaces count)', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: ' MOB999 ' }, true)).toEqual({
      number: 'MOB999',
    });
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: 'mob1234101' }, true)).toEqual({
      number: 'mob1234101',
    });
    expect(gpsDeviceUpdateBody(NO_ID, { number: '4412553101', gpsId: '', notes: '' }, true)).toEqual({
      number: '4412553101',
    });
  });

  it('with the right, the number travels with the other changes', () => {
    expect(
      gpsDeviceUpdateBody(WITH_ID, { number: 'MOB999', gpsId: 'NEW-1', notes: '  ' }, true),
    ).toEqual({ number: 'MOB999', gpsId: 'NEW-1', notes: null });
  });

  it('a blank / absent number is never sent (the form blocks a blank one anyway)', () => {
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: '   ' }, true)).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: undefined }, true)).toBeNull();
    expect(gpsDeviceUpdateBody(WITH_ID, { ...SAME, number: null }, true)).toBeNull();
  });
});
