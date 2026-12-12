'use client';

// <FrameImportDialog> — «Import km z Frame» on the weryfikator km board
// (docs/34 stage 5, docs/14 §23.6). One dialog, three states:
//
//   1. pick     — the dropzone (one .xlsx); type + 2 MB are checked on the
//                 client before any request;
//   2. loading  — the file line with a spinner + skeletons; «Anuluj» aborts
//                 the upload (AbortController) and closes;
//   3. preview  — report day, the re-import warning, seven counters (each a
//                 button: a row counter filters the table, «Nie znaleziono» /
//                 «Pominięto» scroll to their list), the filtered rows with
//                 «Nadpisz» on conflicts (unticked by default), the «nie
//                 znaleziono» / «pominięto» lists and a live «Zostanie
//                 zapisanych N dni» in the footer.
//
// «Zapisz» sends the SAME file + the ticked conflicts; the server recomputes
// everything (decision 12). While saving every control is off and Escape /
// the overlay / ✕ are ignored. Success → toast with the SERVER's numbers,
// `onImported(result)` (the board jumps to the report's week), close; the
// hook invalidates every km view. Every failure is a box inside the dialog
// (`role="alert"`), never a toast — preview errors under the dropzone (a new
// file can be picked right away), a save error on top of the kept preview.
//
// Each opening is a fresh session: closing unmounts the file, the preview
// and the ticks, and aborts a preview still in flight.

import { FileSpreadsheet, FileWarning, History, Loader2, SearchX } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { FrameImportPreviewDto, FrameImportResultDto } from '@magguarantee/shared';

import { ImportDropzone } from '@/components/km/frame-import/ImportDropzone';
import { ImportRowsTable } from '@/components/km/frame-import/ImportRowsTable';
import { ImportSummary } from '@/components/km/frame-import/ImportSummary';
import {
  ImportUnmatchedList,
  type ImportUnmatchedListHandle,
} from '@/components/km/frame-import/ImportUnmatchedList';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatDateTime } from '@/lib/format/numbers';
import { formatDayMonthYear, isoWeekShortLabel } from '@/lib/format/week';
import { useFrameImport, useFrameImportPreview } from '@/lib/hooks/useFrameImport';
import {
  FRAME_IMPORT_ACCEPT,
  checkFrameImportFile,
  conflictVehicleIds,
  fileProblemView,
  formatFileSize,
  frameImportErrorView,
  frameImportSaveErrorView,
  importFooterView,
  overwriteRequestIds,
  reportWeekdayLong,
  sortImportRows,
  tickAllState,
  toggleAllConflicts,
  toggleOverwrite,
  toggleTileFilter,
  type FrameImportErrorView,
  type FrameImportFilter,
} from '@/lib/km/frameImport';
import { cn } from '@/lib/utils';

export interface FrameImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a successful write (before the dialog closes). */
  onImported: (result: FrameImportResultDto) => void;
}

export function FrameImportDialog({ open, onOpenChange, onImported }: FrameImportDialogProps) {
  if (!open) return null;
  return (
    <FrameImportSession onClose={() => onOpenChange(false)} onImported={onImported} />
  );
}

type Phase =
  | { step: 'pick' }
  | { step: 'loading'; file: File }
  | { step: 'preview'; file: File; preview: FrameImportPreviewDto };

const NO_TICKS: ReadonlySet<string> = new Set();

function FrameImportSession({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (result: FrameImportResultDto) => void;
}) {
  const t = useTranslations('weryfikator.km.import');
  const locale = useLocale();
  const previewM = useFrameImportPreview();
  const importM = useFrameImport();

  const [phase, setPhase] = useState<Phase>({ step: 'pick' });
  const [error, setError] = useState<FrameImportErrorView | null>(null);
  const [overwrite, setOverwrite] = useState<ReadonlySet<string>>(NO_TICKS);
  const [filter, setFilter] = useState<FrameImportFilter>('all');
  const [saving, setSaving] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const dropzoneRef = useRef<HTMLButtonElement>(null);
  const reportDayRef = useRef<HTMLParagraphElement>(null);
  const listsRef = useRef<ImportUnmatchedListHandle>(null);
  // The in-flight preview: aborted by a new pick and on unmount (close).
  const abortRef = useRef<AbortController | null>(null);
  // Only the LATEST pick may land its answer (an aborted / replaced one is dropped).
  const pickSeq = useRef(0);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Focus follows the state (the focused dropzone / file line unmounts on each
  // step): the report day once a preview is in — it is announced — and the
  // dropzone again after a refused file. A save error keeps the phase, so it
  // moves nothing (the box is `role="alert"`).
  useEffect(() => {
    if (phase.step === 'preview') reportDayRef.current?.focus();
    else if (phase.step === 'pick' && error) dropzoneRef.current?.focus();
    // `error` is set together with the `pick` phase — `phase` is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const rows = useMemo(
    () => (phase.step === 'preview' ? sortImportRows(phase.preview.rows) : []),
    [phase],
  );
  const conflictIds = useMemo(() => conflictVehicleIds(rows), [rows]);

  const pickFile = (file: File) => {
    abortRef.current?.abort();
    abortRef.current = null;
    pickSeq.current += 1;
    const seq = pickSeq.current;
    // A new file → a new preview: the ticks and the filter start over.
    setOverwrite(NO_TICKS);
    setFilter('all');

    const problem = checkFrameImportFile(file);
    if (problem) {
      setError(fileProblemView(problem));
      setPhase({ step: 'pick' });
      return;
    }
    setError(null);
    setPhase({ step: 'loading', file });
    const controller = new AbortController();
    abortRef.current = controller;
    previewM.mutateAsync({ file, signal: controller.signal }).then(
      (preview) => {
        if (seq !== pickSeq.current) return;
        abortRef.current = null;
        setPhase({ step: 'preview', file, preview });
      },
      (err: unknown) => {
        if (seq !== pickSeq.current) return;
        abortRef.current = null;
        const view = frameImportErrorView(err, 'preview');
        if (!view) return; // aborted — the dialog is closing
        setError(view);
        setPhase({ step: 'pick' });
      },
    );
  };

  const openPicker = () => {
    if (!saving) inputRef.current?.click();
  };

  const save = async () => {
    if (phase.step !== 'preview' || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await importM.mutateAsync({
        file: phase.file,
        overwriteVehicleIds: overwriteRequestIds(phase.preview.rows, overwrite),
      });
      const message = t('toast', { n: result.written });
      toast.success(
        result.conflictsKept > 0
          ? `${message} ${t('toastConflictsKept', { n: result.conflictsKept })}`
          : message,
      );
      onImported(result);
      onClose();
    } catch (err) {
      // On top of the kept preview — scroll up so it is seen, not only heard.
      setError(frameImportSaveErrorView(err));
      setSaving(false);
      bodyRef.current?.scrollTo({ top: 0 });
    }
  };

  const footer = phase.step === 'preview' ? importFooterView(rows, overwrite) : null;
  const canSave =
    phase.step === 'preview' && !saving && footer?.kind === 'willWrite' && footer.n > 0;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // §23.6 — while saving, Escape / overlay / ✕ do nothing.
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent
        className={cn(
          'flex max-h-[90vh] flex-col sm:max-w-5xl',
          // < sm — full screen, the body keeps the only scroll.
          'max-sm:left-0 max-sm:top-0 max-sm:h-full max-sm:max-h-none max-sm:w-full max-sm:max-w-none',
          'max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:p-4',
        )}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('desc')}</DialogDescription>
        </DialogHeader>

        <div
          ref={bodyRef}
          className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-1 max-sm:-mx-4 max-sm:px-4"
          aria-busy={phase.step === 'loading' || saving}
          // A file dropped beside the dropzone must not navigate the tab away.
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => e.preventDefault()}
        >
          {phase.step === 'pick' ? (
            <>
              <ImportDropzone ref={dropzoneRef} onPick={pickFile} onBrowse={openPicker} />
              <p className="text-xs text-text-sub">{t('pick.help')}</p>
              {error ? <ErrorBox error={error} /> : null}
            </>
          ) : null}

          {phase.step === 'loading' ? (
            <>
              <FileLine file={phase.file} busy />
              <p role="status" className="text-sm text-text-sub">
                {t('loading')}
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                {Array.from({ length: 7 }, (_, i) => (
                  <Skeleton key={i} className="h-14" />
                ))}
              </div>
              <div className="space-y-2">
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="h-12" />
                ))}
              </div>
            </>
          ) : null}

          {phase.step === 'preview' ? (
            <>
              {error ? <ErrorBox error={error} /> : null}
              <FileLine
                file={phase.file}
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={openPicker}
                    disabled={saving}
                    className="pointer-coarse:min-h-[44px]"
                  >
                    {t('changeFile')}
                  </Button>
                }
              />

              <p
                ref={reportDayRef}
                tabIndex={-1}
                className="text-sm font-semibold text-text focus:outline-none"
              >
                {t('reportDay', {
                  weekday: reportWeekdayLong(phase.preview.date, locale),
                  date: formatDayMonthYear(phase.preview.date),
                })}
                <span className="font-normal text-text-sub">
                  {' · '}
                  <span className="text-xs">
                    {t('reportMeta', {
                      week: isoWeekShortLabel(phase.preview.date),
                      rows: phase.preview.fileRows,
                    })}
                  </span>
                </span>
              </p>

              {phase.preview.alreadyImported ? (
                <div
                  role="note"
                  className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
                >
                  <History size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <p>
                    {phase.preview.alreadyImported.by?.name
                      ? t('reimport', {
                          who: phase.preview.alreadyImported.by.name,
                          when: formatDateTime(phase.preview.alreadyImported.at),
                        })
                      : t('reimportNoAuthor', {
                          when: formatDateTime(phase.preview.alreadyImported.at),
                        })}
                  </p>
                </div>
              ) : null}

              <ImportSummary
                summary={phase.preview.summary}
                filter={filter}
                onFilter={(tile) => setFilter((current) => toggleTileFilter(current, tile))}
                onShowList={(list) => listsRef.current?.show(list)}
                disabled={saving}
              />

              {rows.length > 0 ? (
                <ImportRowsTable
                  rows={rows}
                  filter={filter}
                  onFilterChange={setFilter}
                  overwrite={overwrite}
                  onToggleOverwrite={(id, checked) =>
                    setOverwrite((prev) => toggleOverwrite(prev, id, checked))
                  }
                  tickAll={tickAllState(conflictIds, overwrite)}
                  onToggleAll={() =>
                    setOverwrite((prev) => toggleAllConflicts(conflictIds, prev))
                  }
                  disabled={saving}
                />
              ) : (
                <EmptyState icon={SearchX} message={t('noMatched')} />
              )}

              <ImportUnmatchedList
                ref={listsRef}
                unmatched={phase.preview.unmatched}
                skipped={phase.preview.skipped}
              />
            </>
          ) : null}
        </div>

        <div className="mt-4 flex shrink-0 flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-text-sub" aria-live="polite">
            {footer == null
              ? null
              : footer.kind === 'nothing'
                ? t('nothingToWrite')
                : t('willWrite', { n: footer.n })}
          </p>
          {/* < sm — a column, the primary action on top. */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={saving}
              className="min-h-[44px] sm:min-h-0"
            >
              {t('cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void save()}
              disabled={!canSave}
              className="min-h-[44px] sm:min-h-0"
            >
              {saving ? (
                <>
                  <Loader2 size={14} aria-hidden="true" className="animate-spin" />
                  {t('saving')}
                </>
              ) : (
                t('save')
              )}
            </Button>
          </div>
        </div>

        {/* The one file picker — the dropzone and «Zmień plik» open it. Kept
            last so the dialog's initial focus lands on the dropzone. */}
        <input
          ref={inputRef}
          type="file"
          accept={FRAME_IMPORT_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Reset so picking the same file again re-fires onChange.
            e.target.value = '';
            if (file) pickFile(file);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The picked file: icon (spinner while reading) · name · size · [action]. */
function FileLine({
  file,
  busy = false,
  action,
}: {
  file: File;
  busy?: boolean;
  action?: ReactNode;
}) {
  const Icon = busy ? Loader2 : FileSpreadsheet;
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-input px-3 py-2">
      <Icon
        size={18}
        aria-hidden="true"
        className={cn('shrink-0 text-text-sub', busy && 'animate-spin')}
      />
      <span className="min-w-0 truncate text-sm font-medium text-text" title={file.name}>
        {file.name}
      </span>
      <span className="shrink-0 text-xs text-text-sub">· {formatFileSize(file.size)}</span>
      {action ? <span className="ml-auto shrink-0">{action}</span> : null}
    </div>
  );
}

/** §22.3 error box: the title, then what to do. */
function ErrorBox({ error }: { error: FrameImportErrorView }) {
  const t = useTranslations('weryfikator.km.import');
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
    >
      <FileWarning size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div>
        <p className="font-semibold">{t(error.titleKey, error.values)}</p>
        <p>{t(error.bodyKey, error.values)}</p>
      </div>
    </div>
  );
}
