/**
 * «Terminy ważności dokumentów» — the daily document-expiry digest to the
 * CARRIER (docs/30 §3 rows 7, 9, decision C; design docs/22-email-design.md
 * §7 row `document-expiry-carrier-digest` + §7.1). Sent by the
 * `document-expiry-alert` cron to the carrier's login mailbox, at most once a
 * day, listing his files that reached a deeper expiry stage today.
 *
 *  - overline «Dokumenty», H1 «Terminy ważności dokumentów»; badge by the
 *    worst row: `danger` «Dokumenty nieważne» (a file expired or expires
 *    today), otherwise `warning` «Zbliża się termin»;
 *  - one `DataSection` per DOCUMENT — heading = type + entity («Umowa GPS ·
 *    WX 11113 · 117»; a company document: the type only; a tractor by
 *    `formatVehicleLabel` (docs/32, docs/22 §7.2), a trailer by plate, a driver
 *    by full name) — and one `FieldRow` per file: file
 *    name → `dd.MM.yyyy` + the threshold pill;
 *  - CTA «Otwórz dokumenty» → `/carrier/dokumenty` only for a carrier holding
 *    `carrier_documents.read` (the caller decides — `documentsUrl`), otherwise
 *    a `Note` sending him to his opiekun. No Gmail thread key.
 */
import * as React from 'react';

import {
  DOCUMENT_EXPIRY_OVERLINE,
  DOCUMENT_EXPIRY_TITLE,
  ExpiryValue,
  documentExpiryHeadTone,
  documentsCountLabel,
  expiryValueText,
  type DocumentExpiryBadge,
  type DocumentExpiryFileFields,
} from './_document-expiry';
import { DataSection, FieldRow, MailLayout, Paragraph } from './MailLayout';

/** One file row of a document section. */
export interface DocumentExpiryCarrierFile extends DocumentExpiryFileFields {
  /** Original file name as uploaded. */
  fileName: string;
}

/** One document (entity × type) — a `DataSection` of the mail. */
export interface DocumentExpiryCarrierDocument {
  /** «Umowa GPS · WX 11113 · 117»; a company document: the type only. */
  heading: string;
  files: DocumentExpiryCarrierFile[];
}

export interface DocumentExpiryCarrierDigestProps {
  /** Carrier display name (greeting). */
  carrierName: string;
  /** The due documents, most urgent first. */
  documents: DocumentExpiryCarrierDocument[];
  /**
   * `${APP_URL}/carrier/dokumenty` when the carrier may open the «Dokumenty»
   * page (`carrier_documents.read`); `null` → no CTA, the opiekun note.
   */
  documentsUrl: string | null;
}

export const DOCUMENT_EXPIRY_CARRIER_DANGER_BADGE = 'Dokumenty nieważne';
export const DOCUMENT_EXPIRY_CARRIER_WARNING_BADGE = 'Zbliża się termin';
export const DOCUMENT_EXPIRY_CARRIER_CTA = 'Otwórz dokumenty';
export const DOCUMENT_EXPIRY_CARRIER_NOTE =
  'Aby dodać nowy dokument, skontaktuj się ze swoim opiekunem.';

const LEAD = 'Termin ważności poniższych dokumentów minął lub wkrótce minie.';

function allFiles(props: Pick<DocumentExpiryCarrierDigestProps, 'documents'>): DocumentExpiryCarrierFile[] {
  return props.documents.flatMap((d) => d.files);
}

/** Title badge — `danger` «Dokumenty nieważne» / `warning` «Zbliża się termin». */
export function documentExpiryCarrierBadge(
  props: Pick<DocumentExpiryCarrierDigestProps, 'documents'>,
): DocumentExpiryBadge {
  const tone = documentExpiryHeadTone(allFiles(props));
  return {
    tone,
    label:
      tone === 'danger'
        ? DOCUMENT_EXPIRY_CARRIER_DANGER_BADGE
        : DOCUMENT_EXPIRY_CARRIER_WARNING_BADGE,
  };
}

/** Subject line — the document counter (files in the mail). */
export function documentExpiryCarrierSubject(
  props: Pick<DocumentExpiryCarrierDigestProps, 'documents'>,
): string {
  return `${DOCUMENT_EXPIRY_TITLE}: ${documentsCountLabel(allFiles(props).length)}`;
}

export function DocumentExpiryCarrierDigestEmail(
  props: DocumentExpiryCarrierDigestProps,
): React.ReactElement {
  const { carrierName, documents, documentsUrl } = props;
  const badge = documentExpiryCarrierBadge(props);
  return (
    <MailLayout
      preview={`${badge.label} — ${documentsCountLabel(allFiles(props).length)}`}
      overline={DOCUMENT_EXPIRY_OVERLINE}
      title={DOCUMENT_EXPIRY_TITLE}
      badge={badge}
      cta={documentsUrl ? { href: documentsUrl, label: DOCUMENT_EXPIRY_CARRIER_CTA } : undefined}
      note={documentsUrl ? undefined : DOCUMENT_EXPIRY_CARRIER_NOTE}
    >
      <Paragraph>Witaj {carrierName},</Paragraph>
      <Paragraph>{LEAD}</Paragraph>

      {documents.map((doc, i) => (
        <DataSection key={`${doc.heading}-${i}`} heading={doc.heading}>
          {doc.files.map((file, j) => (
            <FieldRow
              key={`${file.fileName}-${j}`}
              label={file.fileName}
              value={<ExpiryValue expiresAt={file.expiresAt} daysToExpiry={file.daysToExpiry} />}
            />
          ))}
        </DataSection>
      ))}
    </MailLayout>
  );
}

/** Plain-text fallback — the same headings, rows, pills and CTA / note. */
export function buildDocumentExpiryCarrierText(props: DocumentExpiryCarrierDigestProps): string {
  const badge = documentExpiryCarrierBadge(props);
  const lines: string[] = [
    `${DOCUMENT_EXPIRY_TITLE} — ${badge.label}`,
    '',
    `Witaj ${props.carrierName},`,
    LEAD,
    '',
  ];
  for (const doc of props.documents) {
    lines.push(doc.heading);
    for (const file of doc.files) {
      lines.push(`  - ${file.fileName} — ${expiryValueText(file)}`);
    }
    lines.push('');
  }
  lines.push(
    props.documentsUrl
      ? `${DOCUMENT_EXPIRY_CARRIER_CTA}: ${props.documentsUrl}`
      : DOCUMENT_EXPIRY_CARRIER_NOTE,
  );
  return lines.join('\n');
}

export default DocumentExpiryCarrierDigestEmail;
