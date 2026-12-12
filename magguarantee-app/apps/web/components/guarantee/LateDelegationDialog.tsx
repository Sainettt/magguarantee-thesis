'use client';

// docs/14 §22.7 / docs/33 decision 25 (stage 5b) — «Wyjazd zgłoszony po
// terminie», opened by «Zgłoś wcześniejszy» on a carrier Porozumienie row whose
// tractor has a reported wyjazd planned past the break deadline. Such a wyjazd
// does not stop the counter, and a second «Zgłoś wyjazd» would hit the 409
// «one active wyjazd per tractor» — so the dialog offers the way out:
//
//   zgloszony → [Wróć] [Pokaż wyjazd] [Anuluj i zgłoś nowy]
//               the existing carrier cancel, then the new-wyjazd form with
//               this tractor preselected (`?vehicleId=`);
//   gotowy    → [Wróć] [Pokaż wyjazd] + «nie możesz go anulować — skontaktuj
//               się z opiekunem» (a loaded trip is not the carrier's to cancel).
//
// docs/42 stage 7 (docs/14 §27.13): the `gotowy` text ends with «Skontaktuj
// się z opiekunem» — <ContactOpiekunLink> (the carrier's real opiekun) is its
// own line under it; nothing without an opiekun. Carrier-only dialog (opened
// from the carrier's Porozumienie row), so no opt-in prop is needed.
//
// «Pokaż wyjazd» → `/carrier/delegations?open={id}` (the list opens the card).
// A failed cancel toasts `cancelErrorToast` and keeps the dialog open.
// Mobile: buttons stacked, the primary on top, each ≥ 44 px.

import { Eye } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  formatVehicleLabel,
  type GuaranteeComplianceItem,
  type GuaranteeLateDelegation,
} from '@magguarantee/shared';

import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { delegationOpenHref } from '@/lib/delegations/openParam';
import { formatDayMonthYear } from '@/lib/format/week';
import { lateDelegationDialogMode, newDelegationHref } from '@/lib/guarantee';
import { useCancelDelegation } from '@/lib/hooks/useDelegations';

export interface LateDelegationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: Pick<
    GuaranteeComplianceItem,
    'vehicleId' | 'plateNumber' | 'sideNumber' | 'deadlineAt'
  >;
  lateDelegation: GuaranteeLateDelegation;
}

export function LateDelegationDialog({
  open,
  onOpenChange,
  item,
  lateDelegation,
}: LateDelegationDialogProps) {
  const t = useTranslations('guarantee.lateDelegation.dialog');
  const tDelegations = useTranslations('carrier.delegations');
  const router = useRouter();

  const date = formatDayMonthYear(lateDelegation.departureDate);
  const deadline = item.deadlineAt ? formatDayMonthYear(item.deadlineAt) : '—';
  const vehicle = formatVehicleLabel(item);
  const mode = lateDelegationDialogMode(lateDelegation);

  const cancelM = useCancelDelegation({
    onSuccess: () => {
      toast.success(t('cancelledToast', { date }));
      onOpenChange(false);
      router.push(newDelegationHref(item.vehicleId));
    },
    onError: () => toast.error(tDelegations('cancelErrorToast')),
  });
  const pending = cancelM.isPending;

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
            {t('body', { vehicle, date, deadline })}
          </DialogDescription>
        </DialogHeader>

        {mode === 'cancellable' ? (
          <div className="space-y-1 text-sm text-text">
            <p>{t('howTo')}</p>
            <p className="text-text-sub">{t('irreversible')}</p>
          </div>
        ) : (
          <div className="space-y-1">
            <p className="text-sm text-text">{t('loaded')}</p>
            <ContactOpiekunLink />
          </div>
        )}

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
            variant={mode === 'cancellable' ? 'outline' : 'default'}
            size="sm"
            className="min-h-[44px] gap-1.5 sm:min-h-0"
            onClick={() => {
              onOpenChange(false);
              router.push(delegationOpenHref(lateDelegation.id));
            }}
            disabled={pending}
          >
            <Eye size={14} aria-hidden="true" />
            {t('show')}
          </Button>
          {mode === 'cancellable' ? (
            <Button
              type="button"
              size="sm"
              className="min-h-[44px] sm:min-h-0"
              onClick={() => cancelM.mutate({ id: lateDelegation.id })}
              disabled={pending}
            >
              {pending ? t('cancelling') : t('cancelAndReport')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
