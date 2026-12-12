'use client';

// <GpsDeviceFormDialog> — «Dodaj urządzenie» and «Edytuj» of the registry
// «Urządzenia GPS» (docs/14 §20.9.2 + the stage-13 note after §20.9.4;
// docs/31 stages 11 and 17).
//
//   create  «Numer urządzenia» + «ID urządzenia» (required) + «Notatka» →
//           `POST /gps-devices` (always `wolny`); a live duplicate number →
//           the field error «Urządzenie o tym numerze już istnieje.» (409
//           `GPS_DEVICE_NUMBER_TAKEN`);
//   edit    the number READ-ONLY + «ID urządzenia» (required when the device
//           already has one — it cannot be cleared; optional with a hint when
//           it has none) + «Notatka» → `PATCH /gps-devices/:id` with only what
//           changed (nothing changed → the dialog just closes).
//           With `gps_devices.rename` (admin, owner decision 2026-11-06 —
//           docs/14 «Поправка 2026-11-06» before §20.10) the number is an
//           input prefilled with the saved one, validated like on create, with
//           `form.numberRenameHint` under it; the title keeps the SAVED number
//           until the save succeeds. `number` goes into the PATCH only when its
//           trimmed value differs from the saved one (the api refuses the key
//           without the right even when unchanged — and without the right the
//           dialog never sends it). Its server errors are field errors on the
//           number (`gpsRenameNumberErrorKey`): «taken», «is a device ID»,
//           «rename forbidden» (403 — a stale session / a role change).
//
// A duplicate ID (409 `GPS_DEVICE_GPS_ID_TAKEN`, create and edit) is a field
// error on «ID urządzenia» — focus there, the typed value stays. A server
// error set on a field clears on the next edit of that field (RHF re-validates
// on change after a submit) — so reverting the number to the saved one clears
// a rename error and the rest can be saved. RHF + the shared Zod rules
// (`lib/gps/deviceForm.ts`); the messages are this app's keys, picked by the
// Zod issue code (the shared texts are a Polish fallback).

import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { useForm, type FieldError } from 'react-hook-form';
import { toast } from 'sonner';
import {
  GPS_DEVICE_ERROR,
  GPS_DEVICE_GPS_ID_MAX,
  GPS_DEVICE_NOTES_MAX,
  GPS_DEVICE_NUMBER_MAX,
  GPS_DEVICE_PLACEHOLDER,
  type GpsDeviceDto,
} from '@magguarantee/shared';

import {
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/forms/Form';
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
import { Textarea } from '@/components/ui/Textarea';
import {
  gpsDeviceCreateBody,
  gpsDeviceFormSchema,
  gpsDeviceUpdateBody,
  gpsIdErrorKey,
  isGpsIdRequired,
  numberErrorKey,
  showGpsIdMissingHint,
} from '@/lib/gps/deviceForm';
import { gpsProblem, gpsRenameNumberErrorKey } from '@/lib/gps/errors';
import { useCan } from '@/lib/hooks/useCan';
import { useGpsErrorFeedback } from '@/lib/hooks/useGpsErrorFeedback';
import { useCreateGpsDevice, useUpdateGpsDevice } from '@/lib/hooks/useGpsDevices';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

interface FormValues {
  number: string;
  gpsId: string;
  notes: string;
}

const NUMBER_INPUT = 'gps-device-number';
const NUMBER_ERROR = 'gps-device-number-error';
const NUMBER_HINT = 'gps-device-number-hint';
const GPS_ID_INPUT = 'gps-device-gpsId';
const GPS_ID_ERROR = 'gps-device-gpsId-error';
const GPS_ID_HINT = 'gps-device-gpsId-hint';

export interface GpsDeviceFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` = «Dodaj urządzenie»; a device = «Edytuj». */
  device: GpsDeviceDto | null;
}

export function GpsDeviceFormDialog({ open, onOpenChange, device }: GpsDeviceFormDialogProps) {
  const t = useTranslations('gpsDevices');
  const tCommon = useTranslations('common');
  const feedback = useGpsErrorFeedback();
  // Admin only (2026-11-06): the number is editable on «Edytuj» too.
  const canRename = useCan('gps_devices.rename');
  /** Editing without `gps_devices.rename` — the number is shown, not edited. */
  const numberReadOnly = device !== null && !canRename;
  const gpsIdRequired = isGpsIdRequired(device);

  // The rule of the ID depends on the device (required iff it already has
  // one), the number is validated on edit only with the right; RHF re-reads
  // `resolver` from the options on every render.
  const schema = useMemo(() => gpsDeviceFormSchema(device, canRename), [device, canRename]);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema) as never,
    defaultValues: { number: '', gpsId: '', notes: '' },
  });

  // Seed on open / another device only — a live refetch of the same device
  // must not wipe what is being typed (docs/35 п. 30).
  useReseedOnOpen(open, [device?.id ?? null], () => {
    form.reset({
      number: device?.number ?? '',
      gpsId: device?.gpsId ?? '',
      notes: device?.notes ?? '',
    });
  });

  const close = () => onOpenChange(false);

  /** 409 duplicate ID → onto «ID urządzenia» (create and edit); `true` = handled. */
  const gpsIdTaken = (err: unknown): boolean => {
    if (gpsProblem(err)?.code !== GPS_DEVICE_ERROR.gpsIdTaken) return false;
    form.setError(
      'gpsId',
      { type: 'server', message: t('errors.GPS_DEVICE_GPS_ID_TAKEN') },
      { shouldFocus: true },
    );
    return true;
  };

  const createM = useCreateGpsDevice({
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (created) => {
      toast.success(t('toast.created', { number: created.number }));
      close();
    },
    onError: (err) => {
      if (gpsProblem(err)?.code === GPS_DEVICE_ERROR.numberTaken) {
        form.setError('number', { type: 'server', message: t('form.duplicate') }, { shouldFocus: true });
        return;
      }
      if (gpsIdTaken(err)) return;
      feedback.toast(err);
    },
  });
  const updateM = useUpdateGpsDevice({
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: () => {
      toast.success(tCommon('saved'));
      close();
    },
    onError: (err) => {
      // The admin rename: «taken» / «is a device ID» / «forbidden» → onto the
      // number (only an editable field can show it; without the right the
      // number is never sent, so these codes cannot come).
      const numberKey = canRename ? gpsRenameNumberErrorKey(err) : null;
      if (numberKey) {
        form.setError('number', { type: 'server', message: t(numberKey) }, { shouldFocus: true });
        return;
      }
      if (gpsIdTaken(err)) return;
      // The device vanished meanwhile (another opiekun deleted it) → refetched, close.
      if (feedback.toast(err).stale) close();
    },
  });

  const submitting = createM.isPending || updateM.isPending;

  const onSubmit = form.handleSubmit((values) => {
    // The resolver hands back the PARSED values: the shared `notes` schema has
    // already turned an empty note into `null`, whatever `FormValues` says.
    if (!device) {
      createM.mutate(gpsDeviceCreateBody(values));
      return;
    }
    const body = gpsDeviceUpdateBody(device, values, canRename);
    if (body === null) {
      close();
      return;
    }
    updateM.mutate({ id: device.id, body });
  });

  const errs = form.formState.errors;
  const messages = useMemo(
    () => ({
      number: (e: FieldError | undefined): string | undefined => {
        if (!e) return undefined;
        if (e.type === 'server') return e.message;
        const key = numberErrorKey(e.type);
        if (key === 'numberTooLong') return t('form.numberTooLong', { max: GPS_DEVICE_NUMBER_MAX });
        if (key === 'numberPlaceholder') {
          return t('form.numberPlaceholder', { value: GPS_DEVICE_PLACEHOLDER });
        }
        return t('form.numberRequired');
      },
      gpsId: (e: FieldError | undefined): string | undefined => {
        if (!e) return undefined;
        if (e.type === 'server') return e.message;
        const key = gpsIdErrorKey(e.type);
        return key === 'gpsIdTooLong'
          ? t('form.gpsIdTooLong', { max: GPS_DEVICE_GPS_ID_MAX })
          : t('form.gpsIdRequired');
      },
      notes: (e: FieldError | undefined): string | undefined =>
        e ? t('form.notesTooLong', { max: GPS_DEVICE_NOTES_MAX }) : undefined,
    }),
    [t],
  );

  const gpsIdValue = form.watch('gpsId');
  const gpsIdError = messages.gpsId(errs.gpsId);
  const gpsIdHint = !gpsIdError && showGpsIdMissingHint(device, gpsIdValue);

  const numberError = numberReadOnly ? undefined : messages.number(errs.number);
  // The rename hint stays while the field is editable on «Edytuj» — shown
  // with an error too, so nothing jumps in and out under the field.
  const numberRenameHint = device !== null && !numberReadOnly;
  const numberDescribedBy =
    [numberError ? NUMBER_ERROR : null, numberRenameHint ? NUMBER_HINT : null]
      .filter(Boolean)
      .join(' ') || undefined;

  // The dialog's description is about the number: create — where a new device
  // lands; edit without the right — why it cannot change. The admin rename
  // has the field's own hint instead (the old «cannot be changed» would lie).
  const description =
    device === null ? t('form.numberHint') : numberReadOnly ? t('form.numberReadOnly') : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent className="max-w-[480px]">
        <form onSubmit={onSubmit} noValidate>
          <DialogHeader>
            {/* The SAVED number until the save succeeds (the rename too). */}
            <DialogTitle>
              {device ? t('form.titleEdit', { number: device.number }) : t('form.titleCreate')}
            </DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>

          <div className="space-y-4">
            <FormItem>
              <FormLabel htmlFor={NUMBER_INPUT} required={!numberReadOnly}>
                {t('form.number')}
              </FormLabel>
              {device && numberReadOnly ? (
                <Input
                  id={NUMBER_INPUT}
                  value={device.number}
                  readOnly
                  aria-readonly="true"
                  className="font-mono"
                />
              ) : (
                <Input
                  id={NUMBER_INPUT}
                  className="font-mono"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={GPS_DEVICE_NUMBER_MAX}
                  aria-required
                  aria-invalid={numberError ? true : undefined}
                  aria-describedby={numberDescribedBy}
                  {...form.register('number')}
                />
              )}
              {numberError ? <FormMessage id={NUMBER_ERROR}>{numberError}</FormMessage> : null}
              {numberRenameHint ? (
                <FormDescription id={NUMBER_HINT}>{t('form.numberRenameHint')}</FormDescription>
              ) : null}
            </FormItem>

            {/* Stage 13 — «ID urządzenia». No `maxLength`: a too-long paste is
                a field error, never a silent cut. */}
            <FormItem>
              <FormLabel htmlFor={GPS_ID_INPUT} required={gpsIdRequired}>
                {t('form.gpsId')}
              </FormLabel>
              <Input
                id={GPS_ID_INPUT}
                className="font-mono"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                aria-required={gpsIdRequired || undefined}
                aria-invalid={gpsIdError ? true : undefined}
                aria-describedby={gpsIdError ? GPS_ID_ERROR : gpsIdHint ? GPS_ID_HINT : undefined}
                {...form.register('gpsId')}
              />
              {gpsIdError ? (
                <FormMessage id={GPS_ID_ERROR}>{gpsIdError}</FormMessage>
              ) : gpsIdHint ? (
                <FormDescription id={GPS_ID_HINT}>{t('form.gpsIdMissingHint')}</FormDescription>
              ) : null}
            </FormItem>

            <FormField
              label={t('form.notes')}
              htmlFor="gps-device-notes"
              error={messages.notes(errs.notes)}
            >
              <Textarea
                id="gps-device-notes"
                rows={3}
                maxLength={GPS_DEVICE_NOTES_MAX}
                aria-invalid={errs.notes ? true : undefined}
                {...form.register('notes')}
              />
            </FormField>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={close} disabled={submitting}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting} aria-busy={submitting}>
              {submitting ? tCommon('saving') : device ? tCommon('save') : t('add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
