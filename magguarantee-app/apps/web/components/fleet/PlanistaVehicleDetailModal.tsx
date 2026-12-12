'use client';

// Phase 6.4 — <PlanistaVehicleDetailModal>. The planista fleet panel shows the
// FULL admin-style vehicle detail (incl. «Stawki» rates + «Opiekun»), unlike the
// slim <FleetVehicleDetailModal> the dyspozytor stays on (docs/14 §6.4.2).
//
// The slim fleet `VehicleListItem` the panel holds carries no rates and no
// opiekun, so this wrapper fetches the full `VehicleDto` by id (`useVehicle`)
// and feeds it into the shared read-only <VehicleDetailModal>. It is read-only:
// no `onEdit` (planista cannot edit) and NO `hideCarrier` — planista should see
// who the carrier is.
//
// The fetch is by-id and only runs once a row is clicked. To avoid a "dead
// click" (the modal would otherwise wait for the network before appearing), a
// minimal loading Dialog shell is shown while the query is in flight and no data
// has arrived yet — so the modal opens INSTANTLY on click, then swaps to the
// full detail once the DTO resolves.
//
// docs/14 §7.9.24 C (2026-11-17) — his resignation approved while this card is
// open: the live re-read (SSE `planner_transfer` + `vehicle`) of the vehicle or
// of its journal answers 403 / 404 — he no longer plans it. When the cached
// journal still holds HIS pending resignation, that is not an error: the card
// closes with `toast.info(resign.approvedWhileOpen)` and the vehicle query's
// global error toast is silenced for exactly that state. Any other failure
// keeps the existing behaviour. The journal query shares its cache entry with
// the one <VehicleDetailModal> reads — no extra request.

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { formatVehicleLabel } from '@magguarantee/shared';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/Dialog';
import { VehicleDetailModal } from '@/components/vehicles/VehicleDetailModal';
import { useAuth } from '@/lib/hooks/useAuth';
import { useVehiclePlannerHistory } from '@/lib/hooks/usePlannerTransfers';
import { useVehicle } from '@/lib/hooks/useVehicles';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  closedByApprovedResignation,
  isOwnPendingResignation,
} from '@/lib/transfers/plannerResignation';
import { pendingTransferOf } from '@/lib/transfers/plannerTimeline';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Target vehicle id — `null` when no row is selected (query disabled). */
  vehicleId: string | null;
}

export function PlanistaVehicleDetailModal({
  open,
  onOpenChange,
  vehicleId,
}: Props) {
  const tCommon = useTranslations('common');
  const tTransfers = useTranslations('transfers');
  const { user } = useAuth();

  // scope: only a planista can have a resignation of his own pending (an
  // admin also reaches this shell for debugging) — role, not a right.
  const historyQ = useVehiclePlannerHistory(open ? vehicleId : null, {
    enabled: user?.role === 'planista',
  });
  // On a failed re-read TanStack keeps the last good journal — which is
  // exactly the «it was pending a moment ago» this needs.
  const ownPendingResignation = isOwnPendingResignation(
    pendingTransferOf(historyQ.data),
    user?.id,
  );

  // `useVehicle` is enabled only when `vehicleId` is set (Boolean(id) guard).
  const { data, isLoading, error: vehicleError } = useVehicle(open ? vehicleId : null, {
    meta: ownPendingResignation ? SUPPRESS_GLOBAL_ERROR : undefined,
  });

  const closed = closedByApprovedResignation({
    ownPendingResignation,
    vehicleError,
    historyError: historyQ.error,
  });
  const label = data ? formatVehicleLabel(data) : null;
  // Once per opening — both re-reads may fail one after the other.
  const announced = useRef(false);
  useEffect(() => {
    if (!open) {
      announced.current = false;
      return;
    }
    if (!closed || announced.current) return;
    announced.current = true;
    toast.info(tTransfers('resign.approvedWhileOpen', { vehicle: label ?? '—' }));
    onOpenChange(false);
  }, [open, closed, label, onOpenChange, tTransfers]);

  // Modal open but the full DTO hasn't arrived yet → show a brief loading shell
  // so the click feels instant. Once `data` lands we render the full detail.
  if (open && !data) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogTitle className="text-[17px] font-bold leading-tight text-text">
            {tCommon('loading')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {tCommon('loading')}
          </DialogDescription>
          <div
            className="flex items-center justify-center py-10"
            aria-busy={isLoading}
          >
            <Loader2
              size={24}
              className="animate-spin text-text-sub"
              aria-hidden="true"
            />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  // Read-only full detail — no `onEdit`, and NO `hideCarrier` (planista sees the
  // carrier). When `open` is false, <VehicleDetailModal> stays closed.
  return (
    <VehicleDetailModal
      open={open}
      onOpenChange={onOpenChange}
      vehicle={data ?? null}
    />
  );
}
