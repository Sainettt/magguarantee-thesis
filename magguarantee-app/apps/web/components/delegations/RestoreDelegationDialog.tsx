'use client';

// docs/14 §22.3 (docs/33 §4.2, stage 5a) — «Przywrócić wyjazd?», the admin's
// confirmation for `POST /delegations/:id/restore`. A centred <Dialog> stacked
// over the wyjazd card (§7.1; Escape closes only this one, overlay stack).
//
// Honest and short (U9): the dates do not change, there is no more auto-cancel,
// the trip planner becomes the tractor's current one, e-mails go out. The
// refusals render INSIDE the dialog (`role="alert"`) and disable the primary
// button — a retry would not help:
//   409                                    → «ma już inny aktywny wyjazd»
//   422 DELEGATION_RESTORE_VEHICLE_INACTIVE → «ciągnik … lub przewoźnik …» (decision 32)
//   422 VEHICLE_AWAITING_ASSIGNMENT        → «ciągnik … nie ma planisty / zespołu»
//                                            (stage A 2026-11-13, docs/14 §7.9.22;
//                                            `extensions.missing` names which)
//   422 DELEGATION_NOT_RESTORABLE / 404     → «dane się zmieniły» + the lists refetch
//   anything else                          → toast, dialog stays open
// The dismiss button is «Wróć», not «Anuluj» — next to a cancelled trip
// «Anuluj» reads two ways (precedent: the carrier cancel dialog `cancelBack`).
//
// Success hands the updated DTO to `onRestored`; the card stays open with it.

import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { formatVehicleLabel, type DelegationDto } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import {
  restoreAssignmentGaps,
  restoreDelegationErrorKind,
  type RestoreDelegationErrorKind,
} from '@/lib/api/problemCode';
import {
  RESTORE_ERROR_MESSAGE_KEY,
  isCalendarDayPast,
  restoreMissingSelect,
  type RestoreMissingSelect,
} from '@/lib/delegations/restoreDialog';
import { formatDateFull } from '@/lib/format/numbers';
import {
  DELEGATIONS_KEY,
  useRestoreDelegation,
} from '@/lib/hooks/useDelegations';

export interface RestoreDelegationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  delegation: DelegationDto;
  /** The restored wyjazd as the api answered it. */
  onRestored: (restored: DelegationDto) => void;
}

export function RestoreDelegationDialog({
  open,
  onOpenChange,
  delegation,
  onRestored,
}: RestoreDelegationDialogProps) {
  const t = useTranslations('carrier.delegations.restore');
  const qc = useQueryClient();
  const [error, setError] = useState<RestoreDelegationErrorKind | null>(null);
  // `errorAwaiting` only — what the tractor lacks (`extensions.missing`).
  const [missing, setMissing] = useState<RestoreMissingSelect>('unknown');

  // A fresh dialog never shows the refusal of an earlier attempt.
  useEffect(() => {
    if (open) setError(null);
  }, [open, delegation.id]);

  const restoreM = useRestoreDelegation({
    onSuccess: (restored) => {
      toast.success(t('toast'));
      onRestored(restored);
      onOpenChange(false);
    },
    onError: (err) => {
      const kind = restoreDelegationErrorKind(err);
      if (kind === null) {
        toast.error(t('errorToast'));
        return;
      }
      setMissing(restoreMissingSelect(restoreAssignmentGaps(err)));
      setError(kind);
      // The row is not what the list shows any more — refetch it.
      if (kind === 'stale') qc.invalidateQueries({ queryKey: DELEGATIONS_KEY });
    },
  });

  const vehicle = delegation.vehicle
    ? formatVehicleLabel(delegation.vehicle)
    : '—';
  const date = formatDateFull(delegation.departureAt);
  const planner = delegation.vehicle?.planner ?? null;
  const pending = restoreM.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>
            {t('description', { vehicle, date })}
          </DialogDescription>
        </DialogHeader>

        <ul className="list-disc space-y-1 pl-5 text-sm text-text-sub">
          <li className="font-medium text-text">{t('noAutoCancel')}</li>
          <li>{t('datesKept')}</li>
          {isCalendarDayPast(delegation.departureAt, new Date()) ? (
            <li>{t('departurePast', { date })}</li>
          ) : null}
          {planner ? (
            <li>{t('planner', { name: planner.name ?? planner.login })}</li>
          ) : null}
          <li>{t('mail')}</li>
        </ul>

        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {t(RESTORE_ERROR_MESSAGE_KEY[error], { vehicle, missing })}
          </p>
        ) : null}

        <DialogFooter className="flex-col-reverse items-stretch sm:flex-row sm:items-center">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-[44px] sm:min-h-0"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {t('back')}
          </Button>
          <Button
            type="button"
            size="sm"
            className="min-h-[44px] gap-1.5 sm:min-h-0"
            onClick={() => restoreM.mutate({ id: delegation.id })}
            disabled={pending || error !== null}
          >
            <RotateCcw size={14} aria-hidden="true" />
            {pending ? t('pending') : t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
