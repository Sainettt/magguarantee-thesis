'use client';

// <KmCellEditorDialog> — the modal km-cell editor for the weryfikator board
// (docs/14-design-system.md §7.7.4, REWORK 2026-06-12 #4). Supersedes the old
// inline in-cell editor. One cell, one modal, one explicit Save:
//
//   • header: vehicle identity («WGM1234 · 117», <VehicleLabel>) +
//     carrier · weekday, date.
//   • body (RHF + SetVehicleDailyKmSchema): a Jechał / Nie jeździ toggle, a km
//     <Input> shown ONLY for `drove` (idle sends km:null), an optional notes
//     <Textarea>.
//   • footer: «Zapisz» (PUT upsert via the caller's onSave) + «Anuluj»/close
//     (ZERO network calls), and — only when the cell already has a state —
//     a destructive «Wyczyść ten dzień» that routes through <ConfirmDialog>.
//
// Save follows the modal-mutation flow: await onSave(); spinner + disabled while
// saving; close on resolve; stay OPEN on reject with a destructive banner at the
// top of the body (the typed km/notes are NOT lost). Cancel/dismiss = pure no-op.
//
// docs/31 (2026-11-04, docs/14 §20.7.2):
//   • `drove 0` SAVES (on a trip without a load = myfloat's fault, the
//     guarantee is paid). At 0 a hint — never a lock — reads the row's
//     `hasActiveDelegation`: on a trip → «0 km to wina myfloat», no trip →
//     «rozważ „nie jeździ”».
//   • The planista's explanation of the day (if any) shows read-only above
//     «Notatka»; the upsert keeps it. Clearing the day removes it too, so the
//     confirm then says so.
//
// docs/34 (2026-11-09, docs/14 §23.2–§23.4):
//   • the km field is a decimal TEXT input (`632,7` or `632.7`, one decimal,
//     ≤ 999 999,9 — `useKmTextField` / `parseKmInput`); the `drove 0` hint
//     reads the PARSED value (`0,0` is zero too);
//   • the first line of the body is the record source of an existing row
//     («Źródło: GPS (import) · kto · kiedy»), plus — for a `gps_import` row —
//     the note that saving makes it manual (the PUT always records `manual`);
//   • opened on a past Sunday without a row («nie jeździ (domyślnie)») it is
//     the empty-cell editor plus a note; there is nothing to clear.

import { Info, Lightbulb, PenLine, Satellite, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import {
  formatVehicleLabel,
  isPastBusinessDay,
  type SetVehicleDailyKmDto,
  type VehicleDayState,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { FormDescription, FormField } from '@/components/forms/Form';
import { formatDateTime } from '@/lib/format/numbers';
import { todayIso } from '@/lib/format/week';
import { useKmTextField } from '@/lib/hooks/useKmTextField';
import {
  isIdleDefaultCell,
  isKmOneDecimalError,
  kmSourceLine,
} from '@/lib/km/dailyKm';
import { explanationAuthor } from '@/lib/km/explanation';
import { cn } from '@/lib/utils';

/** The vehicle + day context the grid hands to the editor. */
export interface KmEditorTarget {
  vehicleId: string;
  plateNumber: string;
  sideNumber: string | null;
  carrierName: string | null;
  /**
   * The vehicle has an unfinished outing now (row `hasActiveDelegation`) —
   * picks the `drove 0` hint (docs/31 §5.1).
   */
  hasActiveDelegation: boolean;
  /** The day's cell (state/km/notes or empty, + the planista's explanation). */
  cell: VehicleKmCellDto;
  /** Localised weekday abbrev (e.g. «Pn») for the header + clear copy. */
  weekday: string;
  /** Human date (e.g. «09.06.2026») for the header + clear copy. */
  dateLabel: string;
}

interface Props {
  /** The cell being edited; `null` keeps the dialog closed. */
  target: KmEditorTarget | null;
  onOpenChange: (open: boolean) => void;
  /** Upsert. Resolves → dialog closes; rejects → dialog stays open + banner. */
  onSave: (id: string, body: SetVehicleDailyKmDto) => Promise<void>;
  /** Clear/delete the day. Resolves → dialog closes; rejects → confirm stays. */
  onClear: (id: string, date: string) => Promise<void>;
}

export function KmCellEditorDialog({
  target,
  onOpenChange,
  onSave,
  onClear,
}: Props) {
  const t = useTranslations('weryfikator.km.modal');
  const tKm = useTranslations('weryfikator.km');
  const tClear = useTranslations('weryfikator.km.clear');
  const tExplain = useTranslations('weryfikator.km.explain');

  const open = target != null;

  // Local form state. (Hand-rolled rather than RHF: the form is two fields with
  // a state-dependent shape — the conditional km + the `drove 0` hint are
  // clearer as plain state, and validation maps 1:1 onto
  // SetVehicleDailyKmSchema's refines: `drove` ⇒ km present, 0 … 999 999,9,
  // one decimal.)
  const [state, setState] = useState<VehicleDayState>('drove');
  // The parsed km: `undefined` = empty, `NaN` = the typed text is invalid.
  const [km, setKm] = useState<number | undefined>(undefined);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  // The api refused the km for > 1 decimal (`km_one_decimal`).
  const [saveFailedDecimals, setSaveFailedDecimals] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const kmField = useKmTextField({
    value: km,
    onValueChange: setKm,
    required: true,
    // A new cell re-seeds the text and forgets «touched».
    resetKey: target,
  });

  // Re-seed the form whenever a new cell opens the dialog.
  useEffect(() => {
    if (!target) return;
    const { cell } = target;
    setState(cell.state ?? 'drove');
    setKm(cell.state === 'drove' && cell.km != null ? cell.km : undefined);
    setNotes(cell.notes ?? '');
    setSaveFailed(false);
    setSaveFailedDecimals(false);
    setSaving(false);
  }, [target]);

  if (!open) return null;

  const {
    vehicleId,
    plateNumber,
    sideNumber,
    carrierName,
    hasActiveDelegation,
    cell,
    weekday,
    dateLabel,
  } = target;
  const explanation = cell.explanation ?? null;
  const vehicleLabel = formatVehicleLabel({ plateNumber, sideNumber });

  // §7.7.1a DEFENSIVE — the grid never opens the editor on a locked (today /
  // future) cell (those cells are non-button), but if one somehow reaches here
  // we block Save/Clear so we never fire a mutation the server's 422 guard would
  // reject. The grid/cell is the primary gate; this is belt-and-braces.
  const isLockedDay = !isPastBusinessDay(cell.date);

  // §23.3 — a past Sunday without a row, «nie jeździ (domyślnie)».
  const idleDefault = isIdleDefaultCell(cell, todayIso());
  // §23.4 — where the existing row came from (none for an empty cell). The
  // editor lives on the weryfikator board only — an internal surface.
  const sourceLine = kmSourceLine(cell, tKm, formatDateTime);
  const SourceIcon = cell.source === 'manual' ? PenLine : Satellite;

  // `drove` requires a valid km: 0 … 999 999,9 with one decimal
  // (SetVehicleDailyKmSchema, docs/31 §5.1, docs/34).
  const kmParsed = kmField.parsed;
  const kmValid = kmParsed.ok;
  // `drove 0` hint — at a PARSED zero (`0`, `0,0`), a hint and never a lock.
  const showZeroHint = state === 'drove' && kmParsed.ok && kmParsed.value === 0;
  const canSave = !saving && !isLockedDay && (state === 'idle' || kmValid);

  const handleSave = async () => {
    if (isLockedDay) {
      setSaveFailed(true);
      return;
    }
    if (state === 'drove' && !kmParsed.ok) {
      kmField.touch();
      return;
    }
    setSaveFailed(false);
    setSaveFailedDecimals(false);
    setSaving(true);
    const body: SetVehicleDailyKmDto =
      state === 'drove' && kmParsed.ok
        ? {
            date: cell.date,
            state: 'drove',
            km: kmParsed.value,
            notes: notes.trim() || undefined,
          }
        : {
            date: cell.date,
            state: 'idle',
            notes: notes.trim() || undefined,
          };
    try {
      await onSave(vehicleId, body);
      onOpenChange(false);
    } catch (err) {
      setSaveFailed(true);
      setSaveFailedDecimals(isKmOneDecimalError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <VehicleLabel layout="inline" plateNumber={plateNumber} sideNumber={sideNumber} />
            </DialogTitle>
            <DialogDescription>
              {t('desc', {
                carrier: carrierName ?? '—',
                weekday,
                date: dateLabel,
              })}
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave();
            }}
            className="space-y-4"
          >
            {/* §23.4 — record source of the existing row, first in the body. */}
            {sourceLine ? (
              <div className="space-y-1">
                <p className="flex items-center gap-1.5 text-xs text-text-sub">
                  <SourceIcon size={12} aria-hidden="true" className="shrink-0" />
                  {sourceLine}
                </p>
                {cell.source === 'gps_import' ? (
                  <p className="text-xs text-text-sub">{t('gpsImportEditNote')}</p>
                ) : null}
              </div>
            ) : null}

            {/* §23.3 — opened on «nie jeździ (domyślnie)»: an empty-cell
                editor plus this note (no row → no source, nothing to clear). */}
            {idleDefault ? (
              <p role="note" className="flex gap-1.5 text-xs text-text-sub">
                <Info size={14} aria-hidden="true" className="mt-px shrink-0" />
                {t('sundayDefaultNote')}
              </p>
            ) : null}

            {saveFailed ? (
              <div
                role="alert"
                className="rounded-[10px] border border-danger bg-danger-bg px-3 py-2 text-sm text-danger-dark dark:bg-danger/10 dark:text-danger"
              >
                {saveFailedDecimals ? tKm('input.decimals') : t('saveError')}
              </div>
            ) : null}

            {/* State toggle — Jechał / Nie jeździ */}
            <div>
              <p className="mb-1.5 block text-sm font-medium text-text">
                {t('stateLabel')}
              </p>
              <div
                role="group"
                aria-label={t('stateLabel')}
                className="grid grid-cols-2 gap-2"
              >
                <button
                  type="button"
                  aria-pressed={state === 'drove'}
                  onClick={() => {
                    setState('drove');
                  }}
                  className={cn(
                    'h-10 rounded-[10px] border text-sm font-semibold transition-colors',
                    'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
                    state === 'drove'
                      ? 'border-success bg-success/10 text-success'
                      : 'border-border bg-input text-text-sub hover:text-text',
                  )}
                >
                  {t('stateDrove')}
                </button>
                <button
                  type="button"
                  aria-pressed={state === 'idle'}
                  onClick={() => {
                    setState('idle');
                  }}
                  className={cn(
                    'h-10 rounded-[10px] border text-sm font-semibold transition-colors',
                    'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40',
                    state === 'idle'
                      ? 'border-text-sub bg-text-sub/10 text-text'
                      : 'border-border bg-input text-text-sub hover:text-text',
                  )}
                >
                  {t('stateIdle')}
                </button>
              </div>
            </div>

            {/* Km — drove only */}
            {state === 'drove' ? (
              <FormField
                label={t('kmLabel')}
                required
                htmlFor="km-cell-editor-km"
                error={kmField.message ?? undefined}
              >
                {/* §23.2 — decimal text input: `632,7` / `632.7`, spaces
                    ignored, normalised to `632,7` on blur. */}
                <Input
                  id="km-cell-editor-km"
                  autoFocus
                  placeholder={t('kmPlaceholder')}
                  {...kmField.inputProps}
                  aria-describedby={showZeroHint ? 'km-cell-editor-km-hint' : undefined}
                  className={cn(
                    'text-center font-mono tabular-nums',
                    kmField.error &&
                      'border-danger focus:border-danger focus:ring-danger/20',
                  )}
                />
                {/* §20.7.2 — the `drove 0` hint by the row's active trip. A
                    hint, not a lock: «Zapisz» stays enabled, no role="alert". */}
                {showZeroHint ? (
                  <FormDescription
                    id="km-cell-editor-km-hint"
                    className="flex items-start gap-1.5"
                  >
                    {hasActiveDelegation ? (
                      <Info
                        size={12}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-text-sub"
                      />
                    ) : (
                      <Lightbulb
                        size={12}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-warning-dark dark:text-warning"
                      />
                    )}
                    {hasActiveDelegation
                      ? t('kmZeroHintActive')
                      : t('kmZeroHintNoTrip')}
                  </FormDescription>
                ) : null}
              </FormField>
            ) : null}

            {/* §20.7.2 — the planista's explanation, read-only; the save
                keeps it (the upsert never touches it, docs/31 §5.3). */}
            {explanation ? (
              <div className="rounded-md bg-input px-3 py-2 text-sm">
                <p className="text-xs font-semibold text-text-sub">
                  {t('explanationLabel')}
                </p>
                <p className="mt-1 whitespace-pre-line break-words text-text">
                  {explanation.text}
                </p>
                <p className="mt-1 text-xs text-text-sub">
                  {tExplain('by', {
                    name: explanationAuthor(explanation) ?? '—',
                    at: formatDateTime(explanation.at),
                  })}
                </p>
                <p className="mt-1 text-xs text-text-sub">
                  {t('explanationKept')}
                </p>
              </div>
            ) : null}

            {/* Notes — both states */}
            <FormField label={t('notesLabel')} htmlFor="km-cell-editor-notes">
              <Textarea
                id="km-cell-editor-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('notesPlaceholder')}
              />
            </FormField>

            <DialogFooter className="justify-between">
              {/* Left slot — destructive clear, only when a record exists */}
              {cell.state != null ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-danger hover:bg-danger/10"
                  onClick={() => setConfirmClear(true)}
                  disabled={saving || isLockedDay}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  {tClear('action')}
                </Button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                  disabled={saving}
                >
                  {t('cancel')}
                </Button>
                <Button type="submit" size="sm" disabled={!canSave}>
                  {t('save')}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Destructive confirm — clear this day */}
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={tClear('confirmTitle')}
        body={
          // The DELETE takes the planista's explanation with the row — say
          // so, only when there is one (§20.7.2).
          explanation
            ? `${tClear('confirmBody', { vehicle: vehicleLabel, weekday, date: dateLabel })} ${tClear('confirmBodyExplanation')}`
            : tClear('confirmBody', { vehicle: vehicleLabel, weekday, date: dateLabel })
        }
        confirmLabel={tClear('confirm')}
        cancelLabel={tClear('cancel')}
        onConfirm={async () => {
          await onClear(vehicleId, cell.date);
          // Clear succeeded — close the editor too.
          onOpenChange(false);
        }}
      />
    </>
  );
}
