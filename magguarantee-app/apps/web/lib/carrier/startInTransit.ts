// «Teraz w trasie» of the carrier «Start» (docs/14 §27.5.2, docs/42 stage 5):
// the trips in `w_trasie` — the SAME query as item 3 of «Wymaga uwagi»
// (`START_IN_TRANSIT_FILTERS`, one cache entry under `DELEGATIONS_KEY`), up to
// five rows, each a link to the trip card (`?open={id}`); past five — «Wszystkie
// w trasie ({count})» to the filtered «Wyjazdy». The count is the page size
// with a «+» when the api has more (`nextCursor`): «200+».
//
// Pure, framework-free, unit-tested (`startInTransit.test.ts`).

import type { DelegationFilters } from '@magguarantee/shared';

import { delegationOpenHref } from '@/lib/delegations/openParam';

import { CARRIER_IN_TRANSIT_LIST_HREF, type StartVehicleFacts } from './startAttention';
import { dayMonthOfDate, dayMonthOfInstant } from './startDates';

/** The one `w_trasie` read of Start (both blocks share its cache entry). */
export const START_IN_TRANSIT_FILTERS = {
  status: 'w_trasie',
  limit: 200,
} as const satisfies DelegationFilters;

/** Rows shown before «Wszystkie w trasie». */
export const START_IN_TRANSIT_ROWS = 5;

/** A `w_trasie` trip (`DelegationDto`). */
export interface InTransitSource {
  id: string;
  vehicle: StartVehicleFacts | null;
  driver: { firstName: string; lastName: string } | null;
  driverNameSnapshot: string | null;
  departureAt: string;
  plannedReturnAt: string;
  returnOverdue?: boolean;
}

export interface InTransitRow {
  id: string;
  /** The trip card on «Wyjazdy». */
  href: string;
  vehicle: StartVehicleFacts | null;
  /** «Imię Nazwisko», the snapshot as a fallback, «—» without either. */
  driver: string;
  /** «DD.MM» of the departure (a true instant — the local day). */
  since: string;
  /** «DD.MM» of the planned return (a calendar day). */
  planned: string;
  /** The raw `YYYY-MM-DD` of the planned return — the «Powrót opóźniony» chip's `title`. */
  plannedReturnAt: string;
  returnOverdue: boolean;
}

export interface InTransitView {
  rows: InTransitRow[];
  /** Trips on the page. */
  count: number;
  /** `count`, or `count+` when the api holds more («200+»). */
  countLabel: string;
  /** «Wszystkie w trasie ({count})» — only past the five rows. */
  allHref: string | null;
}

/** The driver of a trip, as the «Wyjazdy» card prints him. */
export function tripDriverName(d: Pick<InTransitSource, 'driver' | 'driverNameSnapshot'>): string {
  return d.driver ? `${d.driver.firstName} ${d.driver.lastName}` : (d.driverNameSnapshot ?? '—');
}

export function inTransitView(page: {
  items: readonly InTransitSource[];
  nextCursor: string | null;
}): InTransitView {
  const count = page.items.length;
  const more = page.nextCursor !== null;
  return {
    rows: page.items.slice(0, START_IN_TRANSIT_ROWS).map((d) => ({
      id: d.id,
      href: delegationOpenHref(d.id),
      vehicle: d.vehicle,
      driver: tripDriverName(d),
      since: dayMonthOfInstant(d.departureAt),
      planned: dayMonthOfDate(d.plannedReturnAt),
      plannedReturnAt: d.plannedReturnAt,
      returnOverdue: d.returnOverdue === true,
    })),
    count,
    countLabel: more ? `${count}+` : String(count),
    allHref: count > START_IN_TRANSIT_ROWS || more ? CARRIER_IN_TRANSIT_LIST_HREF : null,
  };
}
