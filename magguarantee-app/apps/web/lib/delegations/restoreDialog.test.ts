// docs/14 §22.3 — the «Przywróć» dialog: each api refusal maps to its own
// in-dialog text, and the «dzień wyjazdu już minął» line.

import { describe, expect, it } from 'vitest';
import {
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { restoreAssignmentGaps, restoreDelegationErrorKind } from '@/lib/api/problemCode';

import {
  RESTORE_ERROR_MESSAGE_KEY,
  isCalendarDayPast,
  restoreMissingSelect,
} from './restoreDialog';

const err = (status: number, code?: string) =>
  new ApiResponseError(status, 'detail', code ? { extensions: { code } } : { detail: 'x' });

describe('restore refusal → dialog text', () => {
  it('409 (another active wyjazd) → errorActive', () => {
    const kind = restoreDelegationErrorKind(err(409));
    expect(kind).toBe('active');
    expect(RESTORE_ERROR_MESSAGE_KEY[kind!]).toBe('errorActive');
  });

  it('422 DELEGATION_RESTORE_VEHICLE_INACTIVE → errorVehicle', () => {
    const kind = restoreDelegationErrorKind(err(422, DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE));
    expect(kind).toBe('vehicleInactive');
    expect(RESTORE_ERROR_MESSAGE_KEY[kind!]).toBe('errorVehicle');
  });

  it('422 DELEGATION_NOT_RESTORABLE (race / double click) → errorStale', () => {
    const kind = restoreDelegationErrorKind(err(422, DELEGATION_NOT_RESTORABLE_CODE));
    expect(kind).toBe('stale');
    expect(RESTORE_ERROR_MESSAGE_KEY[kind!]).toBe('errorStale');
  });

  it('422 VEHICLE_AWAITING_ASSIGNMENT (stage A) → errorAwaiting, naming what is missing', () => {
    const e = new ApiResponseError(422, 'detail', {
      extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE, missing: ['team'] },
    });
    const kind = restoreDelegationErrorKind(e);
    expect(kind).toBe('awaitingAssignment');
    expect(RESTORE_ERROR_MESSAGE_KEY[kind!]).toBe('errorAwaiting');
    expect(restoreMissingSelect(restoreAssignmentGaps(e))).toBe('team');
  });

  it('every refusal kind has a text', () => {
    expect(Object.keys(RESTORE_ERROR_MESSAGE_KEY).sort()).toEqual(
      ['active', 'awaitingAssignment', 'stale', 'vehicleInactive'].sort(),
    );
  });
});

describe('restoreMissingSelect — the `{missing}` of errorAwaiting', () => {
  it('planner / team / both / unknown', () => {
    expect(restoreMissingSelect(['planner'])).toBe('planner');
    expect(restoreMissingSelect(['team'])).toBe('team');
    expect(restoreMissingSelect(['planner', 'team'])).toBe('both');
    expect(restoreMissingSelect(['team', 'planner'])).toBe('both');
    expect(restoreMissingSelect([])).toBe('unknown');
  });
});

describe('isCalendarDayPast — «Zgłoszony dzień wyjazdu … już minął»', () => {
  // Local-time construction, so the test holds in any runner time zone.
  const now = new Date(2026, 10, 9, 12, 0);

  it('an earlier day → true', () => {
    expect(isCalendarDayPast(new Date(2026, 10, 8, 23, 59).toISOString(), now)).toBe(true);
  });

  it('the same day, earlier or later → false', () => {
    expect(isCalendarDayPast(new Date(2026, 10, 9, 0, 1).toISOString(), now)).toBe(false);
    expect(isCalendarDayPast(new Date(2026, 10, 9, 23, 0).toISOString(), now)).toBe(false);
  });

  it('a later day or garbage → false', () => {
    expect(isCalendarDayPast(new Date(2026, 10, 10, 0, 0).toISOString(), now)).toBe(false);
    expect(isCalendarDayPast('nope', now)).toBe(false);
  });
});
