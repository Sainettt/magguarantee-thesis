import {
  businessDateIso,
  formatVehicleLabel,
  type DocumentVerificationCarrier,
  type DocumentVerificationItem,
} from '@magguarantee/shared';

import { documentLifecycleToDto } from '../../common/attachments';
import {
  DOCUMENT_ENTITY_LABELS,
  documentTypeLabel,
  plDateFromIso,
} from '../mail/templates/_document-labels';
import type { DocumentRejectedCarrierProps } from '../mail/templates/document-rejected-carrier';
import type {
  DocumentVerificationRow,
  VerificationCarrierRef,
} from './document-verification.repository';

/**
 * The carrier label of the queue — the same precedence the alerts use (the
 * carrier user's name, else the company); the login is its own field, so it
 * is not folded in here (the web renders `name ?? login`).
 */
export function carrierLabel(carrier: VerificationCarrierRef): DocumentVerificationCarrier {
  return {
    id: carrier.id,
    name: carrier.userName ?? carrier.company ?? null,
    login: carrier.login,
  };
}

/** Queue order: oldest upload first, then attachment id (docs/14 §19.4 C.5). */
export function compareQueueOrder(
  a: Pick<DocumentVerificationRow, 'createdAt' | 'id'>,
  b: Pick<DocumentVerificationRow, 'createdAt' | 'id'>,
): number {
  const byTime = a.createdAt.getTime() - b.createdAt.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A repository row → the wire item (`DocumentVerificationItemSchema`). */
export function toVerificationItem(
  row: DocumentVerificationRow,
  now: Date = new Date(),
): DocumentVerificationItem {
  const base = {
    attachmentId: row.id,
    fileName: row.fileName,
    size: row.size,
    mimeType: row.mimeType,
    uploadedAt: row.createdAt.toISOString(),
    carrier: carrierLabel(row.carrier),
    ...documentLifecycleToDto(row, now),
  };
  switch (row.kind) {
    case 'carrier':
      return { ...base, kind: 'carrier', category: row.category, entity: row.entity };
    case 'vehicle':
      return { ...base, kind: 'vehicle', category: row.category, entity: row.entity };
    case 'trailer':
      return { ...base, kind: 'trailer', category: row.category, entity: row.entity };
    case 'driver':
      return { ...base, kind: 'driver', category: row.category, entity: row.entity };
  }
}

/** The document type label of a row («Umowa GPS», «Ubezpieczenie/OCP», …). */
export function rowTypeLabel(row: DocumentVerificationRow): string {
  switch (row.kind) {
    case 'carrier':
      return documentTypeLabel('carrier', row.category);
    case 'vehicle':
      return documentTypeLabel('vehicle', row.category);
    case 'trailer':
      return documentTypeLabel('trailer', row.category);
    case 'driver':
      return documentTypeLabel('driver', row.category);
  }
}

/**
 * The «Ciągnik / Naczepa / Kierowca» row of the mail: a tractor by
 * `formatVehicleLabel` («WX 11113 · 117», the plate alone without a side
 * number — docs/32 / docs/22 §7.2, plate first since 2026-11-19), a trailer by
 * plate, a driver by full name.
 */
function entityRow(row: DocumentVerificationRow): { label: string; value: string } | null {
  switch (row.entity.kind) {
    case 'company':
      return null;
    case 'vehicle':
      return {
        label: DOCUMENT_ENTITY_LABELS.vehicle,
        value: formatVehicleLabel({
          plateNumber: row.entity.registration,
          sideNumber: row.entity.sideNumber,
        }),
      };
    case 'trailer':
      return { label: DOCUMENT_ENTITY_LABELS.trailer, value: row.entity.registration };
    case 'driver':
      return { label: DOCUMENT_ENTITY_LABELS.driver, value: row.entity.fullName };
  }
}

/**
 * Props of the `document-rejected-carrier` mail for a just-rejected row.
 * Dates are `dd.MM.yyyy`: the expiry is a date-only column, the upload day is
 * the Europe/Warsaw calendar day of `createdAt`.
 */
export function rejectedMailProps(
  row: DocumentVerificationRow,
  reason: string,
  uploadUrl: string | null,
): DocumentRejectedCarrierProps {
  return {
    documentLabel: rowTypeLabel(row),
    entity: entityRow(row),
    fileName: row.fileName,
    expiresAt: row.expiresAt ? plDateFromIso(row.expiresAt.toISOString()) : null,
    uploadedAt: plDateFromIso(businessDateIso(row.createdAt)),
    reason,
    uploadUrl,
  };
}
