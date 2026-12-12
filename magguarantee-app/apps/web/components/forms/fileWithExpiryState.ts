// Pure state of one «file + expiry date» slot (docs/14 §13.2.5) — what
// <FileWithExpiry> renders and what the owning form checks on submit. Kept
// free of React so `fileWithExpiryState.test.ts` can pin it (the web test
// runner has no DOM).
//
// The date belongs to the NEW file of the slot: it is disabled until a file is
// picked, cleared when the new file is removed, required on submit when the
// category's rule (`DOCUMENT_EXPIRY_RULE`, shared) is `required`, and not
// rendered at all for rule `none` (CEIDG / KRS; umowa GPS / porozumienie since
// 2026-11-12). Files already on the server never carry a date here — their
// expiry is edited in the «Dokumenty» tab.

import { daysToExpiry, type DocumentExpiryRule } from '@magguarantee/shared';

import type { FileUploadItem, NewFileItem } from '@/components/ui/FileUpload';

/** The new, valid (not rejected client-side) files of a slot. */
export function pickNewFiles(items: readonly FileUploadItem[]): File[] {
  return items
    .filter((it): it is NewFileItem => it.kind === 'new' && it.error === undefined)
    .map((it) => it.file);
}

/** True when the slot holds at least one new, valid file. */
export function hasNewFile(items: readonly FileUploadItem[]): boolean {
  return pickNewFiles(items).length > 0;
}

/**
 * The slot's date after its files changed: kept while a new file is in the
 * slot, cleared once none is left — the date belongs to the NEW file
 * (§13.2.5). Removing a stored file (admin «×») leaves it alone.
 */
export function expiryAfterFilesChange(
  items: readonly FileUploadItem[],
  expiresAt: string,
): string {
  return hasNewFile(items) ? expiresAt : '';
}

/** True when the slot holds a file at all — an existing one or a new valid one. */
export function hasAnyFile(items: readonly FileUploadItem[]): boolean {
  return items.some((it) => it.kind === 'existing' || it.error === undefined);
}

/**
 * True when `iso` (`YYYY-MM-DD`) is before today in Europe/Warsaw — the soft
 * «Ta data już minęła» hint. Malformed / empty input is not «past».
 */
export function isPastExpiry(iso: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return false;
  return daysToExpiry(date, now) < 0;
}

export interface FileWithExpiryView {
  /** The date field is rendered (rule ≠ `none`). */
  showDate: boolean;
  /** The date field is inert — no new file picked yet. */
  dateDisabled: boolean;
  /** The `*` on the date label (rule `required`). */
  dateRequired: boolean;
  /** The soft past-date hint under the field. */
  pastHint: boolean;
}

/** What the date half of the pair looks like for this slot state. */
export function fileWithExpiryView(args: {
  rule: DocumentExpiryRule;
  files: readonly FileUploadItem[];
  expiresAt: string;
  now?: Date;
}): FileWithExpiryView {
  const showDate = args.rule !== 'none';
  const dateDisabled = !hasNewFile(args.files);
  return {
    showDate,
    dateDisabled,
    dateRequired: args.rule === 'required',
    pastHint:
      showDate && !dateDisabled && args.expiresAt !== '' && isPastExpiry(args.expiresAt, args.now),
  };
}

/**
 * The submit-time problem of the date half, if any: a new file under rule
 * `required` without a date → `'required'`. An empty slot needs no date (the
 * file's own requirement is the form's business); rule `none` never has one.
 */
export function slotExpiryIssue(args: {
  rule: DocumentExpiryRule;
  files: readonly FileUploadItem[];
  expiresAt: string;
}): 'required' | null {
  if (args.rule !== 'required') return null;
  if (!hasNewFile(args.files)) return null;
  return args.expiresAt.trim() === '' ? 'required' : null;
}

/**
 * The date to send with the slot's new files: the trimmed value when the slot
 * has a new file and the rule allows a date, otherwise `undefined` (the api
 * refuses a date without a file — 422 `DOCUMENT_EXPIRY_NOT_ALLOWED`).
 */
export function slotExpiryPart(args: {
  rule: DocumentExpiryRule;
  files: readonly FileUploadItem[];
  expiresAt: string;
}): string | undefined {
  if (args.rule === 'none' || !hasNewFile(args.files)) return undefined;
  const value = args.expiresAt.trim();
  return value === '' ? undefined : value;
}
