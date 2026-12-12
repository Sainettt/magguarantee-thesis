/**
 * "New wyjazd announced" confirmation receipt. Sent to the CARRIER when they
 * register a delegation (`DelegationsService.add`).
 *
 * Single audience since 2026-08-07: the internal heads-up (opiekun, planista,
 * dyspozytorzy) went back to the Google Chat space, so the former
 * `forCarrier` / `carrierName` props — which only served the internal
 * flavour — were dropped. See docs/16-jobs-and-integrations.md
 * #google-chat-notifications. Design: docs/22-email-design.md.
 *
 * The tractor — preview, «Ciągnik» row and the subject / plain text in
 * `MailService` — is `formatVehicleLabel` («WGM1234 · 117», docs/32 / docs/22
 * §7.2); the carrier sees the side number too (D5).
 */
import * as React from 'react';

import { formatVehicleLabel } from '@magguarantee/shared';

import { DataSection, FieldRow, MailLayout, Paragraph } from './MailLayout';

export interface DelegationAnnouncedProps {
  plateNumber: string;
  /**
   * `Vehicle.sideNumber` (docs/32). Optional: a job queued before the field
   * existed renders the plate alone.
   */
  sideNumber?: string | null;
  driverName: string;
  /** Pre-formatted departure: "dd.MM.yyyy HH:mm · <country> <postal>". */
  departure: string;
  /** Pre-formatted planned return: "dd.MM.yyyy · <country> <postal>". */
  plannedReturn: string;
}

export function DelegationAnnouncedEmail({
  plateNumber,
  sideNumber,
  driverName,
  departure,
  plannedReturn,
}: DelegationAnnouncedProps): React.ReactElement {
  const vehicle = formatVehicleLabel({ plateNumber, sideNumber });
  return (
    <MailLayout
      preview={`Wyjazd ${vehicle} — ${departure}`}
      overline="Wyjazd"
      title="Nowy wyjazd zgłoszony"
    >
      <Paragraph>
        Twój wyjazd został zarejestrowany w systemie MAGGuarantee.
      </Paragraph>

      <DataSection heading="Szczegóły wyjazdu">
        <FieldRow label="Ciągnik" value={vehicle} />
        <FieldRow label="Kierowca" value={driverName} />
        <FieldRow label="Wyjazd" value={departure} />
        <FieldRow label="Planowany powrót" value={plannedReturn} />
      </DataSection>
    </MailLayout>
  );
}

export default DelegationAnnouncedEmail;
