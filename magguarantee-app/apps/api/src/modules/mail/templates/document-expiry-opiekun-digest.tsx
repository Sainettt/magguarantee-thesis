/**
 * «Terminy ważności dokumentów» — the daily document-expiry digest to the
 * OPIEKUN (docs/30 §3 rows 7, 9, decision C; design docs/22-email-design.md
 * §7 row `document-expiry-opiekun-digest` + §7.1). Sent by the
 * `document-expiry-alert` cron to the opiekun's personal `User.email`, at most
 * once a day, covering every supervised carrier with a file that reached a
 * deeper expiry stage today.
 *
 *  - overline «Dokumenty», H1 «Terminy ważności dokumentów»; the badge is the
 *    counter «{n} dokumentów», toned by the worst row (`danger` when a file
 *    expired or expires today, otherwise `warning`);
 *  - one `DataSection` per CARRIER (heading = company name), one `FieldRow`
 *    per file: «{type} · {entity}» (a company document: the type only; a
 *    tractor by `formatVehicleLabel` — docs/32, docs/22 §7.2 —, a trailer by
 *    plate, a driver by full name) → `dd.MM.yyyy` +
 *    the threshold pill; most urgent first inside a group (the caller sorts);
 *  - ONE CTA «Otwórz alerty» → `/employee/alerts`, no per-group links. No
 *    Gmail thread key.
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

/** One file row of a carrier group. */
export interface DocumentExpiryOpiekunRow extends DocumentExpiryFileFields {
  /** «Umowa GPS · WX 11113 · 117»; a company document: the type only. */
  document: string;
}

/** One carrier — a `DataSection` of the mail. */
export interface DocumentExpiryOpiekunCarrierGroup {
  carrierName: string;
  /** Most urgent first. */
  rows: DocumentExpiryOpiekunRow[];
}

export interface DocumentExpiryOpiekunDigestProps {
  /** Opiekun display name (greeting). */
  opiekunName: string;
  /** The carriers with due files, most urgent group first. */
  carriers: DocumentExpiryOpiekunCarrierGroup[];
  /** `${APP_URL}/employee/alerts`. */
  alertsUrl: string;
}

export const DOCUMENT_EXPIRY_OPIEKUN_CTA = 'Otwórz alerty';

const LEAD = 'Termin ważności poniższych dokumentów Twoich przewoźników minął lub wkrótce minie.';

function allRows(props: Pick<DocumentExpiryOpiekunDigestProps, 'carriers'>): DocumentExpiryOpiekunRow[] {
  return props.carriers.flatMap((c) => c.rows);
}

/** Title badge — the counter, toned by the worst row. */
export function documentExpiryOpiekunBadge(
  props: Pick<DocumentExpiryOpiekunDigestProps, 'carriers'>,
): DocumentExpiryBadge {
  const rows = allRows(props);
  return { tone: documentExpiryHeadTone(rows), label: documentsCountLabel(rows.length) };
}

/** Subject line — the document counter. */
export function documentExpiryOpiekunSubject(
  props: Pick<DocumentExpiryOpiekunDigestProps, 'carriers'>,
): string {
  return `${DOCUMENT_EXPIRY_TITLE} przewoźników: ${documentsCountLabel(allRows(props).length)}`;
}

export function DocumentExpiryOpiekunDigestEmail(
  props: DocumentExpiryOpiekunDigestProps,
): React.ReactElement {
  const { opiekunName, carriers, alertsUrl } = props;
  const badge = documentExpiryOpiekunBadge(props);
  return (
    <MailLayout
      preview={`${DOCUMENT_EXPIRY_TITLE} — ${badge.label}`}
      overline={DOCUMENT_EXPIRY_OVERLINE}
      title={DOCUMENT_EXPIRY_TITLE}
      badge={badge}
      cta={{ href: alertsUrl, label: DOCUMENT_EXPIRY_OPIEKUN_CTA }}
    >
      <Paragraph>Witaj {opiekunName},</Paragraph>
      <Paragraph>{LEAD}</Paragraph>

      {carriers.map((group, i) => (
        <DataSection key={`${group.carrierName}-${i}`} heading={group.carrierName}>
          {group.rows.map((row, j) => (
            <FieldRow
              key={`${row.document}-${j}`}
              label={row.document}
              value={<ExpiryValue expiresAt={row.expiresAt} daysToExpiry={row.daysToExpiry} />}
            />
          ))}
        </DataSection>
      ))}
    </MailLayout>
  );
}

/** Plain-text fallback — the same carrier headings, rows, pills and CTA. */
export function buildDocumentExpiryOpiekunText(props: DocumentExpiryOpiekunDigestProps): string {
  const badge = documentExpiryOpiekunBadge(props);
  const lines: string[] = [
    `${DOCUMENT_EXPIRY_TITLE} — ${badge.label}`,
    '',
    `Witaj ${props.opiekunName},`,
    LEAD,
    '',
  ];
  for (const group of props.carriers) {
    lines.push(`${group.carrierName}:`);
    for (const row of group.rows) {
      lines.push(`  - ${row.document} — ${expiryValueText(row)}`);
    }
    lines.push('');
  }
  lines.push(`${DOCUMENT_EXPIRY_OPIEKUN_CTA}: ${props.alertsUrl}`);
  return lines.join('\n');
}

export default DocumentExpiryOpiekunDigestEmail;
