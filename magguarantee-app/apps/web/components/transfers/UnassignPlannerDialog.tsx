'use client';

// docs/14 §7.9.23 B — «Zdjąć planistę z ciągnika?» (stage B of «a vehicle
// without a planista and a team», 2026-11-13). A confirm-with-input dialog
// (the §17.5.5 recipe: await the mutation, close on success, stay on a
// refusal), opened from two places:
//   1. the vehicle EDIT form, «Planista» cell (A5) — stacked over the form;
//      the removal is immediate, independent of «Zapisz» (`fromForm`);
//   2. the «Obecnie» node of the planner journal — the vehicle card (admin)
//      and «Historia planistów» from a request card (lider).
//
// What the dialog shows comes from the journal (`GET /vehicles/:id/planner-
// history`, the same cache entry both entry points read): the pending request
// (its consequence line) and `unassign.blockedBy` (an unfinished trip known in
// advance — the explanation replaces the form). A pending RESIGNATION
// (2026-11-17, §7.9.24 decision 9) gets its own line — it is cancelled, and
// approving it instead would keep the planista's request in the journal; the
// removal itself is not blocked. Refusals (§7.9.23 B
// «Состояния», `unassignDialogView`):
//   * 422 `VEHICLE_HAS_ACTIVE_DELEGATION` — the same explanation as in advance;
//   * 409 `VEHICLE_PLANNER_CHANGED` / 403 — an alert, the primary removed, the
//     data re-read (`onStale` lets the vehicle form re-read its own copy);
//   * 422 on `reason` — under the field; network / 5xx — a toast, the dialog
//     and the typed reason stay.
// While sending, Escape, the overlay and «×» do not close it.
//
// The 200 body is the journal after the removal — the hook writes it into the
// cache (a lider can no longer re-read it, U11), `onUnassigned` hands it on.

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  formatVehicleLabel,
  type VehiclePlannerHistoryDto,
} from '@magguarantee/shared';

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
import { Textarea } from '@/components/ui/Textarea';
import {
  invalidateAfterUnassignRefusal,
  useUnassignVehiclePlanner,
  useVehiclePlannerHistory,
} from '@/lib/hooks/usePlannerTransfers';
import { pendingTransferOf } from '@/lib/transfers/plannerTimeline';
import { isHistoryForbidden } from '@/lib/transfers/transferErrors';
import {
  PLANNER_TRANSFER_REASON_MAX,
  unassignFormSchema,
  type UnassignFormValues,
} from '@/lib/transfers/transferForms';
import { personName } from '@/lib/transfers/transferUi';
import {
  unassignDialogView,
  unassignEffects,
  unassignErrorKind,
  unassignRequestBody,
  type UnassignServerBlock,
} from '@/lib/transfers/unassignPlanner';

/** The vehicle whose planista is removed. */
export interface UnassignPlannerVehicle {
  id: string;
  plateNumber: string;
  /** The side number — secondary, beside the plate. */
  sideNumber?: string | null;
  /** Its CURRENT team — it stays (decision 4); `null` → no «team» line. */
  dispatchTeam: { id: string; name: string } | null;
}

/** The planista the user sees on screen — the one removed (`plannerId` of the body). */
export interface UnassignPlannerPerson {
  id: string;
  name: string | null;
  login: string;
}

export interface UnassignPlannerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vehicle: UnassignPlannerVehicle | null;
  planner: UnassignPlannerPerson | null;
  /** Opened over the vehicle form → the «independent of Zapisz» line (point 1). */
  fromForm?: boolean;
  /** After the success toast and the close — the journal after the removal. */
  onUnassigned?: (history: VehiclePlannerHistoryDto) => void;
  /** 409 — the planista changed meanwhile: the host re-reads its own copy too. */
  onStale?: () => void;
}

export default function UnassignPlannerDialog({
  open,
  onOpenChange,
  vehicle,
  planner,
  fromForm = false,
  onUnassigned,
  onStale,
}: UnassignPlannerDialogProps) {
  const t = useTranslations('transfers');
  const tCommon = useTranslations('common');
  const qc = useQueryClient();
  const ids = useId();
  const reasonId = `${ids}-reason`;
  const hintId = `${ids}-hint`;
  const counterId = `${ids}-counter`;
  const errorId = `${ids}-error`;

  const vehicleId = vehicle?.id ?? null;
  // The same cache entry the entry point already holds (no extra request
  // unless it is stale); the dialog reads its `unassign` block and pending.
  const historyQ = useVehiclePlannerHistory(vehicleId, { enabled: open });
  const history = historyQ.data;
  const readForbidden = historyQ.isError && isHistoryForbidden(historyQ.error);

  const schema = useMemo(
    () =>
      unassignFormSchema({
        reasonRequired: t('request.reasonRequired'),
        reasonTooLong: t('request.reasonTooLong', {
          max: PLANNER_TRANSFER_REASON_MAX,
        }),
      }),
    [t],
  );
  const form = useForm<UnassignFormValues>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: { reason: '' },
  });

  const [serverBlock, setServerBlock] = useState<UnassignServerBlock | null>(null);
  useEffect(() => {
    if (!open) return;
    form.reset({ reason: '' });
    setServerBlock(null);
  }, [open, vehicleId, form]);

  const unassignM = useUnassignVehiclePlanner();
  const submitting = unassignM.isPending;

  const view = unassignDialogView({
    blockedBy: history?.unassign.blockedBy,
    // A 403 on the journal itself (a lider who lost the flag) is as final as
    // a 403 on the removal.
    serverBlock: serverBlock ?? (readForbidden ? 'forbidden' : null),
  });

  const pending = pendingTransferOf(history);
  const effects = unassignEffects({
    teamName: vehicle?.dispatchTeam?.name ?? null,
    pendingTo: pending && pending.kind === 'transfer' ? personName(pending.toPlanner) : null,
    pendingResignation: pending?.kind === 'resignation',
  });

  const label = vehicle ? formatVehicleLabel(vehicle) : '';

  // Escape / overlay / «×» are ignored while the request is in flight.
  const handleOpenChange = (next: boolean) => {
    if (!next && submitting) return;
    onOpenChange(next);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    if (!vehicle || !planner) return;
    try {
      const after = await unassignM.mutateAsync({
        vehicleId: vehicle.id,
        body: unassignRequestBody(planner.id, values.reason),
      });
      toast.success(t('unassign.success', { vehicle: label }));
      onOpenChange(false);
      onUnassigned?.(after);
    } catch (err) {
      const kind = unassignErrorKind(err);
      if (kind === 'generic') {
        toast.error(t('unassign.errors.generic'));
        return;
      }
      if (kind === 'reasonInvalid') {
        form.setError('reason', { message: t('request.reasonRequired') });
        return;
      }
      // The data under the dialog was stale — re-read it (the journal's
      // `unassign` block then agrees with what the api just said).
      invalidateAfterUnassignRefusal(qc);
      setServerBlock(kind);
      if (kind === 'stale') onStale?.();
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
            <DialogTitle>{t('unassign.title')}</DialogTitle>
            <DialogDescription>
              {vehicle
                ? t('unassign.description', {
                    vehicle: label,
                    planner: personName(planner),
                  })
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {view.note ? (
              <p
                role="note"
                className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
              >
                {t(`unassign.${view.note}`)}
              </p>
            ) : null}

            {view.showForm ? (
              <>
                <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
                  {effects.map((effect, i) => (
                    <li
                      key={effect.key}
                      className={i === 0 ? 'font-medium text-text' : undefined}
                    >
                      {'values' in effect
                        ? t(`unassign.${effect.key}`, effect.values)
                        : t(`unassign.${effect.key}`)}
                    </li>
                  ))}
                </ul>

                <FormItem>
                  <FormLabel htmlFor={reasonId} required>
                    {t('unassign.reason')}
                  </FormLabel>
                  <Textarea
                    id={reasonId}
                    rows={3}
                    maxLength={PLANNER_TRANSFER_REASON_MAX}
                    placeholder={t('unassign.reasonPlaceholder')}
                    aria-required="true"
                    aria-invalid={reasonError ? true : undefined}
                    aria-describedby={describedBy}
                    disabled={submitting || view.formDisabled}
                    {...form.register('reason')}
                  />
                  <div className="flex items-start justify-between gap-3">
                    <FormDescription id={hintId}>{t('unassign.reasonHint')}</FormDescription>
                    <p
                      id={counterId}
                      className="shrink-0 text-xs text-text-sub tabular-nums"
                    >
                      {t('request.reasonCounter', {
                        count: reasonLength,
                        max: PLANNER_TRANSFER_REASON_MAX,
                      })}
                    </p>
                  </div>
                  {reasonError ? (
                    <FormMessage id={errorId}>{reasonError}</FormMessage>
                  ) : null}
                </FormItem>

                {fromForm ? (
                  <p className="text-xs text-text-sub">{t('unassign.independentOfForm')}</p>
                ) : null}
              </>
            ) : null}

            {view.alert ? (
              <p
                role="alert"
                className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
              >
                {t(`unassign.errors.${view.alert}`)}
              </p>
            ) : null}
          </div>

          <DialogFooter>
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
            {view.showConfirm ? (
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                className="min-h-[44px] sm:min-h-0"
                disabled={submitting || !form.formState.isValid || !planner}
              >
                {submitting ? t('unassign.submitting') : t('unassign.confirm')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { UnassignPlannerDialog };
