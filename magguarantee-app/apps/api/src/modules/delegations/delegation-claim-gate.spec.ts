// docs/33 §4.5–4.8 — the wniosek gates of a finished wyjazd, in order
// porozumienie → GPS → 48 h; one source for the claims seam (422) and the
// carrier picker (`claimIneligibleReason`). Porozumienie = the `w_trasie`
// snapshot, strict like GPS; a trip without one falls back to «now» (user
// decision 2026-11-18).

import {
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  DelegationClaimIneligibleReasonSchema,
  VEHICLE_NOT_GUARANTEED,
  type AgreementScanLike,
} from '@magguarantee/shared';

import {
  CLAIM_GATE_MESSAGES,
  claimIneligibleReasonOf,
  firstFailingClaimGate,
  isVehicleMiniOnAgreement,
  type DelegationClaimGateInput,
} from './delegation-claim-gate';

function scan(overrides: Partial<AgreementScanLike> = {}): AgreementScanLike {
  return { category: 'agreement', status: 'approved', expiresAt: null, deletedAt: null, ...overrides };
}

describe('firstFailingClaimGate — order porozumienie → GPS → 48 h', () => {
  const pass: DelegationClaimGateInput = {
    agreementEffectiveAtDeparture: true,
    agreementEffectiveNow: true,
    gpsDeviceNumberAtDeparture: 'GPS-1',
    lateNotice: false,
  };

  it('all three pass → null', () => {
    expect(firstFailingClaimGate(pass)).toBeNull();
  });

  it.each<[string, Partial<DelegationClaimGateInput>, string]>([
    ['no porozumienie at departure', { agreementEffectiveAtDeparture: false }, VEHICLE_NOT_GUARANTEED],
    ['no GPS at departure', { gpsDeviceNumberAtDeparture: null }, DELEGATION_NO_GPS_AT_DEPARTURE],
    ['late notice', { lateNotice: true }, DELEGATION_LATE_NOTICE],
  ])('only %s fails → its code', (_label, override, code) => {
    expect(firstFailingClaimGate({ ...pass, ...override })).toBe(code);
  });

  it('all three fail → porozumienie wins', () => {
    expect(
      firstFailingClaimGate({
        agreementEffectiveAtDeparture: false,
        agreementEffectiveNow: false,
        gpsDeviceNumberAtDeparture: null,
        lateNotice: true,
      }),
    ).toBe(VEHICLE_NOT_GUARANTEED);
  });

  it('GPS and 48 h fail → GPS wins', () => {
    expect(firstFailingClaimGate({ ...pass, gpsDeviceNumberAtDeparture: null, lateNotice: true })).toBe(
      DELEGATION_NO_GPS_AT_DEPARTURE,
    );
  });

  it('every code it can return is a wire reason with a message', () => {
    for (const code of DelegationClaimIneligibleReasonSchema.options) {
      expect(CLAIM_GATE_MESSAGES[code]).toEqual(expect.any(String));
      expect(CLAIM_GATE_MESSAGES[code].length).toBeGreaterThan(10);
    }
  });
});

describe('firstFailingClaimGate — porozumienie: the departure snapshot, strict (decision 2026-11-18)', () => {
  const base = { gpsDeviceNumberAtDeparture: 'GPS-1', lateNotice: false } as const;

  it.each<[string, boolean | null, boolean, string | null]>([
    // The user's example: approved scan at departure, deleted (or flag off) since.
    ['on porozumienie at departure, gone now → passes', true, false, null],
    ['on porozumienie at departure and now → passes', true, true, null],
    // Strict, like GPS: uploading / approving after the departure does not help.
    ['missing at departure, on porozumienie now → VEHICLE_NOT_GUARANTEED', false, true, VEHICLE_NOT_GUARANTEED],
    ['missing at departure and now → VEHICLE_NOT_GUARANTEED', false, false, VEHICLE_NOT_GUARANTEED],
    // A trip without a snapshot (pre-release, backfill unknown) → «now».
    ['no snapshot, on porozumienie now → passes', null, true, null],
    ['no snapshot, not on porozumienie now → VEHICLE_NOT_GUARANTEED', null, false, VEHICLE_NOT_GUARANTEED],
  ])('%s', (_label, atDeparture, now, expected) => {
    expect(
      firstFailingClaimGate({
        ...base,
        agreementEffectiveAtDeparture: atDeparture,
        agreementEffectiveNow: now,
      }),
    ).toBe(expected);
  });

  it('the snapshot passes, the next gates still answer (GPS, then 48 h)', () => {
    const passed = { agreementEffectiveAtDeparture: true, agreementEffectiveNow: false };
    expect(firstFailingClaimGate({ ...passed, gpsDeviceNumberAtDeparture: null, lateNotice: true })).toBe(
      DELEGATION_NO_GPS_AT_DEPARTURE,
    );
    expect(firstFailingClaimGate({ ...passed, gpsDeviceNumberAtDeparture: 'GPS-1', lateNotice: true })).toBe(
      DELEGATION_LATE_NOTICE,
    );
  });
});

describe('isVehicleMiniOnAgreement — shared isAgreementEffective (decision 9)', () => {
  it.each<[string, boolean | null, AgreementScanLike[], boolean]>([
    ['flag + approved scan', true, [scan()], true],
    ['flag + EXPIRED approved scan (still counts)', true, [scan({ expiresAt: '2020-01-01' })], true],
    ['flag + pending scan', true, [scan({ status: 'pending' })], false],
    ['flag + rejected scan', true, [scan({ status: 'rejected' })], false],
    ['flag + deleted approved scan', true, [scan({ deletedAt: new Date('2026-11-01T10:00:00Z') })], false],
    ['flag, no scan', true, [], false],
    ['flag false + approved scan', false, [scan()], false],
    ['flag null + approved scan', null, [scan()], false],
  ])('%s → %s', (_label, agreement, agreementScans, expected) => {
    expect(isVehicleMiniOnAgreement({ agreement, agreementScans })).toBe(expected);
  });

  it('no vehicle → not on agreement', () => {
    expect(isVehicleMiniOnAgreement(null)).toBe(false);
  });
});

describe('claimIneligibleReasonOf — a delegation row', () => {
  const vehicle = { agreement: true, agreementScans: [scan()] };
  const scanDeleted = {
    agreement: true,
    agreementScans: [scan({ deletedAt: new Date('2026-11-17T10:00:00Z') })],
  };
  const row = {
    vehicle,
    agreementEffectiveAtDeparture: true as boolean | null,
    gpsDeviceNumberAtDeparture: 'GPS-1' as string | null,
    lateNotice: false,
  };

  it('on porozumienie at departure, GPS snapshot, in time → null', () => {
    expect(claimIneligibleReasonOf(row)).toBeNull();
  });

  it('on porozumienie at departure, the scan deleted since → still null (the snapshot wins)', () => {
    expect(claimIneligibleReasonOf({ ...row, vehicle: scanDeleted })).toBeNull();
    expect(claimIneligibleReasonOf({ ...row, vehicle: null })).toBeNull();
  });

  it('NOT on porozumienie at departure → VEHICLE_NOT_GUARANTEED even though guaranteed now', () => {
    expect(claimIneligibleReasonOf({ ...row, agreementEffectiveAtDeparture: false })).toBe(
      VEHICLE_NOT_GUARANTEED,
    );
  });

  describe('a trip without a snapshot (null) → the vehicle mini now', () => {
    const legacy = { ...row, agreementEffectiveAtDeparture: null };

    it('guaranteed now → null', () => {
      expect(claimIneligibleReasonOf(legacy)).toBeNull();
    });

    it('flag without an approved scan → VEHICLE_NOT_GUARANTEED even with GPS and in time', () => {
      expect(
        claimIneligibleReasonOf({
          ...legacy,
          vehicle: { agreement: true, agreementScans: [scan({ status: 'pending' })] },
        }),
      ).toBe(VEHICLE_NOT_GUARANTEED);
    });

    it('missing vehicle mini → VEHICLE_NOT_GUARANTEED', () => {
      expect(claimIneligibleReasonOf({ ...legacy, vehicle: null })).toBe(VEHICLE_NOT_GUARANTEED);
    });
  });

  it('no GPS snapshot → DELEGATION_NO_GPS_AT_DEPARTURE; late only → DELEGATION_LATE_NOTICE', () => {
    expect(
      claimIneligibleReasonOf({ ...row, gpsDeviceNumberAtDeparture: null, lateNotice: true }),
    ).toBe(DELEGATION_NO_GPS_AT_DEPARTURE);
    expect(claimIneligibleReasonOf({ ...row, lateNotice: true })).toBe(DELEGATION_LATE_NOTICE);
  });
});
