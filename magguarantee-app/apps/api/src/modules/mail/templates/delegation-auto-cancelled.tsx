/**
 * «Anulowany automatycznie» — the digest of wyjazdy the stale-`zgloszony` cron
 * cancelled this morning (docs/33 §4.1, decisions 1, 4; design docs/22 §7.4,
 * wording docs/14 §22.8). ONE mail per recipient per run, listing that
 * recipient's wyjazdy:
 *
 *  - `carrier` — the carrier's login mailbox, its own wyjazdy. CTA «Otwórz
 *    wyjazdy» → `/carrier/delegations` (docs/14 §22.8); the Note says what to
 *    do: report a new wyjazd, or call the opiekun if it is a mistake;
 *  - `internal` — the carrier's opiekun and the wyjazd's planista
 *    (`Delegation.plannerId`), one mail per person even when both roles hit
 *    the same user. Each wyjazd names its carrier; the CTA opens the trip list
 *    of the recipient's role; the Note points at «Przywróć» (admin).
 *
 * Overline «Wyjazd» (as the other delegation mails), badge `danger` — the
 * cancel is the one danger tone of docs/14 U1/U3. The rule sentence reads the
 * grace window the run used (AppConfig `delegation_stale_grace_working_days`),
 * so a changed value changes the text with it. No Gmail thread key.
 */
import * as React from 'react';

import { formatVehicleLabel } from '@magguarantee/shared';

import { MailLayout, Paragraph } from './MailLayout';
import type { Tone } from './_theme';
import {
  DELEGATION_LIST_CTA,
  TripSection,
  tripTextLines,
  type DelegationMailTrip,
  type DelegationNoticeAudience,
} from './_delegation-trip';

export interface DelegationAutoCancelledProps {
  audience: DelegationNoticeAudience;
  /** Greeting name — `User.name` → login. */
  recipientName: string;
  /** AppConfig `delegation_stale_grace_working_days` of the run (default 1). */
  graceWorkingDays: number;
  /** «dd.MM.yyyy» — the Warsaw day of the run (= `cancelledAt`). */
  cancelledOn: string;
  /** The recipient's wyjazdy cancelled in this run, by planned departure. */
  trips: DelegationMailTrip[];
  /** Absolute URL of the recipient's trip list; `null` → no CTA. */
  listUrl: string | null;
}

export const AUTO_CANCELLED_OVERLINE = 'Wyjazd';
/** The status words of docs/14 §22.1 (U1). */
export const AUTO_CANCELLED_STATUS = 'Anulowany automatycznie';

const BADGE_TONE: Tone = 'danger';

/** H1 — singular for one wyjazd, plural otherwise. */
export function autoCancelledTitle(n: number): string {
  return n === 1 ? 'Wyjazd anulowany automatycznie' : 'Wyjazdy anulowane automatycznie';
}

/** Title badge — the status words; with the count when there are several. */
export function autoCancelledBadge(n: number): { tone: Tone; label: string } {
  return {
    tone: BADGE_TONE,
    label: n === 1 ? AUTO_CANCELLED_STATUS : `Anulowane automatycznie: ${n}`,
  };
}

/**
 * Subject — names the tractor when there is one wyjazd, the count otherwise:
 * «Wyjazd anulowany automatycznie: WGM1234 · 117» /
 * «Wyjazdy anulowane automatycznie: 3».
 */
export function delegationAutoCancelledSubject(
  props: Pick<DelegationAutoCancelledProps, 'trips'>,
): string {
  const [only] = props.trips;
  if (props.trips.length === 1 && only) {
    return `${autoCancelledTitle(1)}: ${formatVehicleLabel(only)}`;
  }
  return `${autoCancelledTitle(props.trips.length)}: ${props.trips.length}`;
}

/**
 * How long a wyjazd may stay «Zgłoszony» — the grace window in words. Grace
 * 1 (the default) is the docs/14 §22 sentence «do końca następnego dnia
 * roboczego po zgłoszonej dacie».
 */
export function staleDeadlinePhrase(graceWorkingDays: number): string {
  if (graceWorkingDays <= 0) return 'do końca zgłoszonego dnia wyjazdu';
  if (graceWorkingDays === 1) {
    return 'do końca następnego dnia roboczego po zgłoszonej dacie wyjazdu';
  }
  return `do końca ${graceWorkingDays}. dnia roboczego po zgłoszonej dacie wyjazdu`;
}

/** Why it was cancelled — one paragraph, singular or plural. */
export function autoCancelledLead(
  props: Pick<DelegationAutoCancelledProps, 'graceWorkingDays' | 'cancelledOn' | 'trips'>,
): string {
  const phrase = staleDeadlinePhrase(props.graceWorkingDays);
  if (props.trips.length === 1) {
    return (
      `Ten wyjazd pozostał w statusie „Zgłoszony” ${phrase} — nie został oznaczony jako ` +
      `załadowany ani jako wyjazd w trasie. Dnia ${props.cancelledOn} system anulował go ` +
      `automatycznie (status „${AUTO_CANCELLED_STATUS}”).`
    );
  }
  return (
    `Te wyjazdy pozostały w statusie „Zgłoszony” ${phrase} — nie zostały oznaczone jako ` +
    `załadowane ani jako wyjazd w trasie. Dnia ${props.cancelledOn} system anulował je ` +
    `automatycznie (status „${AUTO_CANCELLED_STATUS}”).`
  );
}

/** What the reader can do — carrier vs internal. */
export function autoCancelledNote(audience: DelegationNoticeAudience): string {
  if (audience === 'carrier') {
    return (
      'Jeśli ciągnik jest gotowy do pracy, zgłoś nowy wyjazd. ' +
      'Jeśli to pomyłka, skontaktuj się ze swoim opiekunem.'
    );
  }
  return (
    'Wyjazd anulowany automatycznie może przywrócić administrator — przycisk „Przywróć” ' +
    'w karcie wyjazdu. Przywrócony wyjazd nie zostanie już anulowany automatycznie.'
  );
}

export function DelegationAutoCancelledEmail(
  props: DelegationAutoCancelledProps,
): React.ReactElement {
  const { audience, recipientName, trips, listUrl } = props;
  const title = autoCancelledTitle(trips.length);
  return (
    <MailLayout
      preview={`${title} — ${trips.map((t) => formatVehicleLabel(t)).join(', ')}`}
      overline={AUTO_CANCELLED_OVERLINE}
      title={title}
      badge={autoCancelledBadge(trips.length)}
      {...(listUrl ? { cta: { href: listUrl, label: DELEGATION_LIST_CTA } } : {})}
      note={autoCancelledNote(audience)}
    >
      <Paragraph>Witaj {recipientName},</Paragraph>
      <Paragraph>{autoCancelledLead(props)}</Paragraph>
      {trips.map((trip, i) => (
        <TripSection key={`${trip.plateNumber}-${i}`} trip={trip} audience={audience} />
      ))}
    </MailLayout>
  );
}

/** Plain-text twin — the same lead, wyjazd blocks, CTA link and Note. */
export function buildDelegationAutoCancelledText(props: DelegationAutoCancelledProps): string {
  const lines: string[] = [
    `${autoCancelledTitle(props.trips.length)} — ${autoCancelledBadge(props.trips.length).label}`,
    '',
    `Witaj ${props.recipientName},`,
    autoCancelledLead(props),
    '',
  ];
  for (const trip of props.trips) {
    lines.push(...tripTextLines(trip, props.audience), '');
  }
  if (props.listUrl) lines.push(`${DELEGATION_LIST_CTA}: ${props.listUrl}`, '');
  lines.push(autoCancelledNote(props.audience));
  return lines.join('\n');
}

export default DelegationAutoCancelledEmail;
