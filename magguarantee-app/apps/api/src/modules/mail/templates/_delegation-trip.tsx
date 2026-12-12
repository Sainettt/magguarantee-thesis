/**
 * The wyjazd block shared by the docs/33 delegation notices
 * (`delegation-auto-cancelled`, `delegation-restored`; docs/22 §7.4): one
 * `DataSection` per wyjazd, its heading the tractor — `formatVehicleLabel`
 * («WGM1234 · 117», the plate alone without a side number; docs/22 §7.2) —
 * then «Przewoźnik» (internal audience only), «Zgłoszony wyjazd» and
 * «Kierowca». One helper renders the HTML rows and their plain-text twin, so
 * the two never disagree.
 */
import * as React from 'react';

import { formatVehicleLabel } from '@magguarantee/shared';

import { DataSection, FieldRow } from './MailLayout';

/**
 * Who reads the notice. `carrier` — the carrier's login mailbox; `internal` —
 * the opiekun of the carrier and the planista of the wyjazd (docs/33 §4.1,
 * §4.2). Only the internal copy names the carrier.
 */
export type DelegationNoticeAudience = 'carrier' | 'internal';

/** One wyjazd as the notices print it — every value pre-formatted. */
export interface DelegationMailTrip {
  plateNumber: string;
  /** `Vehicle.sideNumber`, `null` when unset (docs/32). */
  sideNumber: string | null;
  /** Planned departure — «dd.MM.yyyy HH:mm · PL 00-001» (Europe/Warsaw). */
  departure: string;
  /** Driver name snapshot of the wyjazd; `null` → the row is left out. */
  driverName: string | null;
  /** Carrier display name — printed for the internal audience only. */
  carrierName: string;
}

export const TRIP_LABEL_CARRIER = 'Przewoźnik';
export const TRIP_LABEL_DEPARTURE = 'Zgłoszony wyjazd';
export const TRIP_LABEL_DRIVER = 'Kierowca';

/** The `[label, value]` rows of one wyjazd, in display order. */
export function tripRows(
  trip: DelegationMailTrip,
  audience: DelegationNoticeAudience,
): Array<readonly [string, string]> {
  const rows: Array<readonly [string, string]> = [];
  if (audience === 'internal') rows.push([TRIP_LABEL_CARRIER, trip.carrierName]);
  rows.push([TRIP_LABEL_DEPARTURE, trip.departure]);
  if (trip.driverName) rows.push([TRIP_LABEL_DRIVER, trip.driverName]);
  return rows;
}

/** HTML — one `DataSection` headed by the tractor label. */
export function TripSection({
  trip,
  audience,
  extraRows = [],
}: {
  trip: DelegationMailTrip;
  audience: DelegationNoticeAudience;
  /** Rows appended after the standard ones (e.g. «Planista»). */
  extraRows?: ReadonlyArray<readonly [string, string]>;
}): React.ReactElement {
  return (
    <DataSection heading={formatVehicleLabel(trip)}>
      {[...tripRows(trip, audience), ...extraRows].map(([label, value]) => (
        <FieldRow key={label} label={label} value={value} />
      ))}
    </DataSection>
  );
}

/** Plain text — the tractor line, then the rows indented. */
export function tripTextLines(
  trip: DelegationMailTrip,
  audience: DelegationNoticeAudience,
  extraRows: ReadonlyArray<readonly [string, string]> = [],
): string[] {
  return [
    `${formatVehicleLabel(trip)}:`,
    ...[...tripRows(trip, audience), ...extraRows].map(([label, value]) => `  ${label}: ${value}`),
  ];
}

/** CTA label of both notices — the recipient's trip list. */
export const DELEGATION_LIST_CTA = 'Otwórz wyjazdy';
