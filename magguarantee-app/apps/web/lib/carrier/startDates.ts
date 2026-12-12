// Dates on the carrier «Start» (docs/14 §27.5, docs/42 stage 5): «DD.MM», as in
// the §27.5 sketch («minął termin wyjazdu (08.12)», «od 02.12 · powrót 06.12»).
// Two readings, the same split as `lib/format/numbers.ts` («Wall-clock /
// date-only»):
//   - a calendar day `YYYY-MM-DD` (`deadlineAt`, `plannedReturnAt`) or a
//     wall-clock value labelled UTC (`actualDepartureAt`, `actualReturnAt`) —
//     the raw date part, never shifted by the viewer's offset;
//   - a true instant (`departureAt`) — the viewer's local day, like
//     `formatDateTime` everywhere in the portal.
// Polish digits in both languages, like every other date of the portal.
//
// Pure, framework-free; pinned by `startAttention.test.ts` / `startInTransit.test.ts`.

import { formatDayMonth } from '@/lib/format/week';

const PL_DAY_MONTH = new Intl.DateTimeFormat('pl-PL', { day: '2-digit', month: '2-digit' });

/** «DD.MM» of a `YYYY-MM-DD` day or of a wall-clock-labelled-UTC ISO — the raw date part. */
export function dayMonthOfDate(iso: string): string {
  return formatDayMonth(iso.slice(0, 10));
}

/** «DD.MM» of a true instant — the viewer's local day. */
export function dayMonthOfInstant(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? dayMonthOfDate(iso) : PL_DAY_MONTH.format(date);
}
