/**
 * «Wyjazd przywrócony» — an admin restored an automatically cancelled wyjazd
 * («Przywróć», `POST /delegations/:id/restore`; docs/33 §4.2, decisions 3, 13;
 * design docs/22 §7.4, wording docs/14 §22.3 / §22.8). One mail to each of:
 * the carrier (login mailbox), its opiekun, and the wyjazd's planista — the
 * vehicle's CURRENT planista, whom the restore wrote into
 * `Delegation.plannerId`.
 *
 * The point of the mail is decision 13: the wyjazd is «Zgłoszony» again and
 * «nie zostanie anulowany automatycznie» — said in the lead, not only in the
 * badge. The dates are not changed by the restore (the 48 h rule still counts
 * from the original zgłoszenie) — the Note says so. Badge `neutral`
 * «Przywrócony» (docs/14 U3: the restored chip is neutral). The internal copy
 * names the carrier and the planista. No Gmail thread key.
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

export interface DelegationRestoredProps {
  audience: DelegationNoticeAudience;
  /** Greeting name — `User.name` → login. */
  recipientName: string;
  trip: DelegationMailTrip;
  /** «dd.MM.yyyy» — the Warsaw day of the automatic cancel, `null` if unknown. */
  cancelledOn: string | null;
  /** «dd.MM.yyyy» — the Warsaw day of the restore. */
  restoredOn: string;
  /** The wyjazd's planista after the restore — internal copy only; `null` = none. */
  plannerName: string | null;
  /** Absolute URL of the recipient's trip list; `null` → no CTA. */
  listUrl: string | null;
}

export const RESTORED_OVERLINE = 'Wyjazd';
export const RESTORED_TITLE = 'Wyjazd przywrócony';
/** The chip word of docs/14 §22.1 (U4). */
export const RESTORED_STATUS = 'Przywrócony';
/** The full phrase of docs/14 §22.1 / §22.8 — the reason the mail exists. */
export const RESTORED_NO_AUTO_CANCEL =
  'Przywrócony — nie zostanie anulowany automatycznie, nawet jeśli znowu nie wyruszy w terminie.';
export const RESTORED_DATES_KEPT =
  'Data wyjazdu i data zgłoszenia się nie zmieniają — reguła 48 h liczy się od pierwotnego zgłoszenia.';
export const TRIP_LABEL_PLANNER = 'Planista';

const BADGE_TONE: Tone = 'neutral';

/** «Wyjazd przywrócony: WGM1234 · 117». */
export function delegationRestoredSubject(props: Pick<DelegationRestoredProps, 'trip'>): string {
  return `${RESTORED_TITLE}: ${formatVehicleLabel(props.trip)}`;
}

/** What happened — one sentence with the two dates. */
export function restoredLead(
  props: Pick<DelegationRestoredProps, 'trip' | 'cancelledOn' | 'restoredOn'>,
): string {
  const cancelled = props.cancelledOn ? ` ${props.cancelledOn}` : '';
  return (
    `Wyjazd ciągnika ${formatVehicleLabel(props.trip)}, anulowany automatycznie${cancelled}, ` +
    `został przywrócony ${props.restoredOn} i ma znowu status „Zgłoszony”.`
  );
}

/** The internal copy adds the planista of the restored wyjazd. */
function extraRows(
  props: Pick<DelegationRestoredProps, 'audience' | 'plannerName'>,
): Array<readonly [string, string]> {
  return props.audience === 'internal' && props.plannerName
    ? [[TRIP_LABEL_PLANNER, props.plannerName]]
    : [];
}

export function DelegationRestoredEmail(props: DelegationRestoredProps): React.ReactElement {
  const { audience, recipientName, trip, listUrl } = props;
  return (
    <MailLayout
      preview={`${RESTORED_TITLE} — ${formatVehicleLabel(trip)}`}
      overline={RESTORED_OVERLINE}
      title={RESTORED_TITLE}
      badge={{ tone: BADGE_TONE, label: RESTORED_STATUS }}
      {...(listUrl ? { cta: { href: listUrl, label: DELEGATION_LIST_CTA } } : {})}
      note={RESTORED_DATES_KEPT}
    >
      <Paragraph>Witaj {recipientName},</Paragraph>
      <Paragraph>{restoredLead(props)}</Paragraph>
      <Paragraph>
        <strong>{RESTORED_NO_AUTO_CANCEL}</strong>
      </Paragraph>
      <TripSection trip={trip} audience={audience} extraRows={extraRows(props)} />
    </MailLayout>
  );
}

/** Plain-text twin — the same sentences, wyjazd block, CTA link and Note. */
export function buildDelegationRestoredText(props: DelegationRestoredProps): string {
  const lines: string[] = [
    `${RESTORED_TITLE} — ${RESTORED_STATUS}`,
    '',
    `Witaj ${props.recipientName},`,
    restoredLead(props),
    RESTORED_NO_AUTO_CANCEL,
    '',
    ...tripTextLines(props.trip, props.audience, extraRows(props)),
    '',
  ];
  if (props.listUrl) lines.push(`${DELEGATION_LIST_CTA}: ${props.listUrl}`, '');
  lines.push(RESTORED_DATES_KEPT);
  return lines.join('\n');
}

export default DelegationRestoredEmail;
