/**
 * Shared pieces of the two document-expiry digests
 * (`document-expiry-carrier-digest`, `document-expiry-opiekun-digest`) —
 * docs/22-email-design.md §7 rows + §7.1.
 *
 *  - one `InlineBadge` per file row, by the file's real `daysToExpiry`
 *    classified with the SHARED `classifyDocumentAlert` (the thresholds of
 *    `GET /alerts`, never env): expired / today → `danger`, the 3-day band →
 *    `warning`, the 7-day band → `neutral` (mail has four tones, §5 — the
 *    web's `upcoming` info tone becomes `neutral` here);
 *  - the title badge by the WORST row of the mail: any `danger` row →
 *    `danger`, otherwise `warning` (a mail of 7-day rows only is still about a
 *    deadline, not an informational note — §7.1);
 *  - Polish plural of the document counter («1 dokument», «3 dokumenty»,
 *    «5 dokumentów»).
 */
import * as React from 'react';

import {
  classifyDocumentAlert,
  type DocumentAlertSeverity,
} from '@magguarantee/shared';

import type { Tone } from './_theme';
import { InlineBadge } from './MailLayout';

export const DOCUMENT_EXPIRY_OVERLINE = 'Dokumenty';
export const DOCUMENT_EXPIRY_TITLE = 'Terminy ważności dokumentów';

/** One file of a digest — the effective file of one document. */
export interface DocumentExpiryFileFields {
  /** Expiry of the file, `dd.MM.yyyy`. */
  expiresAt: string;
  /** Signed whole Europe/Warsaw calendar days to the expiry (`< 0` = expired). */
  daysToExpiry: number;
}

export interface DocumentExpiryBadge {
  tone: Tone;
  label: string;
}

/** Mail tone of each severity (docs/22 §7.1 table). */
const SEVERITY_TONE: Readonly<Record<DocumentAlertSeverity, Tone>> = {
  expired: 'danger',
  critical: 'danger',
  warning: 'warning',
  upcoming: 'neutral',
};

/**
 * Pill of one file row. The text names the real remaining days, so a file
 * that entered the window between two thresholds (e.g. 5 days) reads
 * «Za 5 dni», not the nearest threshold.
 */
export function documentExpiryPill(daysToExpiry: number): DocumentExpiryBadge {
  // Out of the window cannot reach a digest; render it as the mildest band.
  const severity = classifyDocumentAlert(daysToExpiry) ?? 'upcoming';
  return { tone: SEVERITY_TONE[severity], label: pillLabel(daysToExpiry, severity) };
}

function pillLabel(days: number, severity: DocumentAlertSeverity): string {
  if (severity === 'expired') return 'Wygasł';
  if (days <= 0) return 'Wygasa dziś';
  if (days === 1) return 'Za 1 dzień';
  return `Za ${days} dni`;
}

/** True when the worst row of the mail is `danger` (expired / expires today). */
export function hasDangerRow(rows: readonly DocumentExpiryFileFields[]): boolean {
  return rows.some((r) => documentExpiryPill(r.daysToExpiry).tone === 'danger');
}

/** Tone of the title badge: the worst row — `danger`, else `warning`. */
export function documentExpiryHeadTone(rows: readonly DocumentExpiryFileFields[]): Tone {
  return hasDangerRow(rows) ? 'danger' : 'warning';
}

/** «1 dokument», «2–4 dokumenty» (not 12–14), otherwise «N dokumentów». */
export function documentsCountLabel(n: number): string {
  if (n === 1) return '1 dokument';
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${n} dokumenty`;
  }
  return `${n} dokumentów`;
}

/** `FieldRow` value: the date followed by the row's pill. */
export function ExpiryValue({ expiresAt, daysToExpiry }: DocumentExpiryFileFields): React.ReactElement {
  const pill = documentExpiryPill(daysToExpiry);
  return (
    <>
      {expiresAt} <InlineBadge tone={pill.tone} label={pill.label} />
    </>
  );
}

/** Plain-text twin of {@link ExpiryValue}. */
export function expiryValueText({ expiresAt, daysToExpiry }: DocumentExpiryFileFields): string {
  return `${expiresAt} · ${documentExpiryPill(daysToExpiry).label}`;
}
