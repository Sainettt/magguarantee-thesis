'use client';

// <KmExplainDialog> — «Wyjaśnij»: the planista's explanation of a day below the
// threshold (docs/14 §20.7.3, docs/31 §3 п. 11, §5.3). Opened from a «poniżej
// progu» cell on a view board.
//
//   • With the right (`canExplain` on the row — the vehicle's planista or an
//     admin; a lider only on his own vehicles since 2026-11-17; the api
//     decides, the web never computes it):
//     a textarea with a `{n} / {max}` counter, «Zapisz» (disabled while the
//     trimmed text equals the stored one), «Usuń wyjaśnienie» (sends an empty
//     text — reversible and audited, so no extra confirm), «Anuluj».
//   • Without it: the same dialog read-only — the text or «Brak wyjaśnienia»,
//     who / when, one «Zamknij».
//
// Flow (the modal-mutation recipe): await the PUT; close on success with a
// quiet toast «Zapisano / Usunięto wyjaśnienie»; on failure stay open with an
// inline alert, the typed text kept. 403 DAILY_KM_EXPLAIN_FORBIDDEN and 422
// DAILY_KM_NOT_RECORDED get their own copy. While saving the field is
// `readOnly` (a disabled control would drop focus).

import { zodResolver } from '@hookform/resolvers/zod';
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  DAILY_KM_EXPLANATION_MAX_LENGTH,
  SetDailyKmExplanationSchema,
  type SetDailyKmExplanationDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { FormDescription, FormItem, FormLabel } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Textarea } from '@/components/ui/Textarea';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDateTime, formatKm } from '@/lib/format/numbers';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { useSetDailyKmExplanation } from '@/lib/hooks/useVehicleKm';
import {
  explainDraftState,
  explainErrorKind,
  explanationAuthor,
} from '@/lib/km/explanation';

/** The vehicle + day the board hands to the dialog. */
export interface KmExplainTarget {
  vehicleId: string;
  plateNumber: string;
  sideNumber: string | null;
  carrierName: string | null;
  /** The low day — `km`, `date` and the current `explanation`. */
  cell: VehicleKmCellDto;
  /** Localised weekday («wtorek» / «Wt») for the description. */
  weekday: string;
  /** Human date («04.11.2026») for the description. */
  dateLabel: string;
  /** Row `canExplain` — editable when true, read-only otherwise. */
  canExplain: boolean;
}

interface Props {
  /** The day to explain; `null` keeps the dialog closed. */
  target: KmExplainTarget | null;
  /** The envelope's `kmLowThreshold` — printed in the description. */
  kmLowThreshold: number | null;
  onOpenChange: (open: boolean) => void;
}

export function KmExplainDialog({ target, kmLowThreshold, onOpenChange }: Props) {
  const t = useTranslations('weryfikator.km.explain');
  const tCommon = useTranslations('common');
  const open = target !== null;

  const fieldId = useId();
  const counterId = `${fieldId}-counter`;
  const visibilityId = `${fieldId}-visibility`;

  const form = useForm<SetDailyKmExplanationDto>({
    resolver: zodResolver(SetDailyKmExplanationSchema),
    defaultValues: { text: '' },
  });
  const explainM = useSetDailyKmExplanation();
  const submitting = explainM.isPending;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const existing = target?.cell.explanation ?? null;
  const existingText = existing?.text ?? '';
  const targetKey = target ? `${target.vehicleId}:${target.cell.date}` : null;

  // Re-seed whenever the dialog opens or another day takes it over — never on
  // a new `existingText` for the same day (docs/35 п. 30). `target` is a
  // snapshot the screen took on click today, but the typed text must stay
  // safe even if a caller ever passes a live one.
  useReseedOnOpen(open, [targetKey], () => {
    form.reset({ text: existingText });
    setErrorMessage(null);
  });

  const draft = form.watch('text') ?? '';
  const { canSave } = explainDraftState(existing?.text, draft);

  const save = async (text: string) => {
    if (!target) return;
    setErrorMessage(null);
    try {
      await explainM.mutateAsync({
        id: target.vehicleId,
        date: target.cell.date,
        text,
      });
      toast.success(text.trim() ? t('saved') : t('removed'));
      onOpenChange(false);
    } catch (err) {
      const kind = explainErrorKind(err);
      setErrorMessage(
        kind === 'forbidden'
          ? t('errorForbidden')
          : kind === 'notRecorded'
            ? t('errorNotRecorded')
            : t('error'),
      );
      form.setFocus('text');
    }
  };

  const onSubmit = form.handleSubmit(({ text }) => save(text));

  const author = existing ? (explanationAuthor(existing) ?? '—') : null;
  const meta = existing
    ? t('by', { name: author ?? '—', at: formatDateTime(existing.at) })
    : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      {target ? (
        <DialogContent className="max-w-lg">
          <form
            noValidate
            onSubmit={(e) => {
              // Portalled, but React events bubble through the tree — keep the
              // submit away from any outer form.
              e.stopPropagation();
              void onSubmit(e);
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>
                <VehicleLabel
                  layout="inline"
                  plateNumber={target.plateNumber}
                  sideNumber={target.sideNumber}
                />
              </DialogTitle>
              <DialogDescription>
                {t('desc', {
                  carrier: target.carrierName ?? '—',
                  weekday: target.weekday,
                  date: target.dateLabel,
                  km: formatKm(target.cell.km ?? 0),
                  threshold: formatKm(kmLowThreshold),
                })}
              </DialogDescription>
            </DialogHeader>

            {errorMessage ? (
              <div
                role="alert"
                className="rounded-[10px] border border-danger bg-danger-bg px-3 py-2 text-sm text-danger-dark dark:bg-danger/10 dark:text-danger"
              >
                {errorMessage}
              </div>
            ) : null}

            {target.canExplain ? (
              <FormItem>
                <FormLabel htmlFor={fieldId}>{t('label')}</FormLabel>
                <Textarea
                  id={fieldId}
                  rows={4}
                  maxLength={DAILY_KM_EXPLANATION_MAX_LENGTH}
                  autoFocus
                  placeholder={t('placeholder')}
                  readOnly={submitting}
                  aria-describedby={`${counterId} ${visibilityId}`}
                  className="min-h-[5.5rem] max-h-[9.5rem]"
                  {...form.register('text')}
                />
                <p
                  id={counterId}
                  className="text-right text-xs tabular-nums text-text-sub"
                >
                  {t('counter', {
                    n: draft.length,
                    max: DAILY_KM_EXPLANATION_MAX_LENGTH,
                  })}
                </p>
              </FormItem>
            ) : (
              <div>
                <p className="mb-1.5 text-sm font-medium text-text">{t('label')}</p>
                {existing ? (
                  <p className="whitespace-pre-line break-words rounded-md bg-input px-3 py-2 text-sm text-text">
                    {existing.text}
                  </p>
                ) : (
                  <p className="text-sm text-text-sub">{t('none')}</p>
                )}
              </div>
            )}

            <div className="space-y-1">
              {meta ? <p className="text-xs text-text-sub">{meta}</p> : null}
              <FormDescription id={visibilityId}>{t('visibility')}</FormDescription>
            </div>

            <DialogFooter className="justify-between">
              {/* Left slot — remove, only when there is something to remove. */}
              {target.canExplain && existing ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-danger hover:bg-danger/10"
                  onClick={() => void save('')}
                  disabled={submitting}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  {t('remove')}
                </Button>
              ) : (
                <span />
              )}

              {target.canExplain ? (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpenChange(false)}
                    disabled={submitting}
                  >
                    {t('cancel')}
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    aria-busy={submitting || undefined}
                    disabled={submitting || !canSave}
                  >
                    {submitting ? tCommon('saving') : t('save')}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                >
                  {t('close')}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
