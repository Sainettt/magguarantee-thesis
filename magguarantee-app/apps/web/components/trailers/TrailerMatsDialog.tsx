'use client';

// docs/14 §19.14.4 (docs/38) — the carrier fills in his trailer's mats.
//
// A small <Dialog> on top of the trailer card (stack §17.2: Esc closes only
// this one): «Czy naczepa ma maty?» as Tak / Nie (`null` → nothing selected),
// the count under «Tak» (same recipe as the trailer form's count field). The
// rule is the shared `UpdateTrailerCarrierFieldsSchema` (a ticked box needs
// ≥ 1); the count field shows what the trailer form's `countField` shows
// (D10, docs/14 §13.4.1): «Podaj liczbę» / «Minimum 1…» instead of the
// refine's technical text, and the red «Brakuje N do wymaganych 3. Można
// zapisać…» under 1 or 2. An unchanged answer closes without a request; a 404 (the trailer
// went away) closes the dialog and the card; anything else keeps the dialog
// open with an inline error line.
//
// The route is `PATCH /carriers/:id/trailers/:trailerId/carrier-fields`
// (`fleet.carrier_fields.write`, own carrier only). The carrier has no live
// stream: the mutation refetches his lists, and the host gets the answer
// (`onSaved`) to refresh the open card at once.

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  MIN_SECURING_COUNT_WHEN_CHECKED,
  UpdateTrailerCarrierFieldsSchema,
  type TrailerDto,
  type UpdateTrailerCarrierFieldsDto,
} from '@magguarantee/shared';

import { FormItem, FormLabel, FormMessage } from '@/components/forms/Form';
import { RevealInset } from '@/components/forms/RevealInset';
import { YesNoRadioGroup } from '@/components/forms/YesNoRadioGroup';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import {
  securingCountProblem,
  securingFormHint,
} from '@/components/trailers/securingShortfallView';
import { ApiResponseError } from '@/lib/api/client';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { useUpdateTrailerCarrierFields } from '@/lib/hooks/useTrailers';
import {
  matsAnswerUnchanged,
  matsDialogDefaults,
  matsRequestBody,
} from '@/lib/trailers/carrierMatsDialog';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trailer: TrailerDto | null;
  /** The saved trailer — the host refreshes the open card with it. */
  onSaved: (trailer: TrailerDto) => void;
  /** 404 — the trailer is gone: the host closes the card too. */
  onGone: () => void;
}

interface FormValues {
  mats: boolean | undefined;
  matsCount: number | undefined;
}

export function TrailerMatsDialog({ open, onOpenChange, trailer, onSaved, onGone }: Props) {
  const t = useTranslations('trailers');
  const tMats = useTranslations('trailers.carrierMats');
  const tCommon = useTranslations('common');
  const [formError, setFormError] = useState<string | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(UpdateTrailerCarrierFieldsSchema) as never,
    defaultValues: { mats: undefined, matsCount: undefined },
  });

  // Seed on open / another trailer only (a refetch must not wipe the answer).
  useReseedOnOpen(open, [trailer?.id ?? null], () => {
    if (trailer) form.reset(matsDialogDefaults(trailer));
    setFormError(null);
  });

  const mutation = useUpdateTrailerCarrierFields({
    onSuccess: (saved) => {
      toast.success(tMats('saved', { plate: saved.plateNumber }));
      onSaved(saved);
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiResponseError && err.status === 404) {
        toast.error(tMats('notFound'));
        onOpenChange(false);
        onGone();
        return;
      }
      setFormError(tMats('saveError'));
    },
  });

  const matsOn = form.watch('mats') === true;
  useEffect(() => {
    if (!matsOn) form.setValue('matsCount', undefined);
  }, [matsOn, form]);

  if (!trailer) return null;

  const errs = form.formState.errors;
  const submitting = mutation.isPending;

  // D10 — the same count texts as the trailer form's `countField`.
  const countValue: unknown = form.watch('matsCount');
  const countErr = errs.matsCount;
  const countProblem = countErr ? securingCountProblem(countValue) : null;
  const countErrText = !countErr
    ? undefined
    : countProblem === 'required'
      ? t('securing.countRequired')
      : countProblem === 'min'
        ? t('securing.countMin', { min: MIN_SECURING_COUNT_WHEN_CHECKED })
        : countErr.message;
  const countHint = countErrText ? null : securingFormHint(countValue);

  const onSubmit = form.handleSubmit((values) => {
    // The resolver hands over the PARSED body: `{ mats, matsCount }`.
    const answer = values as unknown as UpdateTrailerCarrierFieldsDto;
    setFormError(null);
    if (matsAnswerUnchanged(trailer, answer)) {
      onOpenChange(false);
      return;
    }
    mutation.mutate({
      carrierId: trailer.carrierId,
      trailerId: trailer.id,
      body: matsRequestBody(answer),
    });
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-sm:p-4">
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{tMats('dialogTitle')}</DialogTitle>
            <DialogDescription className="font-mono">{trailer.plateNumber}</DialogDescription>
          </DialogHeader>

          <FormItem>
            <span id="trailer-mats-question" className="block text-sm font-medium text-text">
              {tMats('question')}
            </span>
            <Controller
              control={form.control}
              name="mats"
              render={({ field }) => (
                <YesNoRadioGroup
                  ref={field.ref}
                  name="carrier-mats"
                  labelledBy="trailer-mats-question"
                  value={typeof field.value === 'boolean' ? field.value : undefined}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  yesLabel={tCommon('yes')}
                  noLabel={tCommon('no')}
                  invalid={Boolean(errs.mats)}
                  disabled={submitting}
                />
              )}
            />
            {errs.mats && <FormMessage>{tMats('chooseError')}</FormMessage>}
            {matsOn && (
              <RevealInset>
                <FormItem>
                  <FormLabel htmlFor="carrier-matsCount" required>
                    {t('fields.matsCount')}
                  </FormLabel>
                  <div className="flex items-center gap-2">
                    <Input
                      id="carrier-matsCount"
                      type="number"
                      min={MIN_SECURING_COUNT_WHEN_CHECKED}
                      step={1}
                      inputMode="numeric"
                      aria-invalid={!!countErr}
                      aria-describedby={
                        countErrText
                          ? 'carrier-matsCount-error'
                          : countHint
                            ? 'carrier-matsCount-shortfall'
                            : undefined
                      }
                      className="w-24 tabular-nums"
                      disabled={submitting}
                      {...form.register('matsCount', {
                        setValueAs: (v) => (v === '' || v === null ? undefined : Number(v)),
                      })}
                    />
                    <span className="text-xs text-text-sub">{tCommon('pcsShort')}</span>
                  </div>
                  {countErrText ? (
                    <FormMessage id="carrier-matsCount-error">{countErrText}</FormMessage>
                  ) : countHint ? (
                    <p
                      id="carrier-matsCount-shortfall"
                      className="flex items-start gap-1.5 text-sm text-danger"
                    >
                      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
                      <span>{t('securing.formHint', countHint)}</span>
                    </p>
                  ) : null}
                </FormItem>
              </RevealInset>
            )}
          </FormItem>

          {formError && (
            <p role="alert" className="text-sm text-danger">
              {formError}
            </p>
          )}

          <DialogFooter className="max-sm:flex-col-reverse max-sm:items-stretch">
            <Button
              type="button"
              variant="outline"
              className="max-sm:min-h-11"
              onClick={() => onOpenChange(false)}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" className="max-sm:min-h-11" disabled={submitting}>
              {submitting && <Loader2 size={14} className="animate-spin" aria-hidden />}
              {tCommon('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
