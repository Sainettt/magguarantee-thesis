import type { AuditTargetType, DocumentKind } from '@magguarantee/shared';

/**
 * The attachment model behind each `:kind` — the `targetType` of the
 * `approveDocument` / `rejectDocument` audit rows and of the rejection mail's
 * delivery log (PascalCase Prisma model names, `AUDIT_TARGET_TYPES`).
 */
export const DOCUMENT_ATTACHMENT_MODEL: Readonly<Record<DocumentKind, AuditTargetType>> = {
  carrier: 'CarrierAttachment',
  vehicle: 'VehicleAttachment',
  trailer: 'TrailerAttachment',
  driver: 'DriverAttachment',
};

/** The carrier «Dokumenty» page — the rejection mail's CTA target (docs/22 §7). */
export const CARRIER_DOCUMENTS_PATH = '/carrier/dokumenty';

/** Default `APP_URL` when the config service is absent (unit tests). */
export const DEFAULT_APP_URL = 'http://localhost:3000';
