'use client';

// docs/14 §7.9.24 B — «Wniosek o rezygnację z ciągnika» (2026-11-17). The
// vehicle's CURRENT planista asks to be taken off it; his lider or an admin
// decides (§17.16). Opened from the footer of his vehicle card
// (<VehicleDetailModal> on «Flota») and stacked over it (W1: Escape closes only
// this layer).
//
// A confirm-with-input dialog on the §17.5.5 recipe (await the mutation, close
// on success, stay on a refusal). The primary is `default`, not destructive: a
// REQUEST he can still cancel — the point of no return is the approval.
//
//   * consequences — trips blocked after the approval (first) · the team stays
//     (only with one) · the vehicle leaves his fleet · nothing changes until
//     the decision;
//   * an unfinished trip (`resign.activeTrip` of the journal) — an amber note:
//     filing is NOT blocked, the approval will wait (decision 5);
//   * the reason — required, 3..500 after trim, hint + counter on one line;
//   * the info line — takes effect only after the decision, no notifications.
//
// The body is strictly `{ reason }`: the api reads the author from the session
// and re-checks he is the vehicle's planista under its row lock. Refusals
// (`resignErrorKind`) land in the footer slot and remove the primary:
// 409 — a request of either kind is pending (journal re-read → the card shows
// the pending badge and hint); 403 — he no longer plans it (vehicle, journal and
// fleet re-read; the reason stays read-only); 422 — the vehicle was switched
// off. A 422 on `reason` goes under the field; network / 5xx — a toast, the
// dialog and the typed reason stay. While sending, Escape / overlay / «×» do
// not close it.

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { FormDescription, FormItem, FormLabel, FormMessage } from '@/components/forms/Form';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { LockNotice } from '@/components/ui/LockNotice';
import { Textarea } from '@/components/ui/Textarea';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  invalidateAfterResignRefusal,
  useRequestPlannerResignation,
} from '@/lib/hooks/usePlannerTransfers';
import {
  resignDialogView,
  resignEffects,
  resignErrorKind,
  type ResignServerBlock,
} from '@/lib/transfers/plannerResignation';
import {
  PLANNER_TRANSFER_REASON_MAX,
  resignFormSchema,
  type ResignFormValues,
} from '@/lib/transfers/transferForms';

/** The vehicle the planista resigns from. */
export interface PlannerResignationVehicle {
  id: string;
  plateNumber: string;
  /** The side number — secondary, beside the plate. */
  sideNumber?: string | null;
  /** Carrier `name ?? login`; `null` when unknown. */
  carrierName: string | null;
  /** Its CURRENT team — it stays after the approval; `null` → no «team» line. */
  dispatchTeam: { id: string; name: string } | null;
}

export interface PlannerResignationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicle: PlannerResignationVehicle | null;
  /**
   * `resign.activeTrip` of the journal — the vehicle has an unfinished trip:
   * the note (filing is not blocked). Unknown → `false`, no note.
   */
  activeTrip: boolean;
  /** After the success toast and the close — the host moves focus (§7.9.24 D). */
  onSubmitted?: () => void;
  /** 403 — he no longer plans the vehicle: the host re-reads its own copy too. */
  onNotCurrent?: () => void;
}

export default function PlannerResignationDialog({
  open,
  onOpenChange,
  vehicle,
  activeTrip,
  onSubmitted,
  onNotCurrent,
}: PlannerResignationDialogProps) {
  const t = useTranslations('transfers');
  const tCommon = useTranslations('common');
  const qc = useQueryClient();
  const ids = useId();
  const reasonId = `${ids}-reason`;
  const hintId = `${ids}-hint`;
  const counterId = `${ids}-counter`;
  const errorId = `${ids}-error`;

  const schema = useMemo(
    () =>
      resignFormSchema({
        reasonRequired: t('request.reasonRequired'),
        reasonTooLong: t('request.reasonTooLong', {
          max: PLANNER_TRANSFER_REASON_MAX,
        }),
      }),
    [t],
  );
  const form = useForm<ResignFormValues>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: { reason: '' },
  });

  const vehicleId = vehicle?.id ?? null;
  const [serverBlock, setServerBlock] = useState<ResignServerBlock | null>(null);
  useEffect(() => {
    if (!open) return;
    form.reset({ reason: '' });
    setServerBlock(null);
  }, [open, vehicleId, form]);

  const resignM = useRequestPlannerResignation();
  const submitting = resignM.isPending;
  const view = resignDialogView(serverBlock);
  const effects = resignEffects(vehicle?.dispatchTeam?.name ?? null);

  // Escape / overlay / «×» are ignored while the request is in flight.
  const handleOpenChange = (next: boolean) => {
    if (!next && submitting) return;
    onOpenChange(next);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    if (!vehicle) return;
    try {
      await resignM.mutateAsync({ vehicleId: vehicle.id, reason: values.reason });
      toast.success(t('resign.success'));
      onOpenChange(false);
      onSubmitted?.();
    } catch (err) {
      const kind = resignErrorKind(err);
      if (kind === 'generic') {
        toast.error(t('resign.errors.generic'));
        return;
      }
      if (kind === 'reasonInvalid') {
        form.setError('reason', { message: t('request.reasonRequired') });
        return;
      }
      // The card under the dialog was stale — re-read it (the journal's
      // `resign` block and pending request then agree with the api).
      invalidateAfterResignRefusal(qc);
      setServerBlock(kind);
      if (kind === 'notCurrent') onNotCurrent?.();
    }
  });

  const reasonError = form.formState.errors.reason?.message;
  const reasonLength = form.watch('reason').length;
  const describedBy = [hintId, counterId, reasonError ? errorId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <form
          noValidate
          onSubmit={(e) => {
            // Never let the submit bubble (via the portal) into a host form.
            e.stopPropagation();
            void onSubmit(e);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('resign.title')}</DialogTitle>
            <DialogDescription>
              {vehicle ? (
                <>
                  <VehicleLabel
                    layout="inline"
                    plateNumber={vehicle.plateNumber}
                    sideNumber={vehicle.sideNumber}
                  />
                  {vehicle.carrierName ? ` · ${vehicle.carrierName}` : null}
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
              {effects.map((effect, i) => (
                <li
                  key={effect.key}
                  className={i === 0 ? 'font-medium text-text' : undefined}
                >
                  {'values' in effect ? t(effect.key, effect.values) : t(effect.key)}
                </li>
              ))}
            </ul>

            {activeTrip ? (
              // A state, not an error — and it does not block filing (decision 5).
              <p
                role="note"
                className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
              >
                {t('resign.activeTripNote')}
              </p>
            ) : null}

            <FormItem>
              <FormLabel htmlFor={reasonId} required>
                {t('resign.reason')}
              </FormLabel>
              <Textarea
                id={reasonId}
                rows={3}
                maxLength={PLANNER_TRANSFER_REASON_MAX}
                placeholder={t('resign.reasonPlaceholder')}
                aria-required="true"
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={describedBy}
                disabled={submitting || view.formDisabled}
                {...form.register('reason')}
              />
              <div className="flex items-start justify-between gap-3">
                <FormDescription id={hintId}>{t('resign.reasonHint')}</FormDescription>
                <p id={counterId} className="shrink-0 text-xs text-text-sub tabular-nums">
                  {t('request.reasonCounter', {
                    count: reasonLength,
                    max: PLANNER_TRANSFER_REASON_MAX,
                  })}
                </p>
              </div>
              {reasonError ? <FormMessage id={errorId}>{reasonError}</FormMessage> : null}
            </FormItem>

            <LockNotice icon={Info}>{t('resign.info')}</LockNotice>
          </div>

          <DialogFooter className="flex-wrap">
            {view.alertKey ? (
              <p className="mr-auto text-sm text-danger" role="alert">
                {t(view.alertKey)}
              </p>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] sm:min-h-0"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {view.dismiss === 'close' ? tCommon('close') : tCommon('cancel')}
            </Button>
            {view.showSubmit ? (
              <Button
                type="submit"
                size="sm"
                className="min-h-[44px] sm:min-h-0"
                disabled={submitting || !form.formState.isValid || !vehicle}
              >
                {submitting ? t('request.submitting') : t('resign.submit')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { PlannerResignationDialog };
