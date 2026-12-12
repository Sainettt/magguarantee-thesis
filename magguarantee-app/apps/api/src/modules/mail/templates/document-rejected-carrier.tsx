/**
 * «Dokument odrzucony» — to the CARRIER when a verifier rejects a file he
 * uploaded (docs/30 §3 decision A: mail on rejection only, with the reason;
 * none on approval). Design: docs/22-email-design.md §7 row
 * `document-rejected-carrier` + §7.1.
 *
 *  - badge `danger` «Dokument odrzucony»; H1 = the document type
 *    («Ubezpieczenie/OCP», «Umowa GPS», …);
 *  - `DataSection` «Dokument»: Rodzaj · Ciągnik / Naczepa / Kierowca (fleet
 *    files only — a tractor by `formatVehicleLabel` «WX 11113 · 117» (docs/32,
 *    docs/22 §7.2), a trailer by plate, a driver by full name) · Plik · Ważny
 *    do (only when the file has a date) · Przesłano;
 *  - «Powód odrzucenia» — the verifier's text verbatim (`pre-line`), the same
 *    heading as `carrier-decision` (one formulation in the whole product);
 *  - CTA «Prześlij poprawiony dokument» → `/carrier/dokumenty` only for a
 *    carrier holding `carrier_documents.add`; otherwise a `Note` sending him
 *    to his opiekun (the caller decides — `uploadUrl`).
 */
import * as React from 'react';

import { DECISION_COMMENT_HEADING, LabelledTextBlock } from './_decision-copy';
import { DataSection, FieldRow, MailLayout, Paragraph } from './MailLayout';

export interface DocumentRejectedCarrierProps {
  /** The document type label (H1 + «Rodzaj»), e.g. `Umowa GPS`. */
  documentLabel: string;
  /**
   * The fleet entity the file belongs to — `{ label: 'Ciągnik', value:
   * formatVehicleLabel(vehicle) }` (built by the caller), a trailer's plate, a
   * driver's name;
   * `null` for a company document.
   */
  entity: { label: string; value: string } | null;
  /** Original file name as uploaded. */
  fileName: string;
  /** Expiry of the file, `dd.MM.yyyy`; `null` when the file has none. */
  expiresAt: string | null;
  /** Upload day (Europe/Warsaw), `dd.MM.yyyy`. */
  uploadedAt: string;
  /** The verifier's reason, verbatim (trimmed by the api). */
  reason: string;
  /**
   * `${APP_URL}/carrier/dokumenty` when the carrier may upload documents
   * himself (`carrier_documents.add`); `null` → no CTA, the opiekun note.
   */
  uploadUrl: string | null;
}

export const DOCUMENT_REJECTED_BADGE = 'Dokument odrzucony';
export const DOCUMENT_REJECTED_CTA = 'Prześlij poprawiony dokument';
export const DOCUMENT_REJECTED_NOTE =
  'Aby przesłać poprawiony dokument, skontaktuj się ze swoim opiekunem.';
/** Same wording as the rejected-wniosek mail and the web dialog (docs/22 §7.1). */
export const DOCUMENT_REJECT_REASON_HEADING = DECISION_COMMENT_HEADING.ODRZUCONO;

const LEAD =
  'Dokument przesłany przez Ciebie do MAGGuarantee nie został zatwierdzony. Poniżej powód odrzucenia.';

/** Subject line — carries the document and, for fleet files, its entity. */
export function documentRejectedSubject(
  props: Pick<DocumentRejectedCarrierProps, 'documentLabel' | 'entity'>,
): string {
  const entity = props.entity ? ` (${props.entity.value})` : '';
  return `Dokument odrzucony: ${props.documentLabel}${entity}`;
}

export function DocumentRejectedCarrierEmail({
  documentLabel,
  entity,
  fileName,
  expiresAt,
  uploadedAt,
  reason,
  uploadUrl,
}: DocumentRejectedCarrierProps): React.ReactElement {
  return (
    <MailLayout
      preview={`${documentLabel} — ${DOCUMENT_REJECTED_BADGE}`}
      overline="Dokumenty"
      title={documentLabel}
      badge={{ tone: 'danger', label: DOCUMENT_REJECTED_BADGE }}
      cta={uploadUrl ? { href: uploadUrl, label: DOCUMENT_REJECTED_CTA } : undefined}
      note={uploadUrl ? undefined : DOCUMENT_REJECTED_NOTE}
    >
      <Paragraph>{LEAD}</Paragraph>

      <DataSection heading="Dokument">
        <FieldRow label="Rodzaj" value={documentLabel} />
        {entity ? <FieldRow label={entity.label} value={entity.value} /> : null}
        <FieldRow label="Plik" value={fileName} />
        {expiresAt ? <FieldRow label="Ważny do" value={expiresAt} /> : null}
        <FieldRow label="Przesłano" value={uploadedAt} />
      </DataSection>

      <LabelledTextBlock heading={DOCUMENT_REJECT_REASON_HEADING} text={reason} />
    </MailLayout>
  );
}

/** Plain-text fallback — the same rows, heading and CTA / note as the html. */
export function buildDocumentRejectedText(props: DocumentRejectedCarrierProps): string {
  const lines = [
    `${DOCUMENT_REJECTED_BADGE}: ${props.documentLabel}`,
    '',
    LEAD,
    '',
    `Rodzaj: ${props.documentLabel}`,
    ...(props.entity ? [`${props.entity.label}: ${props.entity.value}`] : []),
    `Plik: ${props.fileName}`,
    ...(props.expiresAt ? [`Ważny do: ${props.expiresAt}`] : []),
    `Przesłano: ${props.uploadedAt}`,
    '',
    `${DOCUMENT_REJECT_REASON_HEADING}:`,
    props.reason,
    '',
    props.uploadUrl
      ? `${DOCUMENT_REJECTED_CTA}: ${props.uploadUrl}`
      : DOCUMENT_REJECTED_NOTE,
  ];
  return lines.join('\n');
}

export default DocumentRejectedCarrierEmail;
