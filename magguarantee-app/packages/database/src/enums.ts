// Domain enum re-exports.
//
// Phase 1 shipped only `Role` (auth slice). Phase 2 adds the rest of the
// domain enums alongside the Carrier/Vehicle/Claim/Delegation/Trailer models.
// See docs/12-database-schema.md.

export {
  CarrierAttachmentCategory,
  CarrierRegistryKind, // docs/30, docs/40 — CEIDG / KRS / foreign company-registry document kind
  ClaimStatus,
  DelegationCancelReason, // docs/33 — manual / auto_stale (Delegation.cancelReason)
  DelegationStatus,
  DocumentExpiryStage, // docs/30 — expiry-cron dedup stage on attachment files
  DocumentStatus, // docs/30 — verification state of an attachment file
  DriverAttachmentCategory,
  DriverLanguage,
  DriverNationality,
  EuroNorm,
  PlannerAssignmentSource, // docs/29 — planista history row origin
  PlannerTransferStatus, // docs/29 — vehicle planner transfer request lifecycle
  Role,
  TrailerAttachmentCategory,
  VehicleAttachmentCategory,
  VehicleDayState,
  VehicleStatusSource,
  VehicleType,
  WasteCountry,
} from './generated';
