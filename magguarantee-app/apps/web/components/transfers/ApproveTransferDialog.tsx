'use client';

// docs/14 §17.5.5 — «Zatwierdzić przekazanie?». A `max-w-md` <Dialog> on the
// §7.10.2 recipe: close on success, stay open on failure.
//
// The consequence list is R5/R6 in plain words — after the click the vehicle
// is the new planista's at once, not-yet-departed trips move with it, a trip
// «W trasie» stays with the previous planista until it returns — and (Teams T2,
// §7.9.20 D) the vehicle joins the new planista's ACTIVE team when it differs
// from its current one (`approveEffectTeam`). Optional
// comment (U3). Refusals are shown inside the dialog; a stale request (409 —
// decided meanwhile, or the vehicle's planista changed, U6) refreshes the list
// and removes the primary action.
//
// A RESIGNATION (2026-11-17, §17.16.3) — «Zatwierdzić rezygnację?»: its own
// description, and the consequences in the words of the removal (§7.9.23 B —
// the outcome is the same, so are the words) plus «{from} loses access». The
// primary stays `default`: a decision on someone's own request, guarded by the
// list. A 422 `VEHICLE_HAS_ACTIVE_DELEGATION` (a trip appeared after the list
// loaded) replaces the consequences and the comment with the amber note, the
// primary goes, the list is re-read — the card then shows its disabled
// «Zatwierdź» with the same note.

import { zodResolver } from '@hookform/resolvers/zod';
import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { formatVehicleLabel, type PlannerTransferDto } from '@magguarantee/shared';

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
import { LockNotice } from '@/components/ui/LockNotice';
import { Textarea } from '@/components/ui/Textarea';
import {
  useApprovePlannerTransfer,
  useInvalidateTransferViews,
} from '@/lib/hooks/usePlannerTransfers';
import { resignationApproveEffects } from '@/lib/transfers/plannerResignation';
import {
  PLANNER_TRANSFER_REASON_MAX,
  approveFormSchema,
  type ApproveFormValues,
} from '@/lib/transfers/transferForms';
import {
  decisionErrorKind,
  type DecisionErrorKind,
} from '@/lib/transfers/transferErrors';
import { approveEffectTeam, personName } from '@/lib/transfers/transferUi';

/** Refusals shown in the `role="alert"` slot (an unfinished trip is a note instead). */
type InlineError = Exclude<DecisionErrorKind, 'generic' | 'reasonInvalid' | 'activeTrip'>;

export const DECISION_ERROR_KEY: Record<InlineError, string> = {
  stale: 'decisionErrors.stale',
  targetInactive: 'decisionErrors.targetInactive',
  vehicleInactive: 'decisionErrors.vehicleInactive',
  forbidden: 'decisionErrors.forbidden',
};

export interface ApproveTransferDialogProps {
  /** The request to approve; `null` = closed. */
  transfer: PlannerTransferDto | null;
  onOpenChange: (open: boolean) => void;
}

export default function ApproveTransferDialog({
  transfer,
  onOpenChange,
}: ApproveTransferDialogProps) {
  const t = useTranslations('transfers');
  const tCommon = useTranslations('common');
  const open = transfer !== null;

  const schema = useMemo(
    () =>
      approveFormSchema({
        commentTooLong: t('request.reasonTooLong', {
          max: PLANNER_TRANSFER_REASON_MAX,
        }),
      }),
    [t],
  );
  const form = useForm<ApproveFormValues>({
    resolver: zodResolver(schema),
    mode: 'onChange',
    defaultValues: { comment: '' },
  });

  const [inlineError, setInlineError] = useState<InlineError | null>(null);
  // 422 `VEHICLE_HAS_ACTIVE_DELEGATION` on a resignation (§17.16.3).
  const [tripBlocked, setTripBlocked] = useState(false);
  const transferId = transfer?.id ?? null;
  useEffect(() => {
    if (!transferId) return;
    form.reset({ comment: '' });
    setInlineError(null);
    setTripBlocked(false);
  }, [transferId, form]);

  const approveM = useApprovePlannerTransfer();
  const invalidate = useInvalidateTransferViews();

  const resignation = transfer?.kind === 'resignation';
  const vehicleLabel = transfer ? formatVehicleLabel(transfer.vehicle) : '';
  const from = transfer ? personName(transfer.fromPlanner) : '';
  const to = transfer ? personName(transfer.toPlanner) : '';
  // T2 (§7.9.20 D) — the vehicle follows the new planista's active team.
  const effectTeam = transfer && !resignation ? approveEffectTeam(transfer) : null;
  const resignEffects =
    transfer && resignation
      ? resignationApproveEffects({
          // The vehicle keeps its team (decision 4) — say so when it has one.
          teamName: transfer.vehicle.dispatchTeam?.name ?? null,
          from,
        })
      : [];
  // The card disables «Zatwierdź» while blocked; this covers a stale target.
  const activeTrip =
    tripBlocked || (resignation && transfer?.approveBlockedBy === 'active_trip');

  const onSubmit = form.handleSubmit(async (values) => {
    if (!transfer) return;
    setInlineError(null);
    try {
      await approveM.mutateAsync({ transfer, comment: values.comment });
      toast.success(
        resignation
          ? t('approve.successResignation', { plate: vehicleLabel })
          : t('approve.success', { vehicle: vehicleLabel, to }),
      );
      onOpenChange(false);
    } catch (err) {
      const kind = decisionErrorKind(err);
      if (kind === 'generic' || kind === 'reasonInvalid') {
        toast.error(t('decisionErrors.generic'));
        return;
      }
      if (kind === 'activeTrip') {
        // The list loaded before the trip existed — re-read it.
        invalidate(transfer.vehicle.id);
        setTripBlocked(true);
        return;
      }
      if (kind === 'stale') invalidate(transfer.vehicle.id);
      setInlineError(kind);
    }
  });

  const submitting = approveM.isPending;
  // Every inline refusal is final for THIS request — no retry offered.
  const blocked = inlineError !== null || activeTrip;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form
          noValidate
          onSubmit={(e) => {
            e.stopPropagation();
            void onSubmit(e);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {resignation ? t('approve.titleResignation') : t('approve.title')}
            </DialogTitle>
            <DialogDescription>
              {transfer
                ? resignation
                  ? t('resign.decisionDescription', { plate: vehicleLabel, from })
                  : t('approve.description', { vehicle: vehicleLabel, from, to })
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {activeTrip ? (
              <p
                role="note"
                className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
              >
                {t('card.approveBlockedActiveTrip')}
              </p>
            ) : (
              <>
                <LockNotice icon={Info}>
                  {resignation ? (
                    <ul className="list-disc space-y-1 pl-4">
                      {resignEffects.map((effect, i) => (
                        <li
                          key={effect.key}
                          // The main consequence first, stronger (§7.9.23 B).
                          className={i === 0 ? 'font-medium text-text' : undefined}
                        >
                          {'values' in effect ? t(effect.key, effect.values) : t(effect.key)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="list-disc space-y-1 pl-4">
                      <li>{t('approve.effectVehicle', { to })}</li>
                      <li>{t('approve.effectTrips', { from, to })}</li>
                      <li>{t('approve.effectHistory', { from })}</li>
                      {effectTeam !== null && (
                        <li>{t('approve.effectTeam', { team: effectTeam })}</li>
                      )}
                    </ul>
                  )}
                </LockNotice>

                <FormField
                  label={t('approve.comment')}
                  htmlFor="transfer-approve-comment"
                  error={form.formState.errors.comment?.message}
                >
                  <Textarea
                    id="transfer-approve-comment"
                    rows={2}
                    maxLength={PLANNER_TRANSFER_REASON_MAX}
                    disabled={submitting || blocked}
                    {...form.register('comment')}
                  />
                </FormField>
              </>
            )}

            {inlineError && (
              <p className="text-sm text-danger" role="alert">
                {t(DECISION_ERROR_KEY[inlineError])}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {blocked ? tCommon('close') : tCommon('cancel')}
            </Button>
            {!blocked && (
              <Button
                type="submit"
                size="sm"
                disabled={submitting || !form.formState.isValid}
              >
                {resignation ? t('approve.confirmResignation') : t('approve.confirm')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export { ApproveTransferDialog };
