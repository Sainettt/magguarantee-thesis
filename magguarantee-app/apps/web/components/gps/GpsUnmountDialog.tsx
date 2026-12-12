'use client';

// <GpsUnmountDialog> — «Zdejmij z pojazdu…» of a `uzywany` device (docs/14
// §20.9.2; docs/31 stage 11): `POST /gps-devices/:id/unmount { to, notes? }`.
//
//   • «Pojazd {vehicle} zostanie bez urządzenia GPS.» (`formatVehicleLabel`,
//     «WGM1234 · 117»);
//   • where the device goes — two radio cards, NO preselection (the choice is
//     deliberate): «Wolne — sprawne, gotowe do montażu» / «Serwis — do naprawy»;
//   • «Notatka» — optional (blank = keep the device's note).
//
// The radio cards are native `<input type="radio">` in a `<fieldset>` (the
// `<RadioCard>` recipe of `ResetPasswordDialog`; the app has no Radix
// RadioGroup) — arrow keys and the roving tab stop come from the browser.
// The device was unmounted / deleted meanwhile → toast, registry refetched,
// dialog closed.

import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  GPS_DEVICE_NOTES_MAX,
  formatVehicleLabel,
  UnmountGpsDeviceSchema,
  type GpsDeviceDto,
  type GpsDeviceUnmountTarget,
} from '@magguarantee/shared';

import { FormField } from '@/components/forms/Form';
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
import { useGpsErrorFeedback } from '@/lib/hooks/useGpsErrorFeedback';
import { useUnmountGpsDevice } from '@/lib/hooks/useGpsDevices';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import { cn } from '@/lib/utils';

const FormSchema = z.object(UnmountGpsDeviceSchema.shape);

interface FormValues {
  to: GpsDeviceUnmountTarget | undefined;
  notes: string;
}

const TARGETS: readonly { value: GpsDeviceUnmountTarget; labelKey: 'toFree' | 'toService' }[] = [
  { value: 'wolny', labelKey: 'toFree' },
  { value: 'serwis', labelKey: 'toService' },
];

export interface GpsUnmountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The `uzywany` device to unmount (`null` while closed). */
  device: GpsDeviceDto | null;
}

export function GpsUnmountDialog({ open, onOpenChange, device }: GpsUnmountDialogProps) {
  const t = useTranslations('gpsDevices');
  const tCommon = useTranslations('common');
  const feedback = useGpsErrorFeedback();
  const errorId = useId();

  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema) as never,
    defaultValues: { to: undefined, notes: '' },
  });

  // Blank on open / another device only — a live refetch handing the same
  // device as a new object must not wipe the typed note (docs/35 п. 30).
  useReseedOnOpen(open, [device?.id ?? null], () => {
    form.reset({ to: undefined, notes: '' });
  });

  const close = () => onOpenChange(false);

  const unmountM = useUnmountGpsDevice({
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (unmounted) => {
      toast.success(t('toast.unmounted', { number: unmounted.number }));
      close();
    },
    onError: (err) => {
      if (feedback.toast(err).stale) close();
    },
  });

  const onSubmit = form.handleSubmit((values) => {
    if (!device || !values.to) return;
    // Parsed values: the shared `notes` schema maps an empty note to `null`.
    const notes = (values.notes ?? '').trim();
    unmountM.mutate({ id: device.id, to: values.to, ...(notes ? { notes } : {}) });
  });

  const errs = form.formState.errors;
  const chosen = form.watch('to');
  const submitting = unmountM.isPending;

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent className="max-w-[480px]">
        <form onSubmit={onSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>{t('unmount.title', { number: device?.number ?? '' })}</DialogTitle>
            <DialogDescription>
              {t('unmount.body', {
                vehicle: device?.vehicle ? formatVehicleLabel(device.vehicle) : '—',
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <fieldset
              aria-describedby={errs.to ? errorId : undefined}
              aria-invalid={errs.to ? true : undefined}
              className="space-y-2"
            >
              <legend className="mb-2 text-sm font-medium text-text">
                {t('unmount.target')}
                <span className="ml-0.5 text-danger" aria-hidden>
                  *
                </span>
              </legend>
              {TARGETS.map((target) => (
                <label
                  key={target.value}
                  className={cn(
                    'flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-[10px] border px-3.5 py-2.5 transition-colors',
                    'focus-within:ring-[3px] focus-within:ring-brand/30',
                    chosen === target.value ? 'border-brand bg-brand/5' : 'border-border hover:bg-input',
                    errs.to && chosen === undefined && 'border-danger',
                  )}
                >
                  <input
                    type="radio"
                    value={target.value}
                    className="h-4 w-4 accent-brand"
                    {...form.register('to')}
                  />
                  <span className="text-sm font-semibold text-text">
                    {t(`unmount.${target.labelKey}`)}
                  </span>
                </label>
              ))}
              {errs.to ? (
                <p id={errorId} role="alert" className="text-sm text-danger">
                  {t('unmount.targetRequired')}
                </p>
              ) : null}
            </fieldset>

            <FormField
              label={t('form.notes')}
              htmlFor="gps-unmount-notes"
              error={errs.notes ? t('form.notesTooLong', { max: GPS_DEVICE_NOTES_MAX }) : undefined}
            >
              <Textarea
                id="gps-unmount-notes"
                rows={2}
                maxLength={GPS_DEVICE_NOTES_MAX}
                placeholder={device?.notes ?? undefined}
                {...form.register('notes')}
              />
            </FormField>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={close} disabled={submitting}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting} aria-busy={submitting}>
              {submitting ? tCommon('saving') : t('unmount.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
