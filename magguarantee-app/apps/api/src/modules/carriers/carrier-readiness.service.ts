import { Injectable, NotFoundException } from '@nestjs/common';

import {
  missingCarrierDocuments,
  type CarrierAttentionReason,
  type CarrierMissingDocument,
  type CarrierPendingFleet,
  type CarrierRegistryKind,
} from '@magguarantee/shared';

import {
  CarriersRepository,
  type CarrierApprovedDocument,
  type TripClaimData,
} from './carriers.repository';

/**
 * Computed readiness of a single carrier. SINGLE SOURCE OF TRUTH for the
 * three consumers (opiekun fleet "attention" flags, the hard block on
 * delegation creation, and the carrier-portal eligibility flag).
 *
 *  - `hasVehicle` / `hasTrailer` / `hasDriver` — count of active
 *    (`active:true`, `deletedAt:null`) children > 0 (the existing onboarding
 *    counts mechanism).
 *  - `incompleteFleet` — NOT (vehicle AND trailer AND driver).
 *  - `pendingData` — the carrier's OWN «braki danych» (docs/36 decisions 1,
 *    12; narrowed by docs/37 decision 7, 2026-11-20): its own `pendingFields`,
 *    OR a missing mandatory company document (`missingCarrierDocuments` —
 *    OCP, CEIDG / KRS, kabotaż DE while `cabotageDe`; approved, live files
 *    only, so an upload awaiting approval keeps the block).
 *  - `pendingFleet` — NON-BLOCKING (docs/37 decisions 7, 14): an ACTIVE,
 *    non-soft-deleted vehicle / trailer / driver has a non-empty
 *    `pendingFields` (an inactive or deleted record never counts, docs/36 §7).
 *    Such a record blocks only itself — `DelegationsService.add()` refuses it
 *    with `DELEGATION_RECORD_UNAVAILABLE`; the carrier stays ready.
 *  - `ready` — `!incompleteFleet && !pendingData`.
 *
 * ADR removed (2026-07): the carrier-level ADR document is no longer a
 * concept — ADR lives per-vehicle (flag) and per-driver (świadectwo scan) and
 * never gates delegation creation.
 */
export interface CarrierReadiness {
  hasVehicle: boolean;
  hasTrailer: boolean;
  hasDriver: boolean;
  incompleteFleet: boolean;
  pendingData: boolean;
  pendingFleet: boolean;
  ready: boolean;
}

/**
 * Minimal per-carrier inputs the pure readiness function needs. Both the
 * single-carrier path and the batched list path normalise their rows into
 * this shape ({@link readinessInputsOf}) before deriving the booleans, so the
 * derivation logic lives in exactly one place (`deriveReadiness`).
 */
export interface CarrierReadinessInputs {
  activeVehicles: number;
  activeTrailers: number;
  activeDrivers: number;
  /** The carrier's own «Do uzupełnienia» keys (`Carrier.pendingFields`). */
  pendingFields: readonly string[];
  /** Missing mandatory company documents (docs/36 decision 12). */
  missingDocuments: readonly CarrierMissingDocument[];
  /**
   * Active, live vehicles / trailers / drivers that still hold marks — the
   * non-blocking `pendingFleet` reason only (docs/37 decision 7).
   */
  pendingFleet: CarrierPendingFleet;
}

/**
 * What the carrier row must carry for its OWN «braki danych» — marks and
 * mandatory company documents, the part that can block a wniosek of any trip
 * (docs/36 decisions 10, 16 — documents «departure OR now»). Satisfied by
 * `CarrierRow` and `OpiekunAggregateCarrierRow`.
 */
export interface CarrierOwnDataSource {
  pendingFields: readonly string[];
  registryKind: CarrierRegistryKind | null;
  cabotageDe: boolean;
  /** Approved, live company documents only. */
  approvedDocuments: readonly CarrierApprovedDocument[];
}

/** A carrier row that can be turned into {@link CarrierReadinessInputs}. */
export interface CarrierReadinessSource extends CarrierOwnDataSource {
  counts: { vehicles: number; trailers: number; drivers: number };
  pendingFleet: CarrierPendingFleet;
}

/**
 * Carrier-readiness computation shared by all consumers. The rule is defined
 * ONCE here and reused — never duplicated. Entry points:
 *  - `forCarrier(carrierId)` — single carrier, used by the delegation hard
 *    block and the carrier eligibility flag. One `findById` (its include
 *    carries the active counts, the pending children and the approved
 *    documents in batched nested reads).
 *  - `forCarriers(inputsById)` — derives readiness for a pre-fetched batch
 *    (the opiekun fleet list aggregates the inputs itself to avoid an N+1).
 *  - `claimDataIncomplete(carrierId, trip)` — the wniosek / reklamacja block
 *    (docs/36 decisions 10, 16): the carrier's own braki danych (company
 *    documents «departure OR now») + the marks of THIS trip's vehicle /
 *    trailer / driver. Departure readiness (`forCarrier`) stays «now».
 */
@Injectable()
export class CarrierReadinessService {
  constructor(private readonly carriers: CarriersRepository) {}

  /**
   * Computes readiness for one carrier.
   *
   * @throws NotFoundException when the carrier does not exist (or is
   *   soft-deleted) — callers that only need a boolean should catch or
   *   pre-validate. The delegation flow resolves the carrier first, so this
   *   is defensive.
   */
  async forCarrier(carrierId: string): Promise<CarrierReadiness> {
    const carrier = await this._requireCarrier(carrierId);
    return deriveReadiness(readinessInputsOf(carrier));
  }

  /**
   * Derives readiness for a batch of carriers whose inputs were already
   * fetched by the caller (e.g. the opiekun fleet aggregate). Pure — no DB
   * access — so the LIST consumer can batch its own queries and stay O(1)
   * round-trips. Returns a map keyed by the same ids passed in.
   */
  forCarriers(
    inputsById: Map<string, CarrierReadinessInputs>,
  ): Map<string, CarrierReadiness> {
    const out = new Map<string, CarrierReadiness>();
    for (const [id, inputs] of inputsById) {
      out.set(id, deriveReadiness(inputs));
    }
    return out;
  }

  /**
   * `true` when a wniosek / reklamacja of a trip must be refused with
   * `CARRIER_DATA_INCOMPLETE` (docs/36 decisions 10, 12, 16, §3.1 p. 15) —
   * the rule is {@link claimDataIncompleteOf}: the carrier's own marks, its
   * mandatory company documents «departure OR now», the marks of the trip's
   * vehicle / trailer / driver. `delegationId = null` (a legacy wniosek
   * without an outing) checks the carrier only, documents «now». The carrier
   * is read first; the trip only when the carrier has no marks of its own.
   *
   * @throws NotFoundException when the carrier does not exist.
   */
  async claimDataIncomplete(
    carrierId: string,
    delegationId: string | null,
  ): Promise<boolean> {
    const carrier = await this._requireCarrier(carrierId);
    if (carrier.pendingFields.length > 0) return true;
    const trip =
      delegationId === null ? null : await this.carriers.findTripClaimData(delegationId);
    return claimDataIncompleteOf(carrier, trip);
  }

  private async _requireCarrier(carrierId: string) {
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) {
      throw new NotFoundException('Przewoźnik nie znaleziony');
    }
    return carrier;
  }
}

/**
 * The carrier's missing mandatory company documents — the same calculation as
 * `CarrierDto.missingDocuments` (approved, live files only).
 */
export function missingDocumentsOf(
  src: CarrierOwnDataSource,
): CarrierMissingDocument[] {
  return missingCarrierDocuments({
    registryKind: src.registryKind,
    cabotageDe: src.cabotageDe,
    files: src.approvedDocuments,
  });
}

/**
 * The «braki danych» rule of a wniosek / reklamacja (docs/36 decisions 10,
 * 12, 16) — `true` = refuse with `CARRIER_DATA_INCOMPLETE`:
 *   - a mark on one of the carrier's own fields — judged NOW;
 *   - a mandatory company document (`missingDocumentsOf`) missing NOW, unless
 *     the trip's `w_trasie` snapshot says they were complete at its departure
 *     (`carrierDocsCompleteAtDeparture === true`) — «departure OR now» (user
 *     decision 2026-11-18): a document that was there for the trip keeps the
 *     wniosek allowed, and one uploaded since unblocks it too. `false` /
 *     `null` (no snapshot) leave the «now» answer;
 *   - a mark on the trip's vehicle / trailer / driver — judged NOW.
 * `trip = null` — a legacy wniosek without an outing (or a delegation that is
 * gone): the carrier only, documents «now».
 */
export function claimDataIncompleteOf(
  carrier: CarrierOwnDataSource,
  trip: TripClaimData | null,
): boolean {
  if (carrier.pendingFields.length > 0) return true;
  const documentsOk =
    missingDocumentsOf(carrier).length === 0 || trip?.carrierDocsCompleteAtDeparture === true;
  if (!documentsOk) return true;
  return trip?.pendingRecords === true;
}

/** Normalises a carrier row into the pure readiness inputs. */
export function readinessInputsOf(
  src: CarrierReadinessSource,
): CarrierReadinessInputs {
  return {
    activeVehicles: src.counts.vehicles,
    activeTrailers: src.counts.trailers,
    activeDrivers: src.counts.drivers,
    pendingFields: src.pendingFields,
    missingDocuments: missingDocumentsOf(src),
    pendingFleet: src.pendingFleet,
  };
}

/**
 * Pure derivation of the readiness booleans from the normalised inputs.
 * Defined once — both the single-carrier and batched paths call it so the
 * rule can never drift between consumers.
 */
export function deriveReadiness(
  inputs: CarrierReadinessInputs,
): CarrierReadiness {
  const hasVehicle = inputs.activeVehicles > 0;
  const hasTrailer = inputs.activeTrailers > 0;
  const hasDriver = inputs.activeDrivers > 0;

  const incompleteFleet = !(hasVehicle && hasTrailer && hasDriver);
  // docs/37 decision 7 — only the carrier's OWN marks and documents block it.
  const pendingData =
    inputs.pendingFields.length > 0 || inputs.missingDocuments.length > 0;
  const { vehicles, trailers, drivers } = inputs.pendingFleet;
  const pendingFleet = vehicles + trailers + drivers > 0;

  return {
    hasVehicle,
    hasTrailer,
    hasDriver,
    incompleteFleet,
    pendingData,
    pendingFleet,
    ready: !incompleteFleet && !pendingData,
  };
}

/**
 * Maps a `CarrierReadiness` to the opiekun-facing `attentionReasons` array,
 * in the order `incompleteFleet`, `pendingData`, `pendingFleet`; any of them
 * may stand together. Empty array = nothing for the opiekun to do. A
 * non-empty array does NOT mean «not ready»: `pendingFleet` alone leaves the
 * carrier ready (docs/37 decisions 7, 14 — the «Opieka» counter still counts
 * him). Lives here (next to the rule) so the wire enum and the derivation
 * can't drift. Staff only — the carrier never sees the reasons (docs/36
 * decision 11).
 */
export function readinessToAttentionReasons(
  readiness: CarrierReadiness,
): CarrierAttentionReason[] {
  const reasons: CarrierAttentionReason[] = [];
  if (readiness.incompleteFleet) reasons.push('incompleteFleet');
  if (readiness.pendingData) reasons.push('pendingData');
  if (readiness.pendingFleet) reasons.push('pendingFleet');
  return reasons;
}
