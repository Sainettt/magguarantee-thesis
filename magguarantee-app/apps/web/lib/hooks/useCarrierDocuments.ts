'use client';

// TanStack Query mutations of the «Dokumenty» tab (docs/14 «Carrier
// „Dokumenty” tab» B.5a / B.5b, docs/30 §3 rows 2, 10, 13, 16) that are not
// plain company-document calls (those stay in `useCarriers.ts`):
//
//   - `useUploadCarrierFleetAttachment` — one file into a vehicle / trailer /
//     driver of the carrier, from the tab footer
//     (`POST /carriers/:id/{vehicles|trailers|drivers}/:entityId/attachments`,
//     `carrier_documents.add`);
//   - `useDeleteFleetAttachment` — «Usuń» on a fleet row (the existing
//     `DELETE /<entity>/:id/attachments/:attachmentId`,
//     `carrier_documents.delete` since 2026-11-04 — admin and, since
//     2026-11-12, the carrier's opiekun);
//   - `useUpdateDocumentExpiry` — the inline date edit of a dated row
//     (`PATCH …/attachments/:attachmentId { expiresAt }`, company and driver
//     rows alike: `carrier_documents.edit_expiry`, admin only since
//     2026-11-03). Never a vehicle row (umowa GPS / porozumienie have no date
//     since 2026-11-12) nor a trailer row (certyfikat XL has none since
//     2026-11-23), so the target type has neither member.
//
// Each one refreshes the tab aggregate of the carrier, «Alerty», the
// verification queue + its nav pill (a deleted or re-dated pending file changes
// them), and — for a fleet file — the entity's own lists (their DTOs embed
// `attachments[]` and the derived «scan present» flags). The verification
// decisions (`useDocumentVerification`) reuse the same helper.

import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type { CarrierAttachmentDto } from '@magguarantee/shared';

import {
  updateCarrierAttachmentExpiry,
  uploadCarrierFleetAttachment,
  type CarrierFleetAttachmentDto,
  type CarrierFleetUploadTarget,
} from '@/lib/api/carriers';
import {
  deleteDriverAttachment,
  updateDriverAttachmentExpiry,
} from '@/lib/api/drivers';
import { deleteTrailerAttachment } from '@/lib/api/trailers';
import { deleteVehicleAttachment } from '@/lib/api/vehicles';
import { DOCUMENT_VERIFICATION_KEY } from '@/lib/hooks/documentVerificationKeys';
import { ALERTS_KEY } from '@/lib/hooks/useAlerts';
import {
  CARRIER_ATTACHMENTS_KEY,
  CARRIER_DOCUMENTS_OVERVIEW_KEY,
} from '@/lib/hooks/useCarriers';
import { DRIVERS_KEY } from '@/lib/hooks/useDrivers';
import { MY_FLEET_KEY } from '@/lib/hooks/useMyFleet';
import { TRAILERS_KEY } from '@/lib/hooks/useTrailers';
import { VEHICLES_KEY } from '@/lib/hooks/useVehicles';

/** A fleet entity kind of the tab (the company is `carrier`). */
export type FleetDocumentKind = CarrierFleetUploadTarget['kind'];

const ENTITY_KEY: Record<FleetDocumentKind, readonly string[]> = {
  vehicle: VEHICLES_KEY,
  trailer: TRAILERS_KEY,
  driver: DRIVERS_KEY,
};

/**
 * The read models one file of `carrierId` feeds (see the header). Exported for
 * the verification decisions, which change exactly the same views.
 */
export function invalidateAfterDocumentChange(
  qc: QueryClient,
  carrierId: string,
  kind: FleetDocumentKind | 'carrier',
): void {
  void qc.invalidateQueries({
    queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, carrierId],
  });
  void qc.invalidateQueries({ queryKey: ALERTS_KEY });
  void qc.invalidateQueries({ queryKey: DOCUMENT_VERIFICATION_KEY });
  if (kind === 'carrier') {
    void qc.invalidateQueries({ queryKey: [...CARRIER_ATTACHMENTS_KEY, carrierId] });
    return;
  }
  void qc.invalidateQueries({ queryKey: ENTITY_KEY[kind] });
  void qc.invalidateQueries({ queryKey: MY_FLEET_KEY });
}

// ─── Upload into a fleet entity (B.5b) ───────────────────

export interface UploadCarrierFleetAttachmentVars {
  carrierId: string;
  target: CarrierFleetUploadTarget;
  file: File;
  /** Trailer / driver files only — never sent for a vehicle file (no date). */
  expiresAt?: string | null;
}

export function useUploadCarrierFleetAttachment(
  opts?: UseMutationOptions<
    CarrierFleetAttachmentDto,
    Error,
    UploadCarrierFleetAttachmentVars
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ carrierId, target, file, expiresAt }: UploadCarrierFleetAttachmentVars) =>
      uploadCarrierFleetAttachment(carrierId, target, file, expiresAt),
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      invalidateAfterDocumentChange(qc, vars.carrierId, vars.target.kind);
      opts?.onSuccess?.(...args);
    },
  });
}

// ─── Delete a fleet file (row «Usuń», docs/30 §3 row 16) ──

export interface DeleteFleetAttachmentVars {
  carrierId: string;
  kind: FleetDocumentKind;
  entityId: string;
  attachmentId: string;
}

const DELETE_FLEET: Record<
  FleetDocumentKind,
  (entityId: string, attachmentId: string) => Promise<void>
> = {
  vehicle: deleteVehicleAttachment,
  trailer: deleteTrailerAttachment,
  driver: deleteDriverAttachment,
};

export function useDeleteFleetAttachment(
  opts?: UseMutationOptions<void, Error, DeleteFleetAttachmentVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, entityId, attachmentId }: DeleteFleetAttachmentVars) =>
      DELETE_FLEET[kind](entityId, attachmentId),
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      invalidateAfterDocumentChange(qc, vars.carrierId, vars.kind);
      opts?.onSuccess?.(...args);
    },
  });
}

// ─── Inline expiry edit (B.5a) ────────────────────────────

/**
 * A fleet kind whose files carry a date — the driver (`adr`) alone. Not
 * `vehicle`: umowa GPS / porozumienie have no expiry since 2026-11-12; not
 * `trailer`: certyfikat XL has none since 2026-11-23 (`DOCUMENT_EXPIRY_RULE`
 * = `none` for both).
 */
export type DatedFleetDocumentKind = Exclude<FleetDocumentKind, 'vehicle' | 'trailer'>;

/** Whose file the date belongs to — the company or one dated fleet entity. */
export type DocumentExpiryTarget =
  | { kind: 'carrier' }
  | { kind: DatedFleetDocumentKind; entityId: string };

export interface UpdateDocumentExpiryVars {
  carrierId: string;
  target: DocumentExpiryTarget;
  attachmentId: string;
  /** `YYYY-MM-DD`, or `null` to clear (only an optional-rule category). */
  expiresAt: string | null;
}

type AnyAttachmentDto = CarrierAttachmentDto | CarrierFleetAttachmentDto;

function updateExpiry({
  carrierId,
  target,
  attachmentId,
  expiresAt,
}: UpdateDocumentExpiryVars): Promise<AnyAttachmentDto> {
  switch (target.kind) {
    case 'carrier':
      return updateCarrierAttachmentExpiry(carrierId, attachmentId, expiresAt);
    case 'driver':
      return updateDriverAttachmentExpiry(target.entityId, attachmentId, expiresAt);
  }
}

export function useUpdateDocumentExpiry(
  opts?: UseMutationOptions<AnyAttachmentDto, Error, UpdateDocumentExpiryVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: updateExpiry,
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      invalidateAfterDocumentChange(qc, vars.carrierId, vars.target.kind);
      opts?.onSuccess?.(...args);
    },
  });
}
