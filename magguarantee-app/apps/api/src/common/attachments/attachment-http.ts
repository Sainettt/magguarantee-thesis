import type { Response } from 'express';
import { memoryStorage } from 'multer';

import type { StorageObject } from '../../modules/storage/storage.service';
import { MAX_ATTACHMENT_BYTES } from './attachment-validation';

/**
 * HTTP edge of the single-file document routes — the multer options of the
 * one-file uploads and the download proxy shared by the carrier documents
 * (`POST /carriers/:id/attachments`), the carrier-scoped fleet uploads
 * (`POST /carriers/:id/{vehicles|trailers|drivers}/:entityId/attachments`,
 * docs/30 §3 row 10) and the verification queue download
 * (`GET /document-verification/:kind/:attachmentId/download`).
 */

/** The single multipart file field of a one-file upload. Web MUST use this name. */
export const SINGLE_FILE_FIELD = 'file';

/**
 * Multer options of every one-file document upload: bytes in memory (the
 * service streams them to MinIO), at most {@link MAX_ATTACHMENT_BYTES}, one
 * file. The MIME check is the service's (`assertUploadAllowed`, 422).
 */
export const SINGLE_FILE_MULTIPART_OPTIONS = {
  storage: memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 },
};

/**
 * Strips characters that would break the `Content-Disposition` header (CR/LF,
 * quotes). The original filename is only used for display.
 */
export function sanitizeAttachmentFilename(name: string): string {
  return name.replace(/["\r\n]/g, '_').slice(0, 200);
}

/** What the download proxy needs from a stored file. */
export interface AttachmentDownload {
  object: StorageObject;
  fileName: string;
  mimeType: string;
}

/**
 * Streams a stored file to the response exactly like the per-entity download
 * routes: `Content-Type` from MinIO (else the row's MIME type), `inline`
 * disposition with the sanitised original name, `Content-Length` when known.
 */
export function sendAttachment(res: Response, file: AttachmentDownload): void {
  res.setHeader('Content-Type', file.object.contentType ?? file.mimeType);
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${sanitizeAttachmentFilename(file.fileName)}"`,
  );
  if (file.object.contentLength !== null) {
    res.setHeader('Content-Length', String(file.object.contentLength));
  }
  file.object.body.pipe(res);
}
