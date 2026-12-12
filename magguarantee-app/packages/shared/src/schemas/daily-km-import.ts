// «Importuj z Frame» — the km board file import (docs/34, stage 4; docs/14
// §23.6 / §23.9; decisions 1, 2, 4, 5, 8, 12–19, 22).
//
// The weryfikator uploads Frame's one-day «Raport eksploatacji pojazdów»
// (.xlsx). Two endpoints, both multipart with the same `file` part:
//
//   POST /vehicles/daily-km/import/preview → FrameImportPreviewDto
//   POST /vehicles/daily-km/import         → FrameImportResultDto
//                                            (+ text part `overwriteVehicleIds`)
//
// The server is stateless between the two (decision 12): `import` re-parses
// the file and RE-COMPUTES every decision (match, «km / 0 / nie jeździ»,
// conflicts); from the client it only takes which conflicting MANUAL cells
// may be overwritten. The file is never stored.
//
// Errors are RFC 7807 problems carrying `extensions.code` (one of the
// `FRAME_IMPORT_*` codes below); a file over FRAME_IMPORT_MAX_BYTES is the
// uploader's plain 413 (decision 19).

import { z } from 'zod';

import { IsoDateSchema, IsoDateTimeSchema, UuidSchema } from './common';
import { VehicleDayStateSchema, VehicleStatusSourceSchema } from './vehicles';

// ─── Upload ──────────────────────────────────────────────

/** Largest accepted report file — 2 MB (a one-day report is ~15 KB). Above it: 413. */
export const FRAME_IMPORT_MAX_BYTES = 2 * 1024 * 1024;

/** The multipart file part of both endpoints. Web MUST use this name. */
export const FRAME_IMPORT_FILE_FIELD = 'file';

/** The text part of `POST …/import` with the JSON array of vehicle ids («Nadpisz»). */
export const FRAME_IMPORT_OVERWRITE_FIELD = 'overwriteVehicleIds';

/** Upper bound of `overwriteVehicleIds` (one per report row; reports have ~200). */
export const FRAME_IMPORT_MAX_OVERWRITES = 2_000;

// ─── Error codes (422, `extensions.code`) ────────────────

/** Not a readable .xlsx (not a zip, no workbook, broken / oversized parts). */
export const FRAME_IMPORT_NOT_XLSX = 'FRAME_IMPORT_NOT_XLSX' as const;
export const FRAME_IMPORT_NOT_XLSX_MESSAGE =
  'To nie jest plik .xlsx — wybierz raport z Frame zapisany jako Excel.';

/** An .xlsx, but no «Nr rejestracyjny» + «wg GPS [km]» header row, or no «Za okres …» line. */
export const FRAME_IMPORT_NOT_FRAME = 'FRAME_IMPORT_NOT_FRAME' as const;
export const FRAME_IMPORT_NOT_FRAME_MESSAGE =
  'To nie jest raport Frame — brak kolumn „Nr rejestracyjny” i „wg GPS [km]” albo okresu raportu.';

/** «Za okres» spans more than one calendar day. `extensions.from` / `.to` — `YYYY-MM-DD`. */
export const FRAME_IMPORT_MULTI_DAY = 'FRAME_IMPORT_MULTI_DAY' as const;
export const FRAME_IMPORT_MULTI_DAY_MESSAGE =
  'Raport obejmuje więcej niż jeden dzień — wygeneruj w Frame raport za jeden dzień.';

/** The report day is today or later (Europe/Warsaw) — still incomplete. `extensions.date`. */
export const FRAME_IMPORT_NOT_PAST = 'FRAME_IMPORT_NOT_PAST' as const;
export const FRAME_IMPORT_NOT_PAST_MESSAGE =
  'Ten dzień jeszcze się nie skończył — importuj raport za dzień, który już minął.';

/** No data row carries a km value (no rows at all, or only «---»). */
export const FRAME_IMPORT_NO_DATA = 'FRAME_IMPORT_NO_DATA' as const;
export const FRAME_IMPORT_NO_DATA_MESSAGE =
  'Raport nie zawiera danych — w pliku nie ma żadnego ciągnika z przebiegiem.';

/** Every `extensions.code` the two import endpoints answer with (all 422). */
export const FrameImportErrorCodeSchema = z.enum([
  FRAME_IMPORT_NOT_XLSX,
  FRAME_IMPORT_NOT_FRAME,
  FRAME_IMPORT_MULTI_DAY,
  FRAME_IMPORT_NOT_PAST,
  FRAME_IMPORT_NO_DATA,
]);
export type FrameImportErrorCode = z.infer<typeof FrameImportErrorCodeSchema>;

// ─── Request — POST /vehicles/daily-km/import ────────────

/**
 * Reads the multipart text part: a JSON array string (`'["uuid", …]'`), or
 * already an array (a JSON body in tests). Blank → `[]`. A string that is not
 * JSON is passed through unchanged, so the array schema reports it as a
 * validation issue (400) — the parse failure is never swallowed.
 */
function parseJsonArrayPart(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (text === '') return [];
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

/**
 * `overwriteVehicleIds` — the vehicles whose conflicting MANUAL cell may be
 * replaced by the report value («Nadpisz», decision 4). Ids that are not a
 * conflict of this import are ignored (a `gps_import` cell is overwritten
 * anyway; an empty / equal cell needs no permission). Duplicates collapse.
 */
export const FrameImportOverwriteIdsSchema = z
  .preprocess(parseJsonArrayPart, z.array(UuidSchema).max(FRAME_IMPORT_MAX_OVERWRITES))
  .transform((ids) => [...new Set(ids)]);

/** Text parts of `POST …/import` (the file is the separate `file` part). Strict. */
export const FrameImportBodySchema = z
  .object({ overwriteVehicleIds: FrameImportOverwriteIdsSchema.optional() })
  .strict()
  .transform((b) => ({ overwriteVehicleIds: b.overwriteVehicleIds ?? [] }));
export type FrameImportBody = z.infer<typeof FrameImportBodySchema>;

// ─── Response — preview ──────────────────────────────────

/**
 * Why a report row matched no vehicle («Nie znaleziono», decision 14):
 *  - `notFound` — no live mounted device with that number and no live
 *    vehicle with that plate;
 *  - `ambiguous` — several live mounted devices, or several live vehicles
 *    with that plate (another carrier's truck may share it);
 *  - `deleted` — the only match is a soft-deleted vehicle.
 */
export const FrameImportUnmatchedReasonSchema = z.enum(['notFound', 'ambiguous', 'deleted']);
export type FrameImportUnmatchedReason = z.infer<typeof FrameImportUnmatchedReasonSchema>;

/**
 * Why a MATCHED row is left alone («Pominięto»):
 *  - `inactive` — the vehicle is switched off (`active = false`; the board
 *    does not show it — decision 14);
 *  - `duplicate` — several report rows resolve to this one vehicle (e.g. its
 *    device number and its plate): none of them is written, there is no
 *    telling which km is right.
 */
export const FrameImportSkippedReasonSchema = z.enum(['inactive', 'duplicate']);
export type FrameImportSkippedReason = z.infer<typeof FrameImportSkippedReasonSchema>;

/** The matched tractor, enough for `<VehicleLabel>` (docs/14 §21) + the carrier. */
export const FrameImportVehicleSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  /** `{ id, name }` — `name` is `carrier.user.name`, as on the km board. */
  carrier: z.object({ id: UuidSchema, name: z.string().nullable() }).nullable(),
});
export type FrameImportVehicle = z.infer<typeof FrameImportVehicleSchema>;

/** A cell value: `drove` + km (`0` allowed, one decimal) or `idle` (km null). */
export const FrameImportCellSchema = z.object({
  state: VehicleDayStateSchema,
  km: z.number().nullable(),
});
export type FrameImportCell = z.infer<typeof FrameImportCellSchema>;

/** The board cell as it is now (`null` on the row = no record that day). */
export const FrameImportCurrentCellSchema = FrameImportCellSchema.extend({
  source: VehicleStatusSourceSchema,
});
export type FrameImportCurrentCell = z.infer<typeof FrameImportCurrentCellSchema>;

/**
 * One matched report row (docs/34 §4, docs/14 §23.6 table):
 *  - `number` — «Nr rejestracyjny» as in the file (trimmed);
 *  - `matchedByPlate` — matched through the plate fallback, not a device;
 *  - `fileKm` — «wg GPS [km]», one decimal; `null` = «---» (no data);
 *  - `write` — what the import writes (`drove` + km / `idle`); `null` with
 *    `fileKm: null` (nothing is written);
 *  - `current` — the cell now, with its source;
 *  - `unchanged` — `current` already holds exactly `write` («bez zmian»),
 *    nothing is written;
 *  - `conflict` — a MANUAL cell with a different value: written only when
 *    the vehicle id is in `overwriteVehicleIds` (decision 4);
 *  - `outsideTrip` — km > 0 but the vehicle was not «w wyjeździe» that day
 *    (decision 5): written anyway, flagged.
 * Exactly the rows with `write`, `!unchanged` and (`!conflict` or ticked)
 * are written.
 */
export const FrameImportRowSchema = z.object({
  vehicle: FrameImportVehicleSchema,
  number: z.string(),
  matchedByPlate: z.boolean(),
  fileKm: z.number().nullable(),
  write: FrameImportCellSchema.nullable(),
  current: FrameImportCurrentCellSchema.nullable(),
  unchanged: z.boolean(),
  conflict: z.boolean(),
  outsideTrip: z.boolean(),
});
export type FrameImportRow = z.infer<typeof FrameImportRowSchema>;

/** A row that matched no vehicle («Nie znaleziono»). `km` — from the file, `null` = «---». */
export const FrameImportUnmatchedSchema = z.object({
  number: z.string(),
  km: z.number().nullable(),
  reason: FrameImportUnmatchedReasonSchema,
});
export type FrameImportUnmatched = z.infer<typeof FrameImportUnmatchedSchema>;

/** A matched row that is not imported («Pominięto»). */
export const FrameImportSkippedSchema = z.object({
  vehicle: FrameImportVehicleSchema,
  number: z.string(),
  km: z.number().nullable(),
  reason: FrameImportSkippedReasonSchema,
});
export type FrameImportSkipped = z.infer<typeof FrameImportSkippedSchema>;

/**
 * The seven counters (docs/34 §4). `km` / `zeroKm` / `idle` / `noData` split
 * the matched `rows` by the file value (their sum = `rows.length`):
 * km > 0 (incl. outside a trip) / 0 on a trip / 0 without a trip / «---».
 * `conflicts` is a subset of them; `notFound` = `unmatched.length`,
 * `skipped` = `skipped.length`.
 */
export const FrameImportSummarySchema = z.object({
  km: z.number().int().nonnegative(),
  zeroKm: z.number().int().nonnegative(),
  idle: z.number().int().nonnegative(),
  noData: z.number().int().nonnegative(),
  notFound: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
});
export type FrameImportSummary = z.infer<typeof FrameImportSummarySchema>;

/**
 * The last import of the day (decision 8 — a warning, not a refusal): the
 * newest `vehicle.importDailyKm` audit row of that date, else the newest
 * `gps_import` cell of that date. `by` — the importer (`name` falls back to
 * the login), `null` when unknown.
 */
export const FrameImportAlreadyImportedSchema = z.object({
  at: IsoDateTimeSchema,
  by: z.object({ id: UuidSchema, name: z.string().nullable() }).nullable(),
});
export type FrameImportAlreadyImported = z.infer<typeof FrameImportAlreadyImportedSchema>;

/**
 * `POST /vehicles/daily-km/import/preview` — what `import` would do with this
 * file now. `date` — the report day (`YYYY-MM-DD`, from «Za okres»);
 * `fileRows` — data rows in the file (= `rows` + `unmatched` + `skipped`).
 * `rows` keep the file order.
 */
export const FrameImportPreviewSchema = z.object({
  date: IsoDateSchema,
  fileRows: z.number().int().nonnegative(),
  alreadyImported: FrameImportAlreadyImportedSchema.nullable(),
  summary: FrameImportSummarySchema,
  rows: z.array(FrameImportRowSchema),
  unmatched: z.array(FrameImportUnmatchedSchema),
  skipped: z.array(FrameImportSkippedSchema),
});
export type FrameImportPreviewDto = z.infer<typeof FrameImportPreviewSchema>;

// ─── Response — import ───────────────────────────────────

/**
 * `POST /vehicles/daily-km/import` — what was written (one transaction):
 *  - `written` — cells created or overwritten (the toast's «Zapisano N dni»);
 *  - `skipped` — the «Pominięto» rows (disabled vehicle / duplicate), as in
 *    the preview summary;
 *  - `conflictsKept` — conflicting manual cells left as they were (not ticked).
 */
export const FrameImportResultSchema = z.object({
  date: IsoDateSchema,
  written: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  conflictsKept: z.number().int().nonnegative(),
});
export type FrameImportResultDto = z.infer<typeof FrameImportResultSchema>;
