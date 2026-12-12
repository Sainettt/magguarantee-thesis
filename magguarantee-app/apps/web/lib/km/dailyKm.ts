// Pure helpers for daily-km cells on every km surface (docs/34, docs/14 §23):
// the «nie jeździ (domyślnie)» look of a past Sunday without a row, the km
// sums, the record-source line and the «days without km» count. Framework-free
// (no React, no next-intl — the translator is passed in) so the rules are
// unit-tested in node (`dailyKm.test.ts`).

import {
  isDefaultIdleSunday,
  roundKm,
  type VehicleDailyKmDto,
  type VehicleKmCellDto,
  type VehicleStatusSourceValue,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

// ── «Nie jeździ (domyślnie)» (§23.3, decisions 7 / 21) ─────────────────────

/**
 * The cell is a PAST Sunday without a row → the computed `idleDefault` look.
 * A display rule only: the cell keeps `state = null`, so it adds nothing to a
 * Σ, the «uzupełnione» count, «Tylko jeżdżące» or the motion tiles. `todayIso`
 * is the Warsaw business date (`todayIso()` of `lib/format/week`, the same
 * predicate the board's lock uses). Delegates to the shared rule.
 */
export function isIdleDefaultCell(
  cell: Pick<VehicleKmCellDto, 'date' | 'state'>,
  todayIso: string,
): boolean {
  return isDefaultIdleSunday(cell.date, todayIso, cell.state != null);
}

// ── Sums (decision 10) ──────────────────────────────────────────────────────

/**
 * Σ km of the `drove` cells / rows, rounded to 0,1 (`roundKm`: one-decimal
 * values drift in float — `0.1 + 0.2`; identity on whole numbers). `idle`,
 * empty cells and `idleDefault` Sundays (no row) add nothing.
 */
export function sumDroveKm(
  cells: readonly Pick<VehicleKmCellDto, 'state' | 'km'>[],
): number {
  return roundKm(
    cells.reduce(
      (sum, c) => sum + (c.state === 'drove' ? (c.km ?? 0) : 0),
      0,
    ),
  );
}

/** Σ of already-summed km (rows → group / tile), rounded to 0,1. */
export function sumKm(values: readonly number[]): number {
  return roundKm(values.reduce((sum, v) => sum + v, 0));
}

// ── Record source (§23.4, decision 23) ──────────────────────────────────────

/** `source` → the `weryfikator.km.source.*` label key. */
const SOURCE_LABEL_KEY: Record<VehicleStatusSourceValue, string> = {
  manual: 'source.manual',
  gps: 'source.gps',
  gps_import: 'source.gpsImport',
};

type Translate = (key: string, values?: Record<string, string>) => string;

/**
 * «Źródło: GPS (import) · Anna Nowak · 07.11.2026, 08:14» — `null` for a cell
 * without a row (nothing recorded, incl. an `idleDefault` Sunday) or without a
 * `source`. The author is dropped (`source.lineNoAuthor`) when unknown: a `gps`
 * row has no user, a deleted user leaves `notedBy` null, and the api never
 * sends it to a carrier. `t` is `useTranslations('weryfikator.km')`;
 * `formatWhen` prints the `updatedAt` instant (`formatDateTime`).
 *
 * Internal boards only — the caller decides (`showSource`, §23.0 V6).
 */
export function kmSourceLine(
  cell: Pick<VehicleKmCellDto, 'state' | 'source' | 'notedBy' | 'updatedAt'>,
  t: Translate,
  formatWhen: (iso: string | null | undefined) => string,
): string | null {
  if (cell.state == null || !cell.source) return null;
  const label = t(SOURCE_LABEL_KEY[cell.source]);
  const when = formatWhen(cell.updatedAt);
  const who = cell.notedBy?.name?.trim();
  return who
    ? t('source.line', { label, who, when })
    : t('source.lineNoAuthor', { label, when });
}

/** A native multi-line `title`: the non-empty parts joined by `\n`. */
export function joinTitle(
  parts: readonly (string | null | undefined | false)[],
): string | undefined {
  const lines = parts.filter((p): p is string => typeof p === 'string' && p !== '');
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * The cell `title` lines after the low-km text (which `<KmCell>` prepends):
 *  - `idleDefault` — «Niedziela bez wpisu — domyślnie …» (§23.3), plus «Kliknij,
 *    aby wpisać przebieg…» where the cell opens the editor (`editable`);
 *  - `showSource` — the record-source line (§23.4), LAST. Internal boards only:
 *    the carrier's board and the wyjazd calendar never pass it (§23.0 V6).
 */
export function kmCellTitle(
  cell: Pick<VehicleKmCellDto, 'state' | 'source' | 'notedBy' | 'updatedAt'>,
  opts: { idleDefault: boolean; editable: boolean; showSource: boolean },
  t: Translate,
  formatWhen: (iso: string | null | undefined) => string,
): string | undefined {
  return joinTitle([
    opts.idleDefault ? t('cell.idleDefaultTitle') : null,
    opts.idleDefault && opts.editable ? t('cell.idleDefaultEditHint') : null,
    opts.showSource ? kmSourceLine(cell, t, formatWhen) : null,
  ]);
}

/** A history row (`GET /vehicles/:id/daily-km`) as a board cell. */
export function historyRowToCell(row: VehicleDailyKmDto): VehicleKmCellDto {
  return {
    date: row.date.slice(0, 10),
    state: row.state,
    km: row.km,
    notes: row.notes,
    guaranteeDay: row.guaranteeDay,
    lowKm: row.lowKm,
    explanation: row.explanation,
    source: row.source,
    notedBy: row.notedBy,
    updatedAt: row.updatedAt,
  };
}

// ── Save refusals ───────────────────────────────────────────────────────────

/**
 * `PUT /vehicles/:id/daily-km` refused the km for more than one decimal — the
 * shared Zod refine `km_one_decimal` (docs/34 stage 1), on the wire as the
 * RFC 7807 field error `errors.km`. The editor's own parser refuses such input
 * first; this keeps a stale client / a bypassed parser readable («Maksymalnie
 * jedna cyfra po przecinku», `input.decimals`) instead of the generic failure.
 */
export function isKmOneDecimalError(err: unknown): boolean {
  if (!(err instanceof ApiResponseError)) return false;
  const errors = err.data?.errors;
  return (
    typeof errors === 'object' &&
    errors !== null &&
    (errors as Record<string, unknown>).km === 'km_one_decimal'
  );
}

// ── «Nie wpisano przebiegu» (MarkReturnedDialog, §7.10) ─────────────────────

/**
 * Past days of `days` with no km row — the «zjechał» dialog's hint. A past
 * Sunday without a row is «nie jeździ (domyślnie)» and settles as 0 km (docs/34
 * §11 answer (b)), so it is NOT missing; today and future days are locked on
 * the board and never counted.
 */
export function countMissingKmDays(
  days: readonly string[],
  recordedDates: ReadonlySet<string>,
  todayIso: string,
): number {
  return days.filter((d) => {
    if (d >= todayIso) return false;
    const recorded = recordedDates.has(d);
    return !recorded && !isDefaultIdleSunday(d, todayIso, recorded);
  }).length;
}
