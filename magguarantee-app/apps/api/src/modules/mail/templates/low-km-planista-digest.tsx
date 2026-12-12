/**
 * «Dni poniżej progu» — the daily digest to a PLANISTA of his vehicles' low-km
 * days that still have no explanation (docs/31 §3 п. 10–12, §5.4; design
 * docs/22-email-design.md §7 row `low-km-planista-digest`). Sent by the
 * `low-km-alert` cron (13:00 Europe/Warsaw) to the planista's personal
 * `User.email`; repeats every day until each listed day is explained.
 *
 *  - overline «Przebiegi», H1 «Dni poniżej progu»; the badge is the counter
 *    «{n} dni poniżej progu» in `warning` — a to-do, not a failure (the red
 *    accent of the mail stays the CTA, docs/22 §1);
 *  - one `DataSection` per VEHICLE (heading = `formatVehicleLabel` — «WGM1234
 *    · 117», the plate alone without a side number; docs/32, docs/22 §7.2 —
 *    was «{plate} · bok {side}» until 2026-11-05, side first until
 *    2026-11-19), first row «Przewoźnik»,
 *    then one `FieldRow` per day
 *    «{dd.MM.yyyy} ({Pn…Sb})» → «{km} km», by date (the caller sorts); km in
 *    the Polish format — fractional since docs/34: «632,7 km», whole numbers
 *    without «,0» (`_km-format.ts`);
 *  - ONE CTA «Otwórz przebiegi» → `/planista/moje-pojazdy` (his km board,
 *    where «Wyjaśnij» lives) and a Note with the rule, the threshold read from
 *    `app_config` (never hard-coded). No Gmail thread key.
 */
import * as React from 'react';

import { formatVehicleLabel } from '@magguarantee/shared';

import { plDateFromIso } from './_document-labels';
import { formatKmPlWithUnit } from './_km-format';
import { DataSection, FieldRow, MailLayout, Paragraph } from './MailLayout';
import type { Tone } from './_theme';

/** One low-km day of a vehicle. */
export interface LowKmPlanistaDay {
  /** `YYYY-MM-DD` (the `vehicle_daily_km.date` calendar day). */
  date: string;
  /** Recorded km of the `drove` day — below the threshold, may be 0; fractional (docs/34). */
  km: number;
}

/** One vehicle — a `DataSection` of the mail. */
export interface LowKmPlanistaVehicle {
  plateNumber: string;
  /** `Vehicle.sideNumber`, `null` when unset. */
  sideNumber: string | null;
  carrierName: string;
  /** Ascending by date. */
  days: LowKmPlanistaDay[];
}

export interface LowKmPlanistaDigestProps {
  /** Planista display name (greeting). */
  planistaName: string;
  /** `app_config.km_low_threshold` at the time of the run. */
  thresholdKm: number;
  /** The vehicles with unexplained low-km days, in display order. */
  vehicles: LowKmPlanistaVehicle[];
  /** `${APP_URL}/planista/moje-pojazdy`. */
  boardUrl: string;
}

export const LOW_KM_OVERLINE = 'Przebiegi';
export const LOW_KM_TITLE = 'Dni poniżej progu';
export const LOW_KM_PLANISTA_CTA = 'Otwórz przebiegi';

/** Badge tone — a reminder to act, not an error. */
const LOW_KM_BADGE_TONE: Tone = 'warning';

const LEAD =
  'Te dni Twoich pojazdów z ostatnich 7 dni są poniżej progu i nie mają jeszcze wyjaśnienia. ' +
  'Dodaj wyjaśnienie na tablicy przebiegów — przycisk „Wyjaśnij” przy podświetlonym dniu.';

/**
 * Weekday abbreviations of the km board's column headers (web
 * `weryfikator.km.weekday.*`), indexed by `Date#getUTCDay()` (0 = Sunday).
 */
const WEEKDAY_SHORT = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb'] as const;

/** «1 dzień», otherwise «N dni» — Polish has a single plural form for «dzień». */
export function lowKmDaysLabel(n: number): string {
  return n === 1 ? '1 dzień' : `${n} dni`;
}

/** Total number of listed days. */
export function lowKmDayCount(props: Pick<LowKmPlanistaDigestProps, 'vehicles'>): number {
  return props.vehicles.reduce((n, v) => n + v.days.length, 0);
}

/** Title badge — «{n} dni poniżej progu». */
export function lowKmPlanistaBadge(
  props: Pick<LowKmPlanistaDigestProps, 'vehicles'>,
): { tone: Tone; label: string } {
  return {
    tone: LOW_KM_BADGE_TONE,
    label: `${lowKmDaysLabel(lowKmDayCount(props))} poniżej progu`,
  };
}

/** Subject line — «Dni poniżej progu: {n} dni do wyjaśnienia». */
export function lowKmPlanistaSubject(props: Pick<LowKmPlanistaDigestProps, 'vehicles'>): string {
  return `${LOW_KM_TITLE}: ${lowKmDaysLabel(lowKmDayCount(props))} do wyjaśnienia`;
}

/** `2026-11-03` → «03.11.2026 (Wt)» (string + UTC arithmetic — no timezone). */
export function lowKmDayLabel(iso: string): string {
  const weekday = new Date(`${iso.slice(0, 10)}T00:00:00.000Z`).getUTCDay();
  const short = Number.isNaN(weekday) ? undefined : WEEKDAY_SHORT[weekday];
  return short ? `${plDateFromIso(iso)} (${short})` : plDateFromIso(iso);
}

/** The rule in one sentence, with the configured threshold. */
export function lowKmPlanistaNote(thresholdKm: number): string {
  return (
    `Dzień poniżej progu to dzień gwarancyjny, w którym auto jechało, ale przejechało mniej niż ` +
    `${thresholdKm} km; przypomnienie przychodzi codziennie, dopóki dzień nie zostanie wyjaśniony.`
  );
}

/** «632,7 km» — Polish format, fractional km since docs/34 (`_km-format.ts`). */
function kmText(km: number): string {
  return formatKmPlWithUnit(km);
}

export function LowKmPlanistaDigestEmail(props: LowKmPlanistaDigestProps): React.ReactElement {
  const { planistaName, thresholdKm, vehicles, boardUrl } = props;
  const badge = lowKmPlanistaBadge(props);
  return (
    <MailLayout
      preview={`${LOW_KM_TITLE} — ${lowKmDaysLabel(lowKmDayCount(props))} do wyjaśnienia`}
      overline={LOW_KM_OVERLINE}
      title={LOW_KM_TITLE}
      badge={badge}
      cta={{ href: boardUrl, label: LOW_KM_PLANISTA_CTA }}
      note={lowKmPlanistaNote(thresholdKm)}
    >
      <Paragraph>Witaj {planistaName},</Paragraph>
      <Paragraph>{LEAD}</Paragraph>

      {vehicles.map((v, i) => (
        <DataSection key={`${v.plateNumber}-${i}`} heading={formatVehicleLabel(v)}>
          <FieldRow label="Przewoźnik" value={v.carrierName} />
          {v.days.map((d) => (
            <FieldRow key={d.date} label={lowKmDayLabel(d.date)} value={kmText(d.km)} />
          ))}
        </DataSection>
      ))}
    </MailLayout>
  );
}

/** Plain-text fallback — the same vehicle headings, day rows, CTA and Note. */
export function buildLowKmPlanistaText(props: LowKmPlanistaDigestProps): string {
  const lines: string[] = [
    `${LOW_KM_TITLE} — ${lowKmPlanistaBadge(props).label}`,
    '',
    `Witaj ${props.planistaName},`,
    LEAD,
    '',
  ];
  for (const v of props.vehicles) {
    lines.push(`${formatVehicleLabel(v)} — ${v.carrierName}:`);
    for (const d of v.days) {
      lines.push(`  - ${lowKmDayLabel(d.date)} — ${kmText(d.km)}`);
    }
    lines.push('');
  }
  lines.push(`${LOW_KM_PLANISTA_CTA}: ${props.boardUrl}`, '', lowKmPlanistaNote(props.thresholdKm));
  return lines.join('\n');
}

export default LowKmPlanistaDigestEmail;
