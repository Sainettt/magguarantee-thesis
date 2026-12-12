import { describe, expect, it } from 'vitest';
import {
  CARRIER_DATA_INCOMPLETE,
  CARRIER_OWNED_FIELD_FORBIDDEN,
  CLAIM_DATE_BEFORE_DEPARTURE,
  DATA_FILL_MODE_UNTIL_IN_PAST,
  DELEGATION_RECORD_UNAVAILABLE_CODE,
  DELEGATION_RECORD_UNAVAILABLE_MESSAGE,
  TRAILER_STD_TYPE_MISSING,
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
  VEHICLE_NOT_GUARANTEED,
  VEHICLE_PLANNER_ALREADY_ASSIGNED,
  VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER,
} from '@magguarantee/shared';

import { ApiResponseError } from './client';
import {
  archiveCarrierErrorKind,
  carrierHistory,
  carrierOpenWork,
  claimGateErrorCode,
  delegationRecordUnavailableKinds,
  isCarrierDataIncomplete,
  isCarrierHistoryError,
  isCarrierLoginArchived,
  isCarrierNotArchived,
  isCarrierOwnedFieldForbidden,
  isDelegationRecordUnavailableError,
  isDataFillModeUntilInPast,
  isFillModeRecheckStatus,
  isTrailerStdTypeMissing,
  isVehicleAwaitingAssignmentError,
  isVehiclePlannerAssignedMeanwhile,
  problemCode,
  problemExtensions,
  problemFields,
  restoreAssignmentGaps,
  restoreDelegationErrorKind,
} from './problemCode';

function apiErr(data?: Record<string, unknown>, status = 422): ApiResponseError {
  return new ApiResponseError(status, 'detail', data);
}

describe('problemCode / problemFields', () => {
  it('reads extensions.code and extensions.fields', () => {
    const err = apiErr({
      detail: 'x',
      extensions: { code: 'USER_MANAGED_BY_MAGSPACE', fields: ['role', 'lider'] },
    });
    expect(problemCode(err)).toBe('USER_MANAGED_BY_MAGSPACE');
    expect(problemFields(err)).toEqual(['role', 'lider']);
  });

  it('ignores non-string codes and non-string field entries', () => {
    const err = apiErr({ extensions: { code: 42, fields: ['lider', 7, null] } });
    expect(problemCode(err)).toBeUndefined();
    expect(problemFields(err)).toEqual(['lider']);
  });

  it('returns nothing for an envelope without extensions', () => {
    const err = apiErr({ detail: 'x' });
    expect(problemExtensions(err)).toBeUndefined();
    expect(problemCode(err)).toBeUndefined();
    expect(problemFields(err)).toEqual([]);
  });

  it('returns nothing for extensions that are not an object', () => {
    expect(problemExtensions(apiErr({ extensions: 'nope' }))).toBeUndefined();
    expect(problemExtensions(apiErr({ extensions: ['a'] }))).toBeUndefined();
    expect(problemExtensions(apiErr(undefined))).toBeUndefined();
  });

  it('returns nothing for errors that are not api errors', () => {
    expect(problemCode(new Error('boom'))).toBeUndefined();
    expect(problemCode(null)).toBeUndefined();
    expect(problemFields('USER_MANAGED_BY_MAGSPACE')).toEqual([]);
  });
});

describe('restoreDelegationErrorKind (docs/33 §4.2, docs/14 §22.3)', () => {
  it('409 without a code → the tractor has another active wyjazd', () => {
    expect(restoreDelegationErrorKind(apiErr({ detail: 'x' }, 409))).toBe('active');
  });

  it('422 DELEGATION_RESTORE_VEHICLE_INACTIVE → tractor or carrier inactive', () => {
    expect(
      restoreDelegationErrorKind(
        apiErr({ extensions: { code: DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE } }),
      ),
    ).toBe('vehicleInactive');
  });

  it('422 DELEGATION_NOT_RESTORABLE and 404 → the data changed', () => {
    expect(
      restoreDelegationErrorKind(
        apiErr({ extensions: { code: DELEGATION_NOT_RESTORABLE_CODE } }),
      ),
    ).toBe('stale');
    expect(restoreDelegationErrorKind(apiErr({ detail: 'x' }, 404))).toBe('stale');
  });

  it('anything else is left to the caller (toast)', () => {
    expect(restoreDelegationErrorKind(apiErr({ extensions: { code: 'OTHER' } }))).toBeNull();
    expect(restoreDelegationErrorKind(apiErr({ detail: 'x' }, 500))).toBeNull();
    expect(restoreDelegationErrorKind(new Error('network'))).toBeNull();
    expect(restoreDelegationErrorKind(undefined)).toBeNull();
  });
});

describe('claimGateErrorCode (docs/33 §4.8, docs/14 §22.5)', () => {
  it('422 with one of the three gate codes → that code', () => {
    for (const code of [
      VEHICLE_NOT_GUARANTEED,
      DELEGATION_NO_GPS_AT_DEPARTURE,
      DELEGATION_LATE_NOTICE,
    ]) {
      expect(claimGateErrorCode(apiErr({ extensions: { code } }))).toBe(code);
    }
  });

  it('another 422 code (date rule, violations[]) → null', () => {
    expect(
      claimGateErrorCode(apiErr({ extensions: { code: CLAIM_DATE_BEFORE_DEPARTURE } })),
    ).toBeNull();
    expect(claimGateErrorCode(apiErr({ violations: ['x'] }))).toBeNull();
  });

  it('a gate code on another status is not a gate refusal', () => {
    expect(
      claimGateErrorCode(apiErr({ extensions: { code: DELEGATION_LATE_NOTICE } }, 409)),
    ).toBeNull();
    expect(
      claimGateErrorCode(apiErr({ extensions: { code: VEHICLE_NOT_GUARANTEED } }, 500)),
    ).toBeNull();
  });

  it('non-api errors → null', () => {
    expect(claimGateErrorCode(new Error(DELEGATION_LATE_NOTICE))).toBeNull();
    expect(claimGateErrorCode(null)).toBeNull();
    expect(claimGateErrorCode(undefined)).toBeNull();
  });

  it('422 CARRIER_DATA_INCOMPLETE → that code (docs/36 decision 10)', () => {
    expect(
      claimGateErrorCode(apiErr({ extensions: { code: CARRIER_DATA_INCOMPLETE } })),
    ).toBe(CARRIER_DATA_INCOMPLETE);
    expect(
      claimGateErrorCode(apiErr({ extensions: { code: CARRIER_DATA_INCOMPLETE } }, 409)),
    ).toBeNull();
  });
});

describe('isCarrierDataIncomplete — the reklamacja submit (docs/14 §19.10.3)', () => {
  it('only a 422 with the code', () => {
    expect(isCarrierDataIncomplete(apiErr({ extensions: { code: CARRIER_DATA_INCOMPLETE } }))).toBe(
      true,
    );
    expect(
      isCarrierDataIncomplete(apiErr({ extensions: { code: CARRIER_DATA_INCOMPLETE } }, 400)),
    ).toBe(false);
    expect(isCarrierDataIncomplete(apiErr({ extensions: { code: 'REKLAMACJA_NO_DELTA' } }))).toBe(
      false,
    );
    expect(isCarrierDataIncomplete(new Error(CARRIER_DATA_INCOMPLETE))).toBe(false);
  });
});

// ─── Stage A «Machine without a planista and a team» (docs/14 §7.9.22) ──────

describe('isVehicleAwaitingAssignmentError — the carrier\'s POST /delegations', () => {
  it('422 VEHICLE_AWAITING_ASSIGNMENT → true (the form puts the neutral text on «Ciągnik»)', () => {
    expect(
      isVehicleAwaitingAssignmentError(
        apiErr({
          detail: VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
          extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE },
        }),
      ),
    ).toBe(true);
  });

  it('another status, another code, or not an api error → false', () => {
    expect(
      isVehicleAwaitingAssignmentError(
        apiErr({ extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE } }, 409),
      ),
    ).toBe(false);
    expect(
      isVehicleAwaitingAssignmentError(apiErr({ extensions: { code: 'CARRIER_NOT_READY' } })),
    ).toBe(false);
    expect(isVehicleAwaitingAssignmentError(new Error(VEHICLE_AWAITING_ASSIGNMENT_CODE))).toBe(
      false,
    );
  });
});

describe('restoreDelegationErrorKind + restoreAssignmentGaps — the admin\'s «Przywróć»', () => {
  it('422 VEHICLE_AWAITING_ASSIGNMENT → awaitingAssignment, with what is missing', () => {
    const err = apiErr({
      extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE, missing: ['planner', 'team'] },
    });
    expect(restoreDelegationErrorKind(err)).toBe('awaitingAssignment');
    expect(restoreAssignmentGaps(err)).toEqual(['planner', 'team']);
  });

  it('drops unknown entries; [] without `missing`', () => {
    expect(
      restoreAssignmentGaps(
        apiErr({ extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE, missing: ['team', 7, 'x'] } }),
      ),
    ).toEqual(['team']);
    expect(
      restoreAssignmentGaps(apiErr({ extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE } })),
    ).toEqual([]);
    expect(restoreAssignmentGaps(new Error('x'))).toEqual([]);
  });
});

describe('isVehiclePlannerAssignedMeanwhile — the first-planista PATCH (A6)', () => {
  it('409 VEHICLE_PLANNER_ALREADY_ASSIGNED (lost race) → true', () => {
    expect(
      isVehiclePlannerAssignedMeanwhile(
        apiErr({ extensions: { code: VEHICLE_PLANNER_ALREADY_ASSIGNED } }, 409),
      ),
    ).toBe(true);
  });

  it('422 VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER (stale copy) → true', () => {
    expect(
      isVehiclePlannerAssignedMeanwhile(
        apiErr({ extensions: { code: VEHICLE_PLANNER_CHANGE_REQUIRES_TRANSFER } }, 422),
      ),
    ).toBe(true);
  });

  it('a plain 409 (duplicate plate), a 422 without a code (invalid planista) → false', () => {
    expect(isVehiclePlannerAssignedMeanwhile(apiErr({ detail: 'plate' }, 409))).toBe(false);
    expect(isVehiclePlannerAssignedMeanwhile(apiErr({ detail: 'planista' }, 422))).toBe(false);
    expect(
      isVehiclePlannerAssignedMeanwhile(
        apiErr({ extensions: { code: VEHICLE_PLANNER_ALREADY_ASSIGNED } }, 422),
      ),
    ).toBe(false);
  });
});

// docs/37, docs/14 §19.12.5 / §20.10.1 — «Tryb uzupełniania danych».
describe('data-fill mode refusals', () => {
  it('isDataFillModeUntilInPast — 422 with its code only', () => {
    const code = { extensions: { code: DATA_FILL_MODE_UNTIL_IN_PAST, field: 'until' } };
    expect(isDataFillModeUntilInPast(apiErr(code))).toBe(true);
    expect(isDataFillModeUntilInPast(apiErr(code, 400))).toBe(false);
    expect(isDataFillModeUntilInPast(apiErr({ extensions: { code: 'OTHER' } }))).toBe(false);
    expect(isDataFillModeUntilInPast(new Error('x'))).toBe(false);
  });

  it('isTrailerStdTypeMissing — 422 with its code only', () => {
    const code = { extensions: { code: TRAILER_STD_TYPE_MISSING, field: 'trailerTypeId' } };
    expect(isTrailerStdTypeMissing(apiErr(code))).toBe(true);
    expect(isTrailerStdTypeMissing(apiErr(code, 409))).toBe(false);
    expect(isTrailerStdTypeMissing(apiErr())).toBe(false);
  });

  it('isCarrierOwnedFieldForbidden — 403 with its code only (docs/38)', () => {
    const code = { extensions: { code: CARRIER_OWNED_FIELD_FORBIDDEN, fields: ['mats'] } };
    expect(isCarrierOwnedFieldForbidden(apiErr(code, 403))).toBe(true);
    expect(isCarrierOwnedFieldForbidden(apiErr(code, 422))).toBe(false);
    expect(isCarrierOwnedFieldForbidden(apiErr({}, 403))).toBe(false);
    expect(isCarrierOwnedFieldForbidden(new Error('x'))).toBe(false);
  });

  it('isFillModeRecheckStatus — a 400 (strict body) or a 422; nothing else re-reads the mode', () => {
    expect(isFillModeRecheckStatus(apiErr({}, 400))).toBe(true);
    expect(isFillModeRecheckStatus(apiErr({}, 422))).toBe(true);
    for (const status of [401, 403, 404, 409, 500]) {
      expect(isFillModeRecheckStatus(apiErr({}, status)), String(status)).toBe(false);
    }
    expect(isFillModeRecheckStatus(new TypeError('network'))).toBe(false);
  });
});

// docs/37 decision 7, docs/14 §19.13.2 (BR6) — a marked record blocks only itself.
describe('DELEGATION_RECORD_UNAVAILABLE — the carrier\'s POST /delegations', () => {
  const refusal = (kinds?: unknown) =>
    apiErr({
      detail: DELEGATION_RECORD_UNAVAILABLE_MESSAGE,
      extensions: kinds === undefined
        ? { code: DELEGATION_RECORD_UNAVAILABLE_CODE }
        : { code: DELEGATION_RECORD_UNAVAILABLE_CODE, kinds },
    });

  it('422 with its code → true; another status / code / not an api error → false', () => {
    expect(isDelegationRecordUnavailableError(refusal(['vehicle']))).toBe(true);
    expect(isDelegationRecordUnavailableError(apiErr({ extensions: { code: DELEGATION_RECORD_UNAVAILABLE_CODE } }, 409))).toBe(false);
    expect(isDelegationRecordUnavailableError(apiErr({ extensions: { code: 'CARRIER_NOT_READY' } }))).toBe(false);
    expect(isDelegationRecordUnavailableError(apiErr({ extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE } }))).toBe(false);
    expect(isDelegationRecordUnavailableError(new Error(DELEGATION_RECORD_UNAVAILABLE_CODE))).toBe(false);
  });

  it('kinds — every kind the api names, in the canonical vehicle → trailer → driver order', () => {
    expect(delegationRecordUnavailableKinds(refusal(['vehicle', 'trailer', 'driver']))).toEqual([
      'vehicle',
      'trailer',
      'driver',
    ]);
    expect(delegationRecordUnavailableKinds(refusal(['driver', 'vehicle']))).toEqual([
      'vehicle',
      'driver',
    ]);
    expect(delegationRecordUnavailableKinds(refusal(['trailer']))).toEqual(['trailer']);
  });

  it('unknown values and duplicates are dropped', () => {
    expect(delegationRecordUnavailableKinds(refusal(['trailer', 'carrier', 7, 'trailer']))).toEqual([
      'trailer',
    ]);
  });

  it('[] when kinds is missing, empty, not an array or only unknown values (→ toast path)', () => {
    expect(delegationRecordUnavailableKinds(refusal())).toEqual([]);
    expect(delegationRecordUnavailableKinds(refusal([]))).toEqual([]);
    expect(delegationRecordUnavailableKinds(refusal('vehicle'))).toEqual([]);
    expect(delegationRecordUnavailableKinds(refusal(['carrier', null]))).toEqual([]);
    expect(delegationRecordUnavailableKinds(new Error('x'))).toEqual([]);
  });

  it('the neutral api detail names no field (docs/36 decision 11)', () => {
    expect(DELEGATION_RECORD_UNAVAILABLE_MESSAGE).not.toMatch(/GPS|umow|NIP|skan|certyfikat|ADR|świadect/i);
  });
});

// ─── Carrier archive (docs/39, docs/14 §19.17) ──────────────────────────────

describe('carrier archive 409s', () => {
  const OPEN_WORK = {
    code: 'CARRIER_HAS_OPEN_WORK',
    delegations: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        status: 'w_trasie',
        plateNumber: 'WGM5678',
        sideNumber: null,
        departureAt: '2026-11-24T05:00:00.000Z',
      },
    ],
    claims: [
      { id: '22222222-2222-4222-8222-222222222222', nrZgl: 'ZGL/2026/0042', status: 'REKLAMACJA' },
    ],
  };

  it('archive: open work → the lists from `extensions`', () => {
    const err = apiErr({ code: 'CARRIER_HAS_OPEN_WORK', extensions: OPEN_WORK }, 409);
    expect(archiveCarrierErrorKind(err)).toBe('openWork');
    expect(carrierOpenWork(err)).toEqual(OPEN_WORK);
  });

  it('archive: no / unreadable `extensions` → still the open-work step, without lists', () => {
    const bare = apiErr({ detail: 'Nie można zarchiwizować…' }, 409);
    expect(archiveCarrierErrorKind(bare)).toBe('openWork');
    expect(carrierOpenWork(bare)).toBeNull();
    const topOnly = apiErr({ code: 'CARRIER_HAS_OPEN_WORK' }, 409);
    expect(archiveCarrierErrorKind(topOnly)).toBe('openWork');
    expect(carrierOpenWork(topOnly)).toBeNull();
    const broken = apiErr({ extensions: { code: 'CARRIER_HAS_OPEN_WORK', delegations: 'x' } }, 409);
    expect(carrierOpenWork(broken)).toBeNull();
  });

  it('archive: already archived — by `extensions.code` or the top-level code', () => {
    expect(
      archiveCarrierErrorKind(apiErr({ extensions: { code: 'CARRIER_ALREADY_ARCHIVED' } }, 409)),
    ).toBe('alreadyArchived');
    expect(archiveCarrierErrorKind(apiErr({ code: 'CARRIER_ALREADY_ARCHIVED' }, 409))).toBe(
      'alreadyArchived',
    );
  });

  it('archive: anything but a 409 is the toast path', () => {
    for (const status of [403, 404, 422, 500]) {
      expect(archiveCarrierErrorKind(apiErr({ extensions: OPEN_WORK }, status))).toBeNull();
    }
    expect(archiveCarrierErrorKind(new Error('network'))).toBeNull();
  });

  it('restore: 409 CARRIER_NOT_ARCHIVED (or a bare 409) → «nie jest już w archiwum»', () => {
    expect(isCarrierNotArchived(apiErr({ extensions: { code: 'CARRIER_NOT_ARCHIVED' } }, 409))).toBe(true);
    expect(isCarrierNotArchived(apiErr({}, 409))).toBe(true);
    expect(isCarrierNotArchived(apiErr({ extensions: { code: 'SOMETHING_ELSE' } }, 409))).toBe(false);
    expect(isCarrierNotArchived(apiErr({}, 404))).toBe(false);
  });

  it('hard delete: 409 CARRIER_HAS_REFERENCES → the «historia» dialog with the counts', () => {
    const history = { code: 'CARRIER_HAS_REFERENCES', delegations: 4, claims: 2, episodes: 0 };
    const err = apiErr({ code: 'CARRIER_HAS_REFERENCES', extensions: history }, 409);
    expect(isCarrierHistoryError(err)).toBe(true);
    expect(carrierHistory(err)).toEqual(history);
  });

  it('hard delete: a 409 without a code (an older api) is history too, without counts', () => {
    const err = apiErr({ detail: 'Nie można trwale usunąć…' }, 409);
    expect(isCarrierHistoryError(err)).toBe(true);
    expect(carrierHistory(err)).toBeNull();
    expect(
      carrierHistory(apiErr({ extensions: { code: 'CARRIER_HAS_REFERENCES', delegations: -1 } }, 409)),
    ).toBeNull();
    expect(isCarrierHistoryError(apiErr({}, 500))).toBe(false);
  });

  it('create: the login of an archived carrier — by `extensions.code` or the top-level code', () => {
    expect(isCarrierLoginArchived(apiErr({ extensions: { code: 'CARRIER_LOGIN_ARCHIVED' } }, 409))).toBe(
      true,
    );
    expect(isCarrierLoginArchived(apiErr({ code: 'CARRIER_LOGIN_ARCHIVED' }, 409))).toBe(true);
    // A live holder keeps the plain 409 «Login jest już zajęty» — not ours.
    expect(isCarrierLoginArchived(apiErr({ detail: 'Login jest już zajęty' }, 409))).toBe(false);
    expect(isCarrierLoginArchived(apiErr({ extensions: { code: 'CARRIER_LOGIN_ARCHIVED' } }, 422))).toBe(
      false,
    );
  });
});
