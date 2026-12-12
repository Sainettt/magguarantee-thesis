// Typed API wrappers for the document verification queue (docs/13 «Document
// verification», docs/14 §19.4 «Weryfikacja dokumentów»):
//
//   GET  /document-verification?carrierId=&kind=            — every pending file, oldest first
//   GET  /document-verification/count                       — `{ pending }` (nav pill)
//   GET  /document-verification/:kind/:attachmentId/download — the bytes (any live status)
//   POST /document-verification/:kind/:attachmentId/approve
//   POST /document-verification/:kind/:attachmentId/reject   — `{ reason }`
//
// `carrier_documents.verify` (pracownik + admin). Thin `fetch` calls — the
// 409 / 404 / 422 classification lives in `lib/documents/verificationDecision.ts`.

import type {
  DocumentKind,
  DocumentVerificationCount,
  DocumentVerificationFilters,
  DocumentVerificationItem,
  DocumentVerificationList,
} from '@magguarantee/shared';

import { apiBlob, apiJson } from './client';
import { toQuery } from './query';

/** One file of the queue on the wire — `:kind/:attachmentId` of every route. */
export interface DocumentVerificationTargetRef {
  kind: DocumentKind;
  attachmentId: string;
}

const base = (target: DocumentVerificationTargetRef): string =>
  `/document-verification/${target.kind}/${target.attachmentId}`;

/**
 * The queue. The page asks for it WITHOUT filters and filters on the client
 * (the carrier options need the whole queue anyway); the parameters are here
 * for completeness of the contract.
 */
export function listDocumentVerification(
  filters: DocumentVerificationFilters = {},
): Promise<DocumentVerificationList> {
  return apiJson<DocumentVerificationList>(
    `/document-verification${toQuery({ carrierId: filters.carrierId, kind: filters.kind })}`,
    { method: 'GET' },
  );
}

export function getDocumentVerificationCount(): Promise<DocumentVerificationCount> {
  return apiJson<DocumentVerificationCount>('/document-verification/count', {
    method: 'GET',
  });
}

/** The file bytes — the verifier's own route (he has no carrier / fleet read rights). */
export function downloadDocumentForVerification(
  target: DocumentVerificationTargetRef,
): Promise<Blob> {
  return apiBlob(`${base(target)}/download`, { method: 'GET' });
}

export function approveDocument(
  target: DocumentVerificationTargetRef,
): Promise<DocumentVerificationItem> {
  return apiJson<DocumentVerificationItem>(`${base(target)}/approve`, {
    method: 'POST',
  });
}

/** `reason` is sent trimmed (the api trims too and refuses < 3 characters with 422). */
export function rejectDocument(
  target: DocumentVerificationTargetRef,
  reason: string,
): Promise<DocumentVerificationItem> {
  return apiJson<DocumentVerificationItem>(`${base(target)}/reject`, {
    method: 'POST',
    json: { reason: reason.trim() },
  });
}
