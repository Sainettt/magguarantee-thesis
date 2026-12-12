'use client';

// TanStack Query hooks for /carriers. List queries key by filters; mutations
// invalidate the entire `['carriers']` namespace so list + detail re-fetch.

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CarrierAttachmentCategory,
  CarrierAttachmentDto,
  CarrierDocumentsOverviewDto,
  CarrierDto,
  CarrierFilters,
  CarrierWithTemporaryPasswordDto,
  CreateCarrierDto,
  UpdateCarrierDto,
} from '@magguarantee/shared';

import {
  createCarrier,
  deleteCarrierAttachment,
  getCarrier,
  getCarrierDocumentsOverview,
  listCarrierAttachments,
  listCarriers,
  resetCarrierPassword,
  updateCarrier,
  uploadCarrierAttachment,
  type CarrierFormFiles,
} from '@/lib/api/carriers';
import { DOCUMENT_VERIFICATION_KEY } from '@/lib/hooks/documentVerificationKeys';
import { ALERTS_KEY } from '@/lib/hooks/useAlerts';
import { OPIEKUN_KEY } from '@/lib/hooks/useOpiekunFleet';

export const CARRIERS_KEY = ['carriers'] as const;
/** Query namespace for a carrier's company documents (attachments). */
export const CARRIER_ATTACHMENTS_KEY = ['carrier-attachments'] as const;
/**
 * Query namespace for the opiekun "Dokumenty" tab aggregate
 * (`GET /carriers/:id/documents/overview`). Keyed by carrierId. Kept separate
 * from `CARRIER_ATTACHMENTS_KEY` so a company-doc upload/delete can invalidate
 * BOTH the flat list and the fleet-wide overview.
 */
export const CARRIER_DOCUMENTS_OVERVIEW_KEY = [
  'carrier-documents-overview',
] as const;

export function useCarriers(
  filters: CarrierFilters = { limit: 50 },
  opts?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: [...CARRIERS_KEY, 'list', filters],
    queryFn: () => listCarriers(filters),
    enabled: opts?.enabled ?? true,
  });
}

/** `GET /carriers/:id` — one carrier, live or (docs/39) archived. */
export function carrierDetailKey(id: string | null | undefined) {
  return [...CARRIERS_KEY, 'detail', id] as const;
}

export function useCarrier(id: string | null | undefined) {
  return useQuery({
    queryKey: carrierDetailKey(id),
    queryFn: () => getCarrier(id as string),
    enabled: Boolean(id),
  });
}

/**
 * Awaitable refresh of ONE carrier after a change made through another
 * resource (a fleet create, a document upload — docs/14 §19.9.1 п. 4): the
 * active carrier lists refetch — a refetch the mutation's own invalidation
 * already started is joined, not restarted (`cancelRefetch: false`) — and the
 * carrier's detail entry is fetched fresh, in case the change took it out of a
 * filtered list. Settles (never rejects) once both are back, so the caller can
 * reopen the carrier card on fresh data.
 */
export async function refreshCarrier(qc: QueryClient, id: string): Promise<void> {
  await Promise.allSettled([
    qc.invalidateQueries({ queryKey: [...CARRIERS_KEY, 'list'] }, { cancelRefetch: false }),
    qc.fetchQuery({ queryKey: carrierDetailKey(id), queryFn: () => getCarrier(id), staleTime: 0 }),
  ]);
}

/**
 * Create payload — the validated scalar DTO plus the form's document files
 * (`POST /carriers` is `multipart/form-data`, docs/14 §19.2).
 */
export interface CreateCarrierVars {
  body: CreateCarrierDto;
  files?: CarrierFormFiles;
}

/** Update payload — id, scalar patch and the (optional) document files. */
export interface UpdateCarrierVars {
  id: string;
  body: UpdateCarrierDto;
  files?: CarrierFormFiles;
}

export function useCreateCarrier(
  opts?: UseMutationOptions<
    CarrierWithTemporaryPasswordDto,
    Error,
    CreateCarrierVars
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, files }: CreateCarrierVars) => createCarrier(body, files),
    ...opts,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // The new carrier's OCP (and kabotaż insurance) are dated files — they
      // may already sit in the «Alerty» window.
      qc.invalidateQueries({ queryKey: ALERTS_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export function useUpdateCarrier(
  opts?: UseMutationOptions<CarrierDto, Error, UpdateCarrierVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body, files }: UpdateCarrierVars) =>
      updateCarrier(id, body, files),
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      // New form files, a registry switch (the other kind's files go) and the
      // kabotaż flag all change the «Dokumenty» tab and the alerts.
      qc.invalidateQueries({ queryKey: [...CARRIER_ATTACHMENTS_KEY, vars.id] });
      qc.invalidateQueries({
        queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, vars.id],
      });
      qc.invalidateQueries({ queryKey: ALERTS_KEY });
      // A registry switch soft-deletes the other kind's files — pending ones
      // leave the verification queue (and its nav pill).
      qc.invalidateQueries({ queryKey: DOCUMENT_VERIFICATION_KEY });
      // docs/36 — a save may clear «Do uzupełnienia» marks (and a registry
      // file a missing document): «Braki danych» in «Opieka» follows. The live
      // `carrier` topic covers other tabs; the author tab skips its own echo.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

/**
 * Admin/opiekun carrier password reset. No cache invalidation: the reset
 * changes no field the list renders — the caller shows the returned one-time
 * password in a result dialog instead.
 */
export function useResetCarrierPassword(
  opts?: UseMutationOptions<CarrierWithTemporaryPasswordDto, Error, string>,
) {
  return useMutation({
    mutationFn: resetCarrierPassword,
    ...opts,
  });
}

// The carrier's lifecycle — «Archiwizuj», «Przywróć», «Usuń trwale» (docs/39)
// — lives in `useCarrierArchive.ts`: its invalidation spans the fleet, users,
// claims and wyjazdy, whose key modules import this one.

// ─── Carrier attachments (company documents) ─────────────

/** Lists a carrier's company documents. Enabled only when `id` is set. */
export function useCarrierAttachments(id: string | null | undefined) {
  return useQuery<CarrierAttachmentDto[]>({
    queryKey: [...CARRIER_ATTACHMENTS_KEY, id],
    queryFn: () => listCarrierAttachments(id as string),
    enabled: Boolean(id),
  });
}

/**
 * Fleet-wide document overview for the opiekun "Dokumenty" tab — company docs +
 * per-vehicle / trailer / driver files, grouped by owning entity, in one call.
 * Enabled only when `id` is set.
 */
export function useCarrierDocumentsOverview(id: string | null | undefined) {
  return useQuery<CarrierDocumentsOverviewDto>({
    queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, id],
    queryFn: () => getCarrierDocumentsOverview(id as string),
    enabled: Boolean(id),
  });
}

export interface UploadCarrierAttachmentVars {
  carrierId: string;
  category: CarrierAttachmentCategory;
  file: File;
  /** `YYYY-MM-DD`; omitted / `null` for CEIDG / KRS and an undated «Inne». */
  expiresAt?: string | null;
}

/** Uploads one company document, then refetches the carrier's document list. */
export function useUploadCarrierAttachment(
  opts?: UseMutationOptions<
    CarrierAttachmentDto,
    Error,
    UploadCarrierAttachmentVars
  >,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      carrierId,
      category,
      file,
      expiresAt,
    }: UploadCarrierAttachmentVars) =>
      uploadCarrierAttachment(carrierId, category, file, expiresAt),
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      qc.invalidateQueries({
        queryKey: [...CARRIER_ATTACHMENTS_KEY, vars.carrierId],
      });
      // The company-doc set also drives the opiekun "Dokumenty" tab aggregate —
      // invalidate the fleet-wide overview so a freshly uploaded file shows up
      // in its type-card count and Sheet list.
      qc.invalidateQueries({
        queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, vars.carrierId],
      });
      // A staff upload is approved at once: it may close a «Brakujące
      // dokumenty» item (`CarrierDto.missingDocuments`) and enter «Alerty».
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      qc.invalidateQueries({ queryKey: ALERTS_KEY });
      // The carrier's active-vehicle/trailer/driver count feeds the opiekun
      // readiness view (incompleteFleet) — invalidate so the per-carrier
      // attention exclamation stays fresh.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

export interface DeleteCarrierAttachmentVars {
  carrierId: string;
  attachmentId: string;
}

/** Deletes one company document, then refetches the carrier's document list. */
export function useDeleteCarrierAttachment(
  opts?: UseMutationOptions<void, Error, DeleteCarrierAttachmentVars>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ carrierId, attachmentId }: DeleteCarrierAttachmentVars) =>
      deleteCarrierAttachment(carrierId, attachmentId),
    ...opts,
    onSuccess: (...args) => {
      const [, vars] = args;
      qc.invalidateQueries({
        queryKey: [...CARRIER_ATTACHMENTS_KEY, vars.carrierId],
      });
      // Keep the opiekun "Dokumenty" tab aggregate in sync after a company-doc
      // delete (the file must vanish from its type-card count and Sheet list).
      qc.invalidateQueries({
        queryKey: [...CARRIER_DOCUMENTS_OVERVIEW_KEY, vars.carrierId],
      });
      // Deleting the only approved OCP / registry file reopens a «Brakujące
      // dokumenty» item; a deleted effective file changes «Alerty»; a deleted
      // pending file leaves the verification queue.
      qc.invalidateQueries({ queryKey: CARRIERS_KEY });
      qc.invalidateQueries({ queryKey: ALERTS_KEY });
      qc.invalidateQueries({ queryKey: DOCUMENT_VERIFICATION_KEY });
      // The carrier's fleet-count-driven readiness view (incompleteFleet) —
      // invalidate so the per-carrier attention exclamation stays fresh.
      qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}
