import { DAILY_KM_MAX, roundKm } from '@magguarantee/shared';

import { FRAME_HEADER_SCAN_ROWS, FRAME_REPORT_MAX_ROWS } from './frame-report.constants';
import { multiDay, noData, notFrame, notPast } from './frame-report.errors';
import { readFirstSheet, type SheetRow } from './xlsx-sheet.reader';

// Frame «Raport eksploatacji pojazdów» (docs/34 §1, decisions 8, 16, 19, 20).
//
// Layout of the one-day export: a few title lines in column A («Raport
// eksploatacji pojazdów», «Firma …», «Wygenerowano przez …», «Data
// wygenerowania …», «Za okres 2026-11-05 00:00:00 -  2026-11-05 23:59:00»),
// a group row («Szczegóły pojazdu» / «Km»), the HEADER row (`Nr`, `Marka`,
// `Typ pojazdu`, `Nr rejestracyjny`, `Liczba osi pojazdu`, `wg GPS [km]`), a
// row numbering the columns 1…6, the data rows, and a closing «Suma» row.
//
// Nothing is located by cell address: the header row is the first row (of the
// top FRAME_HEADER_SCAN_ROWS) with both «Nr rejestracyjny» and a «wg GPS…»
// cell; the period is the «Za okres …» line above it. Data rows follow the
// header until «Suma»; the column-numbering row and rows without a number are
// skipped. Text matching ignores case and runs of white space.

/** One data row: «Nr rejestracyjny» (trimmed) and «wg GPS [km]» — `null` = «---» / no value. */
export interface FrameReportRow {
  /** 1-based sheet row, for messages. */
  rowNumber: number;
  number: string;
  /** km rounded to 0.1, `0 … DAILY_KM_MAX`; `null` for «---», an empty or unreadable cell. */
  km: number | null;
}

export interface FrameReport {
  /** The report day `YYYY-MM-DD` (one day — a longer period is refused). */
  date: string;
  rows: FrameReportRow[];
}

const NUMBER_HEADER = 'nr rejestracyjny';
const KM_HEADER_PREFIX = 'wg gps';
const PERIOD_PREFIX = 'za okres';
const SUM_LABEL = 'suma';

const DATE = String.raw`(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})`;
const TIME = String.raw`(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?`;
const PERIOD_PATTERN = new RegExp(
  String.raw`^za okres:?\s+${DATE}${TIME}\s*[-–—]\s*${DATE}${TIME}$`,
  'i',
);
const NO_DATA_PATTERN = /^[-–—]+$/;
const KM_PATTERN = /^\+?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?$/;

/**
 * Parses an uploaded report. Throws 422: FRAME_IMPORT_NOT_XLSX (not a usable
 * .xlsx), FRAME_IMPORT_NOT_FRAME (no header row / period line, too many rows),
 * FRAME_IMPORT_MULTI_DAY (`from` / `to`). The day and the data are checked by
 * {@link assertReportImportable}.
 */
export function parseFrameReport(file: Buffer): FrameReport {
  const sheet = readFirstSheet(file);
  const header = findHeader(sheet);
  const period = findPeriod(sheet.slice(0, header.position));
  if (period.from !== period.to) throw multiDay(period.from, period.to);
  return { date: period.from, rows: readDataRows(sheet.slice(header.position + 1), header) };
}

/**
 * The report day must be STRICTLY in the past in Europe/Warsaw (`todayIso` =
 * `businessTodayIso()`) — a report for today is incomplete (decision 19) —
 * 422 FRAME_IMPORT_NOT_PAST with `date`; and at least one row must carry a
 * km value — 422 FRAME_IMPORT_NO_DATA.
 */
export function assertReportImportable(report: FrameReport, todayIso: string): void {
  if (!(report.date < todayIso)) throw notPast(report.date);
  if (!report.rows.some((row) => row.km !== null)) throw noData();
}

interface HeaderRow {
  /** Index of the header row in the sheet rows. */
  position: number;
  numberColumn: number;
  kmColumn: number;
}

function findHeader(sheet: readonly SheetRow[]): HeaderRow {
  const scan = Math.min(sheet.length, FRAME_HEADER_SCAN_ROWS);
  for (let position = 0; position < scan; position += 1) {
    const labels = (sheet[position]?.cells ?? []).map(label);
    const numberColumn = labels.indexOf(NUMBER_HEADER);
    const kmColumn = labels.findIndex((l) => l.startsWith(KM_HEADER_PREFIX));
    if (numberColumn >= 0 && kmColumn >= 0) return { position, numberColumn, kmColumn };
  }
  throw notFrame('no header row with «Nr rejestracyjny» and «wg GPS [km]»');
}

function findPeriod(above: readonly SheetRow[]): { from: string; to: string } {
  for (const row of above) {
    for (const cell of row.cells) {
      const text = label(cell);
      if (!text.startsWith(PERIOD_PREFIX)) continue;
      const period = parsePeriod(text);
      if (period === null) throw notFrame(`unreadable period line «${cell.slice(0, 120)}»`);
      return period;
    }
  }
  throw notFrame('no «Za okres …» line above the header');
}

function parsePeriod(text: string): { from: string; to: string } | null {
  const match = PERIOD_PATTERN.exec(text);
  const from = isoDate(match?.[1]);
  const to = isoDate(match?.[2]);
  return from !== null && to !== null ? { from, to } : null;
}

/** `2026-11-05` or `05.11.2026` → `2026-11-05`; `null` for anything else or a non-existent day. */
function isoDate(text: string | undefined): string | null {
  if (text === undefined) return null;
  const dotted = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const iso = dotted ? `${dotted[3]}-${dotted[2]}-${dotted[1]}` : text;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!parts) return null;
  const [y, m, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const probe = new Date(Date.UTC(y, m - 1, d));
  const exists =
    probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
  return exists ? iso : null;
}

function readDataRows(rows: readonly SheetRow[], header: HeaderRow): FrameReportRow[] {
  const out: FrameReportRow[] = [];
  for (const row of rows) {
    if (label(firstNonEmpty(row.cells)) === SUM_LABEL) break;
    if (isColumnNumberingRow(row.cells)) continue;
    const number = (row.cells[header.numberColumn] ?? '').trim();
    if (number === '') continue;
    if (out.length >= FRAME_REPORT_MAX_ROWS) {
      throw notFrame(`more than ${FRAME_REPORT_MAX_ROWS} data rows`);
    }
    out.push({ rowNumber: row.rowNumber, number, km: parseKm(row.cells[header.kmColumn] ?? '') });
  }
  return out;
}

/**
 * «wg GPS [km]»: `632.7` / `0.0` / `1 240,5` → a number rounded to 0.1;
 * `---`, empty, negative, non-numeric or above DAILY_KM_MAX → `null` (the row
 * is «brak danych» — nothing is written, never a guessed value).
 */
export function parseKm(cell: string): number | null {
  const text = cell.replace(/\s+/g, '');
  if (text === '' || NO_DATA_PATTERN.test(text) || !KM_PATTERN.test(text)) return null;
  const km = roundKm(Number(text.replace(',', '.')));
  return Number.isFinite(km) && km >= 0 && km <= DAILY_KM_MAX ? km : null;
}

/** Frame's «1 2 3 4 5 6» row under the header: every filled cell holds its own column number. */
function isColumnNumberingRow(cells: readonly string[]): boolean {
  let filled = 0;
  for (const [column, cell] of cells.entries()) {
    if (cell === '') continue;
    if (Number(cell) !== column + 1) return false;
    filled += 1;
  }
  return filled >= 2;
}

function firstNonEmpty(cells: readonly string[]): string {
  return cells.find((c) => c !== '') ?? '';
}

/** Case- and space-insensitive form of a cell text for label matching. */
function label(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}
