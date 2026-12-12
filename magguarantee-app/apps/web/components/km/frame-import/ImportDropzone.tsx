'use client';

// <ImportDropzone> — state 1 of «Import km z Frame» (docs/14 §23.6): the
// `<FileUpload>` block-dropzone recipe (Phase 5 §1.2 — dashed `bg-input`,
// solid brand border on drag-over) for ONE .xlsx, without the upload life
// cycle: the dialog keeps the picked `File` for the two requests (preview,
// then import — decision 12), nothing is stored. The hidden `<input
// type="file">` lives in the dialog (it is shared with «Zmień plik»); this
// button only asks the dialog to open it (`onBrowse`) or hands over a dropped
// file (`onPick`).

import { UploadCloud } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { forwardRef, useId, useState } from 'react';

import { cn } from '@/lib/utils';

interface ImportDropzoneProps {
  /** A file was dropped (the first one, if several). */
  onPick: (file: File) => void;
  /** Click / Enter / Space — open the dialog's file picker. */
  onBrowse: () => void;
  disabled?: boolean;
}

export const ImportDropzone = forwardRef<HTMLButtonElement, ImportDropzoneProps>(
  function ImportDropzone({ onPick, onBrowse, disabled = false }, ref) {
    const t = useTranslations('weryfikator.km.import.pick');
    const [dragOver, setDragOver] = useState(false);
    const constraintsId = useId();

    return (
      <button
        ref={ref}
        type="button"
        aria-label={t('aria')}
        aria-describedby={constraintsId}
        disabled={disabled}
        onClick={onBrowse}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (disabled) return;
          const file = e.dataTransfer.files?.[0];
          if (file) onPick(file);
        }}
        className={cn(
          'flex w-full flex-col items-center justify-center gap-1 rounded px-4 py-8 text-center',
          'cursor-pointer border border-dashed border-border bg-input transition-colors',
          'hover:border-brand-200 hover:bg-brand-50/50',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
          // Drag-over: solid border (non-colour cue) + brand fill.
          dragOver && 'border-solid border-brand bg-brand-50',
          disabled && 'cursor-not-allowed opacity-50 hover:border-border hover:bg-input',
        )}
      >
        <UploadCloud size={20} className="text-text-sub" aria-hidden />
        <span className="text-sm text-text">{t('prompt')}</span>
        <span id={constraintsId} className="text-xs text-text-sub">
          {t('constraints')}
        </span>
      </button>
    );
  },
);
