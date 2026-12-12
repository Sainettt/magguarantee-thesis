// The wniosek gates of a finished wyjazd (docs/33 §4.5–4.8) — ONE place for
// their order, shared by:
//   - `ClaimsService._resolveDelegationContext` (preview + submit) — throws the
//     422 of the first failing gate;
//   - `DelegationsService.list` with `?claimable=true` (carrier picker) — puts
//     the same code on the item as `claimIneligibleReason`, so the web shows
//     the wyjazd disabled in «Bez gwarancji» without re-deriving rules
//     (docs/14 §22.5);
//   - `DelegationsService.list` for the carrier without the flag (docs/42
//     stage 2, docs/14 §27.6) — the same field on every `zjechal` wyjazd with
//     no wniosek yet (the «Złóż wniosek» / «Nie można złożyć wniosku» cell).
//
// Order (docs/33 §4.8): porozumienie → GPS → 48 h. All three read data the api
// already holds, and all three are fixed by the trip itself:
//   - porozumienie = the `w_trasie` snapshot `agreementEffectiveAtDeparture`
//     (decision 9 as amended by the user decision of 2026-11-18): STRICT, like
//     GPS — a porozumienie added after the departure does not help, one
//     deleted after it does not hurt. Only a trip WITHOUT a snapshot (`null`:
//     departed before 2026-11-18 and the backfill could not tell) falls back
//     to «na porozumieniu» NOW (shared `isAgreementEffective`: flag + approved
//     live scan);
//   - GPS = the `w_trasie` snapshot ONLY (`gpsDeviceNumberAtDeparture`; never
//     `isGpsEffective` — decisions 11, 24);
//   - 48 h = the creation snapshot `lateNotice` (decision 21).
//
// Pure TypeScript, no IO.

import {
  DELEGATION_LATE_NOTICE,
  DELEGATION_NO_GPS_AT_DEPARTURE,
  isAgreementEffective,
  VEHICLE_NOT_GUARANTEED,
  type AgreementScanLike,
  type DelegationClaimIneligibleReason,
} from '@magguarantee/shared';

/** What the three gates read. */
export interface DelegationClaimGateInput {
  /**
   * `Delegation.agreementEffectiveAtDeparture` — the `w_trasie` snapshot of
   * «na porozumieniu»; `null` = no snapshot (a pre-2026-11-18 trip the
   * backfill could not judge).
   */
  agreementEffectiveAtDeparture: boolean | null;
  /**
   * The vehicle is «na porozumieniu» now (`isAgreementEffective`) — consulted
   * ONLY when `agreementEffectiveAtDeparture` is `null`.
   */
  agreementEffectiveNow: boolean;
  /** `Delegation.gpsDeviceNumberAtDeparture` — the `w_trasie` snapshot. */
  gpsDeviceNumberAtDeparture: string | null;
  /** `Delegation.lateNotice` — the creation snapshot. */
  lateNotice: boolean;
}

/**
 * The first failing gate's code in the docs/33 §4.8 order, or `null` when the
 * wyjazd passes all three (the remaining rules — `zjechal`, deadline, period —
 * are the claims service's own).
 */
export function firstFailingClaimGate(
  input: DelegationClaimGateInput,
): DelegationClaimIneligibleReason | null {
  const onAgreement = input.agreementEffectiveAtDeparture ?? input.agreementEffectiveNow;
  if (!onAgreement) return VEHICLE_NOT_GUARANTEED;
  if (input.gpsDeviceNumberAtDeparture === null) return DELEGATION_NO_GPS_AT_DEPARTURE;
  if (input.lateNotice) return DELEGATION_LATE_NOTICE;
  return null;
}

/**
 * «Na porozumieniu» NOW from the delegation row's vehicle mini (flag + its
 * live porozumienie scans). A missing vehicle is not guaranteed.
 */
export function isVehicleMiniOnAgreement(
  vehicle: { agreement: boolean | null; agreementScans: readonly AgreementScanLike[] } | null,
): boolean {
  if (vehicle === null) return false;
  return isAgreementEffective({
    agreement: vehicle.agreement,
    attachments: vehicle.agreementScans,
  });
}

/**
 * The first failing gate of a delegation row (its snapshots + the vehicle
 * mini with the flag and live scans for a trip without a porozumienie
 * snapshot) — the carrier list's `claimIneligibleReason`.
 */
export function claimIneligibleReasonOf(row: {
  vehicle: { agreement: boolean | null; agreementScans: readonly AgreementScanLike[] } | null;
  agreementEffectiveAtDeparture: boolean | null;
  gpsDeviceNumberAtDeparture: string | null;
  lateNotice: boolean;
}): DelegationClaimIneligibleReason | null {
  return firstFailingClaimGate({
    agreementEffectiveAtDeparture: row.agreementEffectiveAtDeparture,
    agreementEffectiveNow: isVehicleMiniOnAgreement(row.vehicle),
    gpsDeviceNumberAtDeparture: row.gpsDeviceNumberAtDeparture,
    lateNotice: row.lateNotice,
  });
}

/**
 * The 422 message of each gate (Polish, carrier-facing; the web renders its own
 * texts by `extensions.code` — docs/14 §22.5). `VEHICLE_NOT_GUARANTEED` is
 * judged at departure like GPS (docs/33 decision 9, docs/36 decision 16).
 */
export const CLAIM_GATE_MESSAGES: Readonly<Record<DelegationClaimIneligibleReason, string>> =
  Object.freeze({
    [VEHICLE_NOT_GUARANTEED]:
      'W chwili wyjazdu ciągnik nie był na porozumieniu — wyjazd nie jest objęty gwarancją.',
    [DELEGATION_NO_GPS_AT_DEPARTURE]:
      'W chwili wyjazdu w ciągniku nie było urządzenia GPS — wyjazd nie jest objęty gwarancją.',
    [DELEGATION_LATE_NOTICE]:
      'Wyjazd zgłoszono zbyt późno przed jego rozpoczęciem — wyjazd nie jest objęty gwarancją.',
  });
