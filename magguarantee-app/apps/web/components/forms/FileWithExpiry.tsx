'use client';

// <FileWithExpiry> — the one «file + expiry date» pair of every document
// upload point (docs/14 §13.2.5): the vehicle / trailer / driver / carrier
// forms and the upload footer of the «Dokumenty» tab Sheet.
//
// Presentational: the parent (an RHF form or the Sheet footer) owns the files,
// the date and every validation decision; this component only lays the pair
// out and follows the slot rule from `DOCUMENT_EXPIRY_RULE` (shared):
//   - `required` — the date has a `*`;
//   - `optional` — the date has no `*`;
//   - `none`     — no date at all (CEIDG / KRS; umowa GPS / porozumienie
//                  since 2026-11-12), only the file — the caller passes
//                  `expiresAt=""` and a no-op `onExpiresAtChange`.
// The date is disabled until a NEW file is picked (it belongs to that file)
// and is cleared when the new file is removed; a past date is allowed and only
// gets the soft «Ta data już minęła» hint. The pure state lives in
// `./fileWithExpiryState.ts`.
//
// `keepExisting` (§13.2.6, 2026-11-04 — the viewer lacks
// `carrier_documents.delete`; since 2026-11-12 admin and opiekun hold it by
// role, so this is a staff member whose `.delete` was revoked): passed to
// <FileUpload>, which then keeps the stored files (no «×»), adds a new pick
// next to them via «Dodaj nowy plik» and shows `fileUpload.keepExistingHint`
// under the chips. The date still
// follows the NEW file only. This component also names the slot in the
// accessible names of «Zmień» / «Dodaj nowy plik» (`fileUpload.changeAria` /
// `addNewAria`, `{label}` = `fileLabel`).
//
// Layout: file left, date right in a fixed 11rem column from `md` up; below
// `md` the date stacks under the file at full width.
//
// «Do uzupełnienia» on a file slot (docs/14 §19.12.3–19.12.4, docs/37 §4.5):
// `fileLabelAdornment` renders right after the file label — outside the
// `<label>`, like `labelAdornment` of <FormField> (the preview badge of a
// create in the data-fill mode, the solid badge of an edit whose record
// carries the slot's mark). `pendingAnchor` puts `data-pending-anchor` on the
// slot's wrapper (§19.11.7); the jump then focuses the slot's pick button
// (`data-jump-target` in the compact <FileUpload>).

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';
import type { DocumentExpiryRule } from '@magguarantee/shared';

import {
  FileUpload,
  type FileUploadItem,
  type FileUploadLabels,
} from '@/components/ui/FileUpload';
import { Input } from '@/components/ui/Input';
import {
  FormDescription,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/forms/Form';
import { cn } from '@/lib/utils';

import { expiryAfterFilesChange, fileWithExpiryView } from './fileWithExpiryState';

export interface FileWithExpiryProps {
  /** Base id — the file strip is `${id}-file`, the date input `${id}-expiresAt`. */
  id: string;
  /**
   * Label of the file half (the document type, e.g. «Umowa GPS») — also the
   * `{label}` of the «Zmień» / «Dodaj nowy plik» accessible names.
   */
  fileLabel: string;
  /** The `*` on the file label — the FORM's rule for the file itself. */
  fileRequired?: boolean;
  /**
   * Rendered right after the file label, outside the `<label>` (a «Do
   * uzupełnienia» badge — its id belongs in `fileDescribedBy`).
   */
  fileLabelAdornment?: ReactNode;
  /** Extra `aria-describedby` id(s) of the file pick button (the badge). */
  fileDescribedBy?: string;
  /** `data-pending-anchor` of the slot's wrapper (docs/14 §19.11.7). */
  pendingAnchor?: string;
  /** Expiry rule of the slot's category (`expiryRuleFor(kind, category)`). */
  rule: DocumentExpiryRule;
  files: FileUploadItem[];
  onFilesChange: (items: FileUploadItem[]) => void;
  fileLabels: FileUploadLabels;
  /** Allowed MIME types (the trailer XL certificate is PDF only). */
  accept?: readonly string[];
  /** On-submit «file missing» signal (§13.2.2). */
  fileInvalid?: boolean;
  /** Message under the file strip (the form's required-file message). */
  fileError?: ReactNode;
  /** Helper under the file strip when there is no error. */
  fileDescription?: ReactNode;
  /** The date of the new file, `YYYY-MM-DD` or `''`. */
  expiresAt: string;
  onExpiresAtChange: (value: string) => void;
  /** Message under the date (`fileUpload.expiry.required`, a 422 mapping…). */
  expiryError?: ReactNode;
  /** Full row inside a `<FormGrid>` (`md:col-span-2`). */
  fullRow?: boolean;
  disabled?: boolean;
  /**
   * §13.2.6 — the viewer may not remove stored files (no
   * `carrier_documents.delete`): a new file is added next to them.
   */
  keepExisting?: boolean;
  className?: string;
}

export function FileWithExpiry({
  id,
  fileLabel,
  fileRequired,
  fileLabelAdornment,
  fileDescribedBy,
  pendingAnchor,
  rule,
  files,
  onFilesChange,
  fileLabels,
  accept,
  fileInvalid,
  fileError,
  fileDescription,
  expiresAt,
  onExpiresAtChange,
  expiryError,
  fullRow,
  disabled,
  keepExisting = false,
  className,
}: FileWithExpiryProps) {
  const t = useTranslations('fileUpload.expiry');
  const tUpload = useTranslations('fileUpload');
  const view = fileWithExpiryView({ rule, files, expiresAt });
  const fileId = `${id}-file`;
  const dateId = `${id}-expiresAt`;
  const hintId = `${id}-expiresAt-hint`;
  const pastId = `${id}-expiresAt-past`;

  // The date rides the NEW file: removing it clears the date too.
  const handleFiles = (items: FileUploadItem[]) => {
    onFilesChange(items);
    const nextExpiresAt = expiryAfterFilesChange(items, expiresAt);
    if (nextExpiresAt !== expiresAt) onExpiresAtChange(nextExpiresAt);
  };

  const describedBy =
    [view.dateDisabled ? hintId : null, view.pastHint ? pastId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  // The slot-aware strings of the text-buttons and the §13.2.6 hint; the
  // caller's own values win.
  const uploadLabels = useMemo<FileUploadLabels>(
    () => ({
      ...fileLabels,
      changeAria: fileLabels.changeAria ?? tUpload('changeAria', { label: fileLabel }),
      addNew: fileLabels.addNew ?? tUpload('addNew'),
      addNewAria: fileLabels.addNewAria ?? tUpload('addNewAria', { label: fileLabel }),
      keepExistingHint: fileLabels.keepExistingHint ?? tUpload('keepExistingHint'),
    }),
    [fileLabels, fileLabel, tUpload],
  );

  const fileHalf = (
    <FormItem>
      {fileLabelAdornment ? (
        // One element, so a subgrid's «first child = label band» holds.
        <div>
          <FormLabel htmlFor={fileId} required={fileRequired} className="inline">
            {fileLabel}
          </FormLabel>
          {fileLabelAdornment}
        </div>
      ) : (
        <FormLabel htmlFor={fileId} required={fileRequired}>
          {fileLabel}
        </FormLabel>
      )}
      <FileUpload
        id={fileId}
        variant="compact"
        multiple={false}
        accept={accept}
        value={files}
        onChange={handleFiles}
        labels={uploadLabels}
        invalid={fileInvalid}
        disabled={disabled}
        keepExisting={keepExisting}
        describedBy={fileDescribedBy}
      />
      {fileError ? (
        <FormMessage>{fileError}</FormMessage>
      ) : (
        fileDescription && <FormDescription>{fileDescription}</FormDescription>
      )}
    </FormItem>
  );

  if (!view.showDate) {
    return (
      <div
        data-pending-anchor={pendingAnchor}
        className={cn(fullRow && 'md:col-span-2', className)}
      >
        {fileHalf}
      </div>
    );
  }

  return (
    <div
      data-pending-anchor={pendingAnchor}
      className={cn(
        'grid gap-3 md:grid-cols-[minmax(0,1fr)_11rem] md:items-start',
        fullRow && 'md:col-span-2',
        className,
      )}
    >
      {fileHalf}
      <FormItem>
        <FormLabel htmlFor={dateId} required={view.dateRequired}>
          {t('label')}
        </FormLabel>
        <Input
          id={dateId}
          type="date"
          className={cn('h-10', expiryError && 'border-danger')}
          value={expiresAt}
          onChange={(e) => onExpiresAtChange(e.target.value)}
          disabled={disabled || view.dateDisabled}
          title={view.dateDisabled ? t('pickFileFirst') : undefined}
          aria-invalid={expiryError ? true : undefined}
          aria-required={view.dateRequired && !view.dateDisabled ? true : undefined}
          aria-describedby={describedBy}
        />
        {view.dateDisabled && (
          <span id={hintId} className="sr-only">
            {t('pickFileFirst')}
          </span>
        )}
        {expiryError && <FormMessage>{expiryError}</FormMessage>}
        {view.pastHint && (
          <p
            id={pastId}
            className="flex items-center gap-1.5 text-xs text-warning-dark dark:text-warning"
          >
            <AlertTriangle size={14} aria-hidden className="shrink-0" />
            {t('pastHint')}
          </p>
        )}
      </FormItem>
    </div>
  );
}
