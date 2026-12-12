// «Pobierz CSV» on «Wnioski» (docs/14 §27.7.2, docs/42 §6.1 п. 12, §7.3,
// stage 7) — the carrier's claims of the CURRENT filters (the address: `q`,
// `status`, `vehicle`, `from` / `to`, `sort`) across ALL pages, as a file for
// Polish Excel. docs/42 §7.3 moved the export to web: it is built here from
// `GET /claims` (pages of 200 until `nextCursor` is null), not by the api.
//
// The format — fixed, in both UI languages (stage-7 decision 3, docs/14
// §27.26): `;` separator, UTF-8 with BOM, CRLF lines, decimal comma, no
// thousands separator, dates `DD.MM.RRRR`; only the column headers and the
// status follow the UI language (`carrier.claims.csv.*`,
// `carrier.claims.status.*`).
//
// The money columns are the rows of `claimMoneyChain` (owner decision
// 2026-12-11, docs/14 §27.27.5) — the very figures of the list card and the
// claim page's history; only «Razem zatwierdzono EUR» is filled for EVERY
// decided claim (a column to sum), while the screens show «Razem» only after
// an UZNANA reklamacja (on screen it would repeat «Zatwierdzono»).
//
// | #  | Column                        | Source                                                             |
// |----|-------------------------------|--------------------------------------------------------------------|
// | 1  | Numer                         | `nrZgl`                                                            |
// | 2  | Ciągnik                       | `formatVehicleLabel` — plate (snapshot) first, then the side number |
// | 3–4| Okres od / do                 | `dateStart` / `dateEnd` — calendar days (the ISO's UTC date)       |
// | 5  | Przebieg km                   | `mileage` (one decimal at most, like `formatKm`)                   |
// | 6  | Gwarancja km                  | `kmGuaranteed`                                                     |
// | 7  | Status                        | the carrier's label; «Czeka na autoryzację» its own value (Y4)    |
// | 8  | Kwota wnioskowana EUR         | chain `requested` — `origPaymentEur`; empty when null, never `paymentEur` |
// | 9  | Kwota po weryfikacji EUR      | chain `afterVerification` — `paymentEur`; empty while NA_WERYFIKACJI |
// | 10 | Kwota zatwierdzona EUR        | chain `approved` — the DECISION only: accepted → `amountApproved` (null → empty), rejected → 0,00, undecided → empty |
// | 11 | Reklamacja EUR                | chain `reklamacja` — `reklamacjaAmount`; empty without a reklamacja |
// | 12 | Reklamacja — wynik            | «w toku» / «uznana» / «odrzucona» (a text cell); empty without one |
// | 13 | Razem zatwierdzono EUR        | decided: decision (rejected 0) + (UZNANA ? `reklamacjaAmount` : 0); an unknown addend → empty; undecided → empty |
// | 14 | Data złożenia                 | `createdAt` — the Warsaw day                                       |
// | 15 | Data decyzji                  | `decidedAt` (the FIRST decision) — the Warsaw day; empty when null |
//
// Every text cell (number, tractor, status, reklamacja outcome, headers) is
// guarded against formula injection (a leading `=`, `+`, `-`, `@`, tab or CR
// gets a `'`) and quoted when it holds `;`, `"` or a line break. Numbers and
// dates are produced here and never start a formula.
//
// Pure, framework-free, unit-tested (`claimsCsv.test.ts`); the page only
// fetches, translates and downloads.

import {
  businessDateIso,
  formatVehicleLabel,
  type ClaimFilters,
  type ClaimListItem,
  type ClaimStatus,
} from '@magguarantee/shared';

import type { Paginated } from '@/lib/api/query';
import {
  claimMoneyChain,
  claimMoneyRow,
  type ClaimMoneyRow,
} from '@/lib/carrier/claimMoneyChain';
import { carrierClaimsQuery, type CarrierClaimsListFilters } from '@/lib/carrier/listUrl';

/** `GET /claims` page size of the export — the api's maximum. */
export const CLAIMS_CSV_PAGE_SIZE = 200;

/** A runaway guard: 500 pages × 200 = 100 000 claims, far beyond any carrier. */
export const CLAIMS_CSV_MAX_PAGES = 500;

/** The columns in file order; each a key under `carrier.claims.csv`. */
export const CLAIMS_CSV_COLUMNS = [
  'number',
  'vehicle',
  'periodFrom',
  'periodTo',
  'mileage',
  'guarantee',
  'status',
  'amountRequested',
  'amountAfterVerification',
  'amountApproved',
  'reklamacjaAmount',
  'reklamacjaResult',
  'total',
  'submittedAt',
  'decidedAt',
] as const;
export type ClaimsCsvColumn = (typeof CLAIMS_CSV_COLUMNS)[number];

export type ClaimsCsvRow = Pick<
  ClaimListItem,
  | 'nrZgl'
  | 'vehiclePlate'
  | 'vehicleSideNumber'
  | 'dateStart'
  | 'dateEnd'
  | 'mileage'
  | 'kmGuaranteed'
  | 'status'
  | 'origPaymentEur'
  | 'paymentEur'
  | 'amountApproved'
  | 'reklamacjaSubmitted'
  | 'reklamacjaResolution'
  | 'reklamacjaAmount'
  | 'createdAt'
  | 'decidedAt'
>;

/** «Reklamacja — wynik»: waiting, upheld, rejected. */
export type ClaimsCsvReklamacjaResult = 'pending' | 'UZNANA' | 'ODRZUCONA';

export interface ClaimsCsvLabels {
  /** The header of each column, in the UI language. */
  headers: Record<ClaimsCsvColumn, string>;
  /** The carrier's status label (`carrier.claims.status.*`). */
  status: (status: ClaimStatus) => string;
  /** «w toku» / «uznana» / «odrzucona» (`carrier.claims.csv.reklamacjaResult*`). */
  reklamacjaResult: (result: ClaimsCsvReklamacjaResult) => string;
}

const BOM = '﻿';
const SEPARATOR = ';';
const EOL = '\r\n';

// ─── Cells ───────────────────────────────────────────────────────────────

/** Quote a cell holding the separator, a quote or a line break (`"` doubled). */
export function csvField(value: string): string {
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * A TEXT cell: a leading `=`, `+`, `-`, `@` (or tab / CR) would make Excel
 * read a formula — it gets a `'` first; then quoted as needed.
 */
export function csvText(value: string): string {
  return csvField(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
}

/** A number with a decimal comma and no grouping; `null` → empty. */
export function csvNumber(value: number | null | undefined, fractionDigits: { min: number; max: number }): string {
  if (value == null || !Number.isFinite(value)) return '';
  const fixed = value.toFixed(fractionDigits.max);
  // Drop the trailing zeros beyond `min` («1240,0» → «1240» for km).
  const [whole = '', fraction = ''] = fixed.split('.');
  let int = whole;
  let frac = fraction;
  while (frac.length > fractionDigits.min && frac.endsWith('0')) frac = frac.slice(0, -1);
  if (int === '-0') int = '0';
  return frac ? `${int},${frac}` : int;
}

/** Money: always two decimals — «1234,50». */
export const csvMoney = (value: number | null | undefined): string =>
  csvNumber(value, { min: 2, max: 2 });

/** Km: at most one decimal, none on a whole number — «3241,5», «1240» (as `formatKm`). */
export const csvKm = (value: number | null | undefined): string => csvNumber(value, { min: 0, max: 1 });

/** `YYYY-MM-DD` → `DD.MM.RRRR`. */
function dotted(isoDay: string): string {
  const [y, m, d] = isoDay.split('-');
  return `${d}.${m}.${y}`;
}

/** A calendar day stored as UTC midnight (`dateStart` / `dateEnd`): its UTC date. */
export function csvCalendarDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const day = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? dotted(day) : '';
}

/** A true instant (`createdAt`, `decidedAt`): the Europe/Warsaw day it falls on. */
export function csvInstantDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : dotted(businessDateIso(date));
}

// ─── Rows ────────────────────────────────────────────────────────────────

/** The amount of a chain row; no row (not reached) → `null`, an empty cell. */
const chainAmount = (rows: readonly ClaimMoneyRow[], key: ClaimMoneyRow['key']): number | null =>
  claimMoneyRow(rows, key)?.amount ?? null;

/**
 * «Razem zatwierdzono EUR» (§27.27.5, column 13): for EVERY decided claim the
 * decision (a rejected one counts 0) plus an UZNANA reklamacja — the chain's
 * `total` row when there is one, else the decision alone; an unknown addend or
 * an undecided claim → `null` (an empty cell). Never more than the screens
 * show: with UZNANA it IS «Razem zatwierdzono» of the card and the claim page.
 */
export function csvTotalApproved(rows: readonly ClaimMoneyRow[]): number | null {
  const total = claimMoneyRow(rows, 'total');
  if (total) return total.amount;
  return chainAmount(rows, 'approved');
}

/** «Reklamacja — wynik» (column 12); `null` without a reklamacja. */
export function csvReklamacjaResult(
  row: Pick<ClaimsCsvRow, 'reklamacjaSubmitted' | 'reklamacjaResolution'>,
): ClaimsCsvReklamacjaResult | null {
  if (!row.reklamacjaSubmitted) return null;
  return row.reklamacjaResolution ?? 'pending';
}

function rowCells(row: ClaimsCsvRow, labels: ClaimsCsvLabels): Record<ClaimsCsvColumn, string> {
  // The list item has no `statusBeforeReklamacja`: while a reklamacja runs the
  // verdict is the `decisionVerdict` fallback, as on the card (§27.27.11 O2).
  const money = claimMoneyChain(row);
  const result = csvReklamacjaResult(row);
  return {
    number: csvText(row.nrZgl),
    vehicle: csvText(formatVehicleLabel({ plateNumber: row.vehiclePlate, sideNumber: row.vehicleSideNumber })),
    periodFrom: csvCalendarDay(row.dateStart),
    periodTo: csvCalendarDay(row.dateEnd),
    mileage: csvKm(row.mileage),
    guarantee: csvKm(row.kmGuaranteed),
    status: csvText(labels.status(row.status)),
    amountRequested: csvMoney(chainAmount(money, 'requested')),
    amountAfterVerification: csvMoney(chainAmount(money, 'afterVerification')),
    amountApproved: csvMoney(chainAmount(money, 'approved')),
    reklamacjaAmount: csvMoney(chainAmount(money, 'reklamacja')),
    reklamacjaResult: result === null ? '' : csvText(labels.reklamacjaResult(result)),
    total: csvMoney(csvTotalApproved(money)),
    submittedAt: csvInstantDay(row.createdAt),
    decidedAt: csvInstantDay(row.decidedAt),
  };
}

/** The whole file: BOM, the header line, one line per claim, CRLF. */
export function buildClaimsCsv(rows: readonly ClaimsCsvRow[], labels: ClaimsCsvLabels): string {
  const header = CLAIMS_CSV_COLUMNS.map((c) => csvText(labels.headers[c])).join(SEPARATOR);
  const lines = rows.map((row) => {
    const cells = rowCells(row, labels);
    return CLAIMS_CSV_COLUMNS.map((c) => cells[c]).join(SEPARATOR);
  });
  return `${BOM}${[header, ...lines].join(EOL)}${EOL}`;
}

/** `wnioski-{RRRR-MM-DD}.csv` — today in Warsaw. */
export function claimsCsvFileName(now: Date = new Date()): string {
  return `wnioski-${businessDateIso(now)}.csv`;
}

// ─── Fetching every page ─────────────────────────────────────────────────

/** `GET /claims` of the export: the list's filters and order, 200 a page, no cursor. */
export function claimsCsvQuery(filters: CarrierClaimsListFilters): Omit<ClaimFilters, 'cursor'> {
  return { ...carrierClaimsQuery(filters), limit: CLAIMS_CSV_PAGE_SIZE };
}

/**
 * Every item behind a cursor list, in order: page after page until
 * `nextCursor` is null. A cursor that repeats (or more than
 * `CLAIMS_CSV_MAX_PAGES` pages) throws instead of looping forever.
 */
export async function fetchAllPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<Paginated<T>>,
  maxPages: number = CLAIMS_CSV_MAX_PAGES,
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    const next = result.nextCursor ?? null;
    if (next === null) return items;
    if (seen.has(next)) throw new Error('claims export: the cursor repeats');
    seen.add(next);
    cursor = next;
  }
  throw new Error('claims export: too many pages');
}
