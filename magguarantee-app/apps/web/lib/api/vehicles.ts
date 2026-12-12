// Typed API wrappers for /api/v1/vehicles/*.
//
// `createVehicle` / `updateVehicle` are `multipart/form-data`. Scalar fields
// go in as text parts the API coerces — a `null` `plannerId` / `dispatchTeamId`
// as an EMPTY part (2026-11-13, «na razie brak»; on PATCH `plannerId` only for
// the first planista of a vehicle without one — 409
// `VEHICLE_PLANNER_ALREADY_ASSIGNED` on a lost race); files go in as `gps` / `agreement`
// parts — without any expiry part: umowa GPS and porozumienie have no date
// since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`; the former
// `gpsExpiresAt` / `agreementExpiresAt` parts are gone). PATCH may also carry
// `removeAttachmentIds` (a JSON-encoded id array). The standalone "umowa" /
// `contract` document was removed 2026-07 — porozumienie / `agreement` is the
// only vehicle agreement doc. There is no expiry-edit wrapper for a vehicle
// file either (`PATCH /vehicles/:id/attachments/:attachmentId` with a date is a
// 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`; the route stays only for stale tabs).
//
// NOTE: the ADR certificate scan moved to the Driver (2026-05-29) — the
// vehicle keeps only the `adr` boolean checkbox and no longer uploads a file.
// Kabotaż left the vehicle 2026-10-29 (docs/30 §3 row 6) — it is a carrier
// flag + company document now.

import {
  FRAME_IMPORT_FILE_FIELD,
  FRAME_IMPORT_OVERWRITE_FIELD,
  type FrameImportPreviewDto,
  type FrameImportResultDto,
} from '@magguarantee/shared';
import type {
  CreateVehicleDto,
  KmBoardQuery,
  SetDailyKmExplanationDto,
  SetVehicleDailyKmDto,
  UpdateVehicleDto,
  VehicleAttachmentDto,
  VehicleDailyKmDto,
  VehicleDailyKmHistoryQuery,
  VehicleDto,
  VehicleFilters,
  VehicleKmBoardDto,
} from '@magguarantee/shared';

import { apiBlob, apiForm, apiJson } from './client';
import { type Paginated, toQuery } from './query';
// The multipart body (2026-11-13: a `null` planista / team is an EMPTY part —
// docs/14 §7.9.22 A) lives in its own module so it is unit-tested in node.
import { toVehicleFormData, type VehicleAttachmentUploads } from './vehicleFormData';

export type { VehicleAttachmentUploads } from './vehicleFormData';

export function listVehicles(
  filters: VehicleFilters = { limit: 50 },
): Promise<Paginated<VehicleDto>> {
  return apiJson<Paginated<VehicleDto>>(`/vehicles${toQuery(filters)}`, {
    method: 'GET',
  });
}

export function getVehicle(id: string): Promise<VehicleDto> {
  return apiJson<VehicleDto>(`/vehicles/${id}`, { method: 'GET' });
}

export function createVehicle(
  body: CreateVehicleDto,
  files: VehicleAttachmentUploads = {},
): Promise<VehicleDto> {
  return apiForm<VehicleDto>('/vehicles', toVehicleFormData(body, files), {
    method: 'POST',
  });
}

export function updateVehicle(
  id: string,
  body: UpdateVehicleDto,
  files: VehicleAttachmentUploads = {},
): Promise<VehicleDto> {
  return apiForm<VehicleDto>(
    `/vehicles/${id}`,
    toVehicleFormData(body, files),
    { method: 'PATCH' },
  );
}

export function deactivateVehicle(id: string): Promise<VehicleDto> {
  return apiJson<VehicleDto>(`/vehicles/${id}/deactivate`, { method: 'POST' });
}

export function reactivateVehicle(id: string): Promise<VehicleDto> {
  return apiJson<VehicleDto>(`/vehicles/${id}/reactivate`, { method: 'POST' });
}

export function deleteVehicle(id: string): Promise<void> {
  return apiJson<void>(`/vehicles/${id}`, { method: 'DELETE' });
}

// NOTE: the admin vehicle hard-delete (`DELETE /vehicles/:id/hard`) was RETIRED
// (Vehicle-status rework) — admin now soft-deletes via `deleteVehicle` like
// everyone else. No `hardDeleteVehicle` wrapper exists any more.

// ─── Attachments ─────────────────────────────────────────

export function listVehicleAttachments(
  vehicleId: string,
): Promise<VehicleAttachmentDto[]> {
  return apiJson<VehicleAttachmentDto[]>(
    `/vehicles/${vehicleId}/attachments`,
    { method: 'GET' },
  );
}

/**
 * Downloads an attachment's bytes. The endpoint is authenticated and streams
 * `Content-Disposition: inline` — it is NOT a public URL, so we fetch it
 * through the auth/refresh-aware client and hand back a `Blob`.
 */
export function downloadVehicleAttachment(
  vehicleId: string,
  attachmentId: string,
): Promise<Blob> {
  return apiBlob(
    `/vehicles/${vehicleId}/attachments/${attachmentId}/download`,
    { method: 'GET' },
  );
}

export function deleteVehicleAttachment(
  vehicleId: string,
  attachmentId: string,
): Promise<void> {
  return apiJson<void>(
    `/vehicles/${vehicleId}/attachments/${attachmentId}`,
    { method: 'DELETE' },
  );
}

// ─── Daily km — weryfikator board + read-report (Phase 7.7) ──
//
// REWORK 2026-06-12 #3 (docs/14 §7.7, docs/20 §0′): the former route-status
// board is absorbed into a DAILY km list. The weryfikator records, per
// (vehicle, day), either `drove` (km>=0 since docs/31, 2026-11-04 — `drove 0`
// = on a trip without a load) or `idle` («nie jeździ»); the absence
// of a row is «not checked». Roles weryfikator | admin for the editable board;
// the read-report (`/km-report`) is role-scoped server-side.

/**
 * GET /vehicles/km-board — the editable weekly km-board (all active vehicles +
 * 7 day-cells + Σ km + derived motion status). Resolved to a Monday-anchored
 * 7-day window. Pass `?week=YYYY-Www` or `?from=<Mon ISO>`; absent → current
 * ISO week. Roles weryfikator | admin.
 */
export function getVehicleKmBoard(
  query: KmBoardQuery = {},
): Promise<VehicleKmBoardDto> {
  return apiJson<VehicleKmBoardDto>(`/vehicles/km-board${toQuery(query)}`, {
    method: 'GET',
  });
}

/**
 * GET /vehicles/km-report — the read-only weekly km-report. Same envelope as
 * the board but server-scoped to the caller's own vehicles (planista→plannerId,
 * dyspozytor→team, eksport/admin/weryfikator→all) and limited to vehicles that
 * actually drove in the window.
 */
export function getVehicleKmReport(
  query: KmBoardQuery = {},
): Promise<VehicleKmBoardDto> {
  return apiJson<VehicleKmBoardDto>(`/vehicles/km-report${toQuery(query)}`, {
    method: 'GET',
  });
}

/**
 * PUT /vehicles/:id/daily-km — UPSERT one (vehicle, day) mark. The server
 * records `source='manual'`, `notedById=caller`; when `state='drove'` it bumps
 * `Vehicle.lastDroveAt = max(lastDroveAt, date)`. Returns the saved row.
 */
export function setVehicleDailyKm(
  id: string,
  body: SetVehicleDailyKmDto,
): Promise<VehicleDailyKmDto> {
  return apiJson<VehicleDailyKmDto>(`/vehicles/${id}/daily-km`, {
    method: 'PUT',
    json: body,
  });
}

/**
 * DELETE /vehicles/:id/daily-km?date=YYYY-MM-DD — clears ONE (vehicle, day)
 * mark so the cell returns to «not checked» (row absence). Idempotent: clearing
 * an already-absent cell still succeeds (204). Roles weryfikator | admin.
 */
export function deleteVehicleDailyKm(id: string, date: string): Promise<void> {
  return apiJson<void>(
    `/vehicles/${id}/daily-km?date=${encodeURIComponent(date)}`,
    { method: 'DELETE' },
  );
}

/**
 * PUT /vehicles/:id/daily-km/:date/explanation — the planista's explanation of
 * one recorded day (docs/31 §5.3). `{ text }` is trimmed by the api; an empty
 * text clears it. 403 `DAILY_KM_EXPLAIN_FORBIDDEN` outside the caller's scope,
 * 422 `DAILY_KM_NOT_RECORDED` for a day without a row. Returns the row.
 */
export function setDailyKmExplanation(
  id: string,
  date: string,
  body: SetDailyKmExplanationDto,
): Promise<VehicleDailyKmDto> {
  return apiJson<VehicleDailyKmDto>(
    `/vehicles/${id}/daily-km/${encodeURIComponent(date)}/explanation`,
    { method: 'PUT', json: body },
  );
}

/**
 * GET /vehicles/:id/daily-km — per-vehicle daily-km history, newest-first.
 * Optional `from`/`to` (date-only) bounds. Powers the read-only history dialog.
 */
export function getVehicleDailyKmHistory(
  id: string,
  query: VehicleDailyKmHistoryQuery = {},
): Promise<VehicleDailyKmDto[]> {
  return apiJson<VehicleDailyKmDto[]>(
    `/vehicles/${id}/daily-km${toQuery(query)}`,
    { method: 'GET' },
  );
}

// ─── «Importuj z Frame» (docs/34 §5, docs/14 §23.6 / §23.9) ─────────────

/** The ONE multipart body of both import routes: text parts first, then the file. */
function frameImportForm(file: File, overwriteVehicleIds?: readonly string[]): FormData {
  const form = new FormData();
  if (overwriteVehicleIds) {
    form.append(FRAME_IMPORT_OVERWRITE_FIELD, JSON.stringify(overwriteVehicleIds));
  }
  form.append(FRAME_IMPORT_FILE_FIELD, file, file.name);
  return form;
}

/**
 * POST /vehicles/daily-km/import/preview — what an import of this Frame
 * report (.xlsx, ≤ 2 MB) would write now. Read-only; the file is not stored.
 * `signal` lets «Anuluj» abort the upload. 422 `FRAME_IMPORT_*` / 413 — see
 * `frameImportErrorView` (`lib/km/frameImport.ts`). `km.verify`.
 */
export function previewFrameImport(
  file: File,
  init: { signal?: AbortSignal } = {},
): Promise<FrameImportPreviewDto> {
  return apiForm<FrameImportPreviewDto>(
    '/vehicles/daily-km/import/preview',
    frameImportForm(file),
    { method: 'POST', signal: init.signal },
  );
}

/**
 * POST /vehicles/daily-km/import — writes the report day in one transaction.
 * The server re-parses the SAME file and recomputes every decision; from the
 * client it takes only the conflicting manual cells the weryfikator ticked
 * («Nadpisz», `overwriteVehicleIds` — a JSON array text part). Answers
 * `{ date, written, skipped, conflictsKept }`.
 */
export function importFrameReport(
  file: File,
  overwriteVehicleIds: readonly string[],
): Promise<FrameImportResultDto> {
  return apiForm<FrameImportResultDto>(
    '/vehicles/daily-km/import',
    frameImportForm(file, overwriteVehicleIds),
    { method: 'POST' },
  );
}
