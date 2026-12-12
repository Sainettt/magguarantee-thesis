/**
 * Polish km figure for the mails (docs/34 decisions 3, 10; docs/22 — the
 * `low-km-planista-digest` day rows): daily km are fractional with one decimal
 * since 2026-11-09 and print the Polish way — decimal comma, whole numbers
 * without `,0`, Polish digit grouping for big values:
 *
 *   632.7 → «632,7»   312 → «312»   0 → «0»   12345.6 → «12 345,6»
 *
 * `Intl` with the `pl-PL` locale (Node ships full ICU) — the same rules the web
 * uses, so a mail and the km board print a day identically. At most one
 * decimal (the column is DECIMAL(7,1)); a non-finite value prints as «—».
 */
const KM_PL = new Intl.NumberFormat('pl-PL', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

/** `632.7` → «632,7» (no unit). */
export function formatKmPl(km: number): string {
  return Number.isFinite(km) ? KM_PL.format(km) : '—';
}

/** `632.7` → «632,7 km». */
export function formatKmPlWithUnit(km: number): string {
  return `${formatKmPl(km)} km`;
}
