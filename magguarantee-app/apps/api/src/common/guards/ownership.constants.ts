/**
 * Reflector metadata keys for the ownership guards.
 *
 * Kept side-by-side so the guards in this folder share a single source of
 * truth and feature modules importing the decorators don't need to peek at
 * implementation files.
 */
export const OPIEKUN_OWNERSHIP_KEY = 'opiekunOwnership';
export const CARRIER_OWNERSHIP_KEY = 'carrierOwnership';

/**
 * Where on the incoming request to find the identifier of the resource
 * being accessed.
 *
 * Examples:
 *   `{ source: 'param', name: 'id', as: 'carrierId' }`
 *     → req.params.id is the carrier UUID
 *   `{ source: 'param', name: 'id', as: 'vehicleId' }`
 *     → req.params.id is the vehicle UUID; CarrierOwnershipGuard loads the
 *       vehicle and checks `vehicle.carrierId`
 *   `{ source: 'body', name: 'carrierId', as: 'carrierId' }`
 *     → POST body's `carrierId` field
 */
export type OwnershipSource = 'param' | 'body' | 'query';

export interface OwnershipMeta {
  source: OwnershipSource;
  /** Name of the field on req.params / req.body / req.query. */
  name: string;
  /**
   * The semantic kind of identifier — what entity it points at. Determines
   * which Prisma model the guard will look up.
   */
  as:
    | 'carrierId'
    | 'vehicleId'
    | 'driverId'
    | 'trailerId'
    | 'claimId'
    | 'claimNrZgl'
    | 'delegationId';
  /**
   * docs/39 §4.6 — the route serves ARCHIVED carriers too (`Carrier.deletedAt`
   * set): the opiekun check then resolves a soft-deleted carrier as well, so
   * his own archived carrier passes and another opiekun's still gets 403.
   * Without it (the default) an archived carrier is a 404. Only meaningful
   * with `as: 'carrierId'` on `@OpiekunOwns`; recorded in
   * `endpoint-ownership.snapshot.json` when set.
   */
  includeArchived?: boolean;
}

/** Options of `@OpiekunOwns` beyond the id location. */
export interface OwnershipOptions {
  /** See {@link OwnershipMeta.includeArchived}. */
  includeArchived?: boolean;
}
