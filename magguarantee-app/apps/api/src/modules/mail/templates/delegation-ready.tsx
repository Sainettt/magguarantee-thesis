/**
 * "Order issued" notification. Sent to the carrier when an eksport marks the
 * outing `gotowy` (`DelegationsService.markReady`).
 *
 * ⚠️ REWRITE 2026-07-30 — the mail used to announce «Ciągnik gotowy do
 * wyjazdu», which said nothing about WHY the outing moved. What actually
 * happened is that the eksport found a ładunek and issued a zlecenie in
 * SpedTrans, so that is what the mail says now, with the order number as the
 * hero element (`CodePanel` — this is the number the carrier quotes back).
 *
 * The status name («Załadowany») is stated plainly so the mail and the app use
 * the same word. Per the product decision the mail does NOT editorialise about
 * that status being a documentary rather than a physical state.
 *
 * The tractor — preview, lead sentence, «Ciągnik» row and the subject /
 * plain text in `MailService` — is `formatVehicleLabel` («WGM1234 · 117»,
 * docs/32 / docs/22 §7.2); the carrier sees the side number too (D5).
 *
 * Design: docs/22-email-design.md.
 */
import * as React from 'react';

import { formatVehicleLabel } from '@magguarantee/shared';

import { eyebrowStyle } from './_theme';
import {
  Block,
  CodePanel,
  DataSection,
  FieldRow,
  MailLayout,
  Paragraph,
} from './MailLayout';

export interface DelegationReadyProps {
  carrierName: string;
  plateNumber: string;
  /**
   * `Vehicle.sideNumber` (docs/32). Optional: a job queued before the field
   * existed renders the plate alone.
   */
  sideNumber?: string | null;
  /** Pre-formatted departure: "dd.MM.yyyy HH:mm · <country> <postal>". */
  departure: string;
  /** SpedTrans order number — mandatory on the forward `gotowy` flip. */
  spedOrderNumber: string;
}

export function DelegationReadyEmail({
  carrierName,
  plateNumber,
  sideNumber,
  departure,
  spedOrderNumber,
}: DelegationReadyProps): React.ReactElement {
  const vehicle = formatVehicleLabel({ plateNumber, sideNumber });
  return (
    <MailLayout
      preview={`Zlecenie ${spedOrderNumber} — ciągnik ${vehicle}`}
      overline="Wyjazd"
      title="Zlecenie wystawione"
      badge={{ tone: 'success', label: 'Załadowany' }}
    >
      <Paragraph>Witaj {carrierName},</Paragraph>
      <Paragraph>
        Znaleźliśmy ładunek dla ciągnika <strong>{vehicle}</strong> i
        wystawiliśmy zlecenie w SpedTrans.
      </Paragraph>

      <Block pad="4px 32px 6px 32px">
        <p style={eyebrowStyle}>Nr zlecenia ze spedu</p>
      </Block>
      <CodePanel
        value={spedOrderNumber}
        variant="light"
        size={18}
        letterSpacing={1}
      />

      <Paragraph>
        W systemie wyjazd ma teraz status <strong>„Załadowany”</strong>.
      </Paragraph>

      <DataSection heading="Wyjazd">
        <FieldRow label="Ciągnik" value={vehicle} />
        <FieldRow label="Wyjazd" value={departure} />
      </DataSection>
    </MailLayout>
  );
}

export default DelegationReadyEmail;
