/**
 * Audit actions of the carrier archive (docs/39 §4.3) and of «Usuń trwale»
 * (§4.1). Written by the
 * `@Audit` decorators of `CarriersController` and read back by
 * `CarriersRepository.findArchiveRecords` («kto i kiedy zarchiwizował»).
 */
export const CARRIER_AUDIT_ACTIONS = {
  /** `POST /carriers/:id/archive`; `metadata.reason` = the optional reason. */
  archive: 'archiveCarrier',
  /** `POST /carriers/:id/restore`. */
  restore: 'restoreCarrier',
  /**
   * `DELETE /carriers/:id` — until stage 4 of docs/39 the same archive under
   * its old action name; a carrier soft-deleted through it before docs/39 is
   * in the archive too, so its row also answers «who archived it».
   */
  legacyDelete: 'deleteCarrier',
  /**
   * `DELETE /carriers/:id/hard` — «Usuń trwale» (docs/39 §4.1);
   * `metadata` = `reason`, `deletedFleet`, `releasedGpsDevices`,
   * `deletedFiles`.
   */
  hardDelete: 'hardDeleteCarrier',
} as const;

/**
 * Transaction timeout of «Usuń trwale» (docs/39 §4.1). Prisma's default 5 s is
 * tight for an imported carrier with a big fleet: the cascades take every
 * attachment and daily-km row (the Frame import writes one per vehicle per
 * day), and the GPS release is one UPDATE per device.
 */
export const CARRIER_HARD_DELETE_TX_TIMEOUT_MS = 30_000;

/** The actions whose newest row tells who archived a carrier and why. */
export const CARRIER_ARCHIVING_AUDIT_ACTIONS: readonly string[] = [
  CARRIER_AUDIT_ACTIONS.archive,
  CARRIER_AUDIT_ACTIONS.legacyDelete,
];

/** `audit_log.targetType` of every carrier row. */
export const CARRIER_AUDIT_TARGET_TYPE = 'Carrier';
