'use client';

// <GpsMountDialog> — «Zamontuj w pojeździe…» of a `wolny` device (docs/14
// §20.9.2; docs/31 stage 11): `POST /gps-devices/:id/mount { vehicleId,
// notes? }`.
//
//   • «Pojazd» — a `<SearchSelect>` in SERVER mode (docs/14 §26, §20.9.3
//     amendment of docs/41 stage 3) of the vehicles a device may go into:
//     live, «włączone», carrier aktywny, WITHOUT a device
//     (`GET /gps-devices/mountable-vehicles?q=` — the api searches plate /
//     side number / carrier; the query comes from `onSearch`, debounced
//     250 ms; the previous rows stay while a new query loads). One row:
//     «WGM1234 · 7 · Trans-Pol» — plate first (<VehicleLabel>); no side
//     number → «WGM1234 · Trans-Pol». The list loads when the dialog opens.
//     A row without an approved umowa carries the `AlertTriangle` with sr
//     text (the `badge` slot). A failed load → «Spróbuj ponownie».
//   • No approved umowa GPS on the picked vehicle → the amber hint «Bez
//     zatwierdzonej umowy GPS auto nie liczy się do „Auta z GPS”…» (п. 18) —
//     a hint, NOT a block (the registry mount does not check the umowa).
//   • «Notatka» — optional (blank = keep the device's note).
//
// Errors: the vehicle got a device meanwhile / is no longer mountable → an
// error on the field and the list is refetched; the DEVICE changed meanwhile
// (another opiekun mounted / serviced it, or deleted it) → toast, registry
// refetched, dialog closed.

import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  GPS_DEVICE_ERROR,
  GPS_DEVICE_NOTES_MAX,
  MountGpsDeviceSchema,
  VEHICLE_LABEL_SEPARATOR,
  formatVehicleLabel,
  type GpsDeviceDto,
  type MountableVehicleDto,
} from '@magguarantee/shared';

import { FormField, FormItem, FormLabel } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { Textarea } from '@/components/ui/Textarea';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { gpsProblem } from '@/lib/gps/errors';
import { useGpsErrorFeedback } from '@/lib/hooks/useGpsErrorFeedback';
import { useMountGpsDevice, useMountableVehicles } from '@/lib/hooks/useGpsDevices';
import { useReseedOnOpen } from '@/lib/hooks/useReseedOnOpen';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

const FormSchema = z.object(MountGpsDeviceSchema.shape);

interface FormValues {
  vehicleId: string;
  notes: string;
}

export interface GpsMountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The `wolny` device to mount (`null` while closed). */
  device: GpsDeviceDto | null;
}

export function GpsMountDialog({ open, onOpenChange, device }: GpsMountDialogProps) {
  const t = useTranslations('gpsDevices');
  const tCommon = useTranslations('common');
  const feedback = useGpsErrorFeedback();
  const [vehicle, setVehicle] = useState<MountableVehicleDto | null>(null);
  const [vehicleError, setVehicleError] = useState<string | null>(null);
  // The picker's query (server mode — `<SearchSelect>` debounces it).
  const [vehicleQuery, setVehicleQuery] = useState('');

  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema) as never,
    defaultValues: { vehicleId: '', notes: '' },
  });

  // Blank on open / another device only — a live refetch handing the same
  // device as a new object must not wipe the picked vehicle (docs/35 п. 30).
  useReseedOnOpen(open, [device?.id ?? null], () => {
    form.reset({ vehicleId: '', notes: '' });
    setVehicle(null);
    setVehicleError(null);
    setVehicleQuery('');
  });

  const vehiclesQ = useMountableVehicles(vehicleQuery, { enabled: open });
  const vehicleItems = useMemo(() => vehiclesQ.data?.items ?? [], [vehiclesQ.data]);
  const vehicleOptions = useMemo(
    () =>
      vehicleItems.map((v) =>
        mountVehicleOption(v, {
          label: t('mount.vehicleOption', { vehicle: formatVehicleLabel(v), carrier: v.carrier.name }),
          noAgreement: t('mount.noAgreementShort'),
        }),
      ),
    [vehicleItems, t],
  );

  const close = () => onOpenChange(false);

  const mountM = useMountGpsDevice({
    meta: SUPPRESS_GLOBAL_ERROR,
    onSuccess: (mounted) => {
      toast.success(t('toast.mounted', { number: mounted.number }));
      close();
    },
    onError: (err) => {
      const code = gpsProblem(err)?.code;
      if (
        code === GPS_DEVICE_ERROR.vehicleHasDevice ||
        code === GPS_DEVICE_ERROR.vehicleNotMountable
      ) {
        // The VEHICLE changed: say so on the field; the list refetches (the
        // registry key covers the mountable list).
        setVehicleError(feedback.describe(err).message);
        return;
      }
      // The DEVICE changed (or the request failed): the toast tells, and a
      // stale row is refetched — then this dialog has nothing left to do.
      if (feedback.toast(err).stale) close();
    },
  });

  const onSubmit = form.handleSubmit((values) => {
    if (!device) return;
    // Parsed values: the shared `notes` schema maps an empty note to `null`.
    const notes = (values.notes ?? '').trim();
    mountM.mutate({
      id: device.id,
      vehicleId: values.vehicleId,
      ...(notes ? { notes } : {}),
    });
  });

  const errs = form.formState.errors;
  const vehicleMessage = vehicleError ?? (errs.vehicleId ? t('mount.vehicleRequired') : undefined);
  const submitting = mountM.isPending;
  const hintId = useId();
  const errorId = useId();

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent className="max-w-[520px]">
        <form onSubmit={onSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {t('mount.title', { number: device?.number ?? '' })}
            </DialogTitle>
            <DialogDescription>{t('statusTooltip.wolny')}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <FormItem>
              {/* `id` — the trigger is named «{label}, {vehicle}» (docs/14 §26.5). */}
              <FormLabel id="gps-mount-vehicle-label" htmlFor="gps-mount-vehicle" required>
                {t('mount.vehicle')}
              </FormLabel>
              <Controller
                control={form.control}
                name="vehicleId"
                render={({ field }) => (
                  <SearchSelect
                    ref={field.ref}
                    id="gps-mount-vehicle"
                    value={field.value}
                    onChange={(id) => {
                      setVehicle(vehicleItems.find((v) => v.id === id) ?? null);
                      setVehicleError(null);
                      field.onChange(id);
                    }}
                    onBlur={field.onBlur}
                    options={vehicleOptions}
                    selectedOption={
                      vehicle
                        ? mountVehicleOption(vehicle, {
                            label: t('mount.vehicleOption', {
                              vehicle: formatVehicleLabel(vehicle),
                              carrier: vehicle.carrier.name,
                            }),
                            noAgreement: t('mount.noAgreementShort'),
                          })
                        : undefined
                    }
                    onSearch={setVehicleQuery}
                    // Fetching with rows on screen keeps them (the previous
                    // query's); without rows — the loading row.
                    loading={vehiclesQ.isFetching}
                    error={vehiclesQ.isError && !vehiclesQ.isFetching && vehicleItems.length === 0}
                    onRetry={() => void vehiclesQ.refetch()}
                    placeholder={t('mount.vehiclePlaceholder')}
                    searchPlaceholder={t('mount.vehicleSearch')}
                    emptyText={t('mount.noVehicles')}
                    invalid={Boolean(vehicleMessage)}
                    describedBy={
                      [vehicleMessage ? errorId : null, vehicle && !vehicle.hasApprovedGpsContract ? hintId : null]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                  />
                )}
              />
              {vehicleMessage ? (
                <p id={errorId} role="alert" className="text-sm text-danger">
                  {vehicleMessage}
                </p>
              ) : null}
              {vehicle && !vehicle.hasApprovedGpsContract ? (
                <p
                  id={hintId}
                  className="flex items-start gap-1.5 text-xs text-warning-dark dark:text-warning"
                >
                  <AlertTriangle size={12} aria-hidden className="mt-0.5 shrink-0" />
                  <span>{t('mount.noAgreement')}</span>
                </p>
              ) : null}
            </FormItem>

            <FormField
              label={t('form.notes')}
              htmlFor="gps-mount-notes"
              error={errs.notes ? t('form.notesTooLong', { max: GPS_DEVICE_NOTES_MAX }) : undefined}
            >
              <Textarea
                id="gps-mount-notes"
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
              {submitting ? tCommon('saving') : t('mount.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A vehicle as a `<SearchSelect>` option: `label` — the one-line string
 * «WGM1234 · 117 · Trans-Pol» (`title`, the trigger's full text); `render` —
 * the same with `<VehicleLabel inline>`; no approved umowa — the
 * `AlertTriangle` with its sr text in the `badge` slot. The carrier stays on
 * the one line, as before (§20.9.3: «вид прежний»).
 */
function mountVehicleOption(
  vehicle: MountableVehicleDto,
  text: { label: string; noAgreement: string },
): SearchSelectOption {
  return {
    value: vehicle.id,
    label: text.label,
    render: <VehicleOption vehicle={vehicle} />,
    badge: vehicle.hasApprovedGpsContract ? undefined : (
      <span title={text.noAgreement}>
        <AlertTriangle size={12} aria-hidden className="text-warning-dark dark:text-warning" />
        <span className="sr-only">{text.noAgreement}</span>
      </span>
    ),
  };
}

/** One vehicle of the picker: «WGM1234 · 117 · Trans-Pol» (plate first). */
function VehicleOption({ vehicle }: { vehicle: MountableVehicleDto }) {
  return (
    <>
      <VehicleLabel
        layout="inline"
        plateNumber={vehicle.plateNumber}
        sideNumber={vehicle.sideNumber}
      />
      <span className="text-text-sub">
        {VEHICLE_LABEL_SEPARATOR}
        {vehicle.carrier.name}
      </span>
    </>
  );
}
