'use client';

// docs/14 §17.6.4 — «Historia planistów — {vehicle}» opened from a request card
// (the vehicle as «WGM1234 · 117»).
// For a planista lider this is the ONLY way to the journal (his scope over the
// vehicle is not widened, docs/29 §9). The query runs only while open.
//
// Stage B (2026-11-13, §7.9.23 A, point 2) — and his only way to «Zdejmij
// planistę» (the button on the «Obecnie» node, when the api allows it). The
// removal dialog stacks over this one. After a success he can no longer read
// the journal (U11): it is redrawn from the response (the hook writes it into
// the cache, not a refetch), the button is gone and focus goes to the title.

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { formatVehicleLabel } from '@magguarantee/shared';

import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { useVehiclePlannerHistory } from '@/lib/hooks/usePlannerTransfers';

import { PlannerHistoryTimeline } from './PlannerHistoryTimeline';
import { UnassignPlannerDialog, type UnassignPlannerPerson } from './UnassignPlannerDialog';

export interface PlannerHistoryDialogProps {
  /** `null` = closed. */
  target: {
    vehicleId: string;
    plateNumber: string;
    /** The side number — secondary, beside the plate. */
    sideNumber?: string | null;
    carrierName?: string | null;
    /**
     * The vehicle's CURRENT team (`PlannerTransferDto.vehicle.dispatchTeam`,
     * read live) — the «stays in team …» line of the removal dialog.
     */
    dispatchTeam?: { id: string; name: string } | null;
  } | null;
  onOpenChange: (open: boolean) => void;
}

export default function PlannerHistoryDialog({
  target,
  onOpenChange,
}: PlannerHistoryDialogProps) {
  const t = useTranslations('transfers.history');
  const tCommon = useTranslations('common');
  const open = target !== null;
  const q = useVehiclePlannerHistory(target?.vehicleId ?? null, { enabled: open });
  const label = target ? formatVehicleLabel(target) : '';

  const [unassignPlanner, setUnassignPlanner] = useState<UnassignPlannerPerson | null>(
    null,
  );
  const titleRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) setUnassignPlanner(null);
  }, [open]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col p-0">
          <div className="shrink-0 border-b border-border px-6 pb-4 pt-6 pr-12">
            <DialogHeader className="mb-0">
              <DialogTitle>
                {/* Focus target after a removal (§7.9.23 C) — the heading text. */}
                <span ref={titleRef} tabIndex={-1} className="outline-none">
                  {t('dialogTitle', { vehicle: label })}
                </span>
              </DialogTitle>
              <DialogDescription>
                {target ? (
                  <VehicleLabel
                    layout="inline"
                    plateNumber={target.plateNumber}
                    sideNumber={target.sideNumber}
                  />
                ) : null}
                {target?.carrierName ? ` · ${target.carrierName}` : null}
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <PlannerHistoryTimeline
              plate={label}
              history={q.data}
              isLoading={q.isLoading}
              error={q.error}
              onRetry={() => void q.refetch()}
              isRetrying={q.isFetching}
              onUnassign={(p) =>
                setUnassignPlanner({ id: p.id, name: p.name, login: p.login })
              }
            />
          </div>
          <div className="shrink-0 border-t border-border px-6 py-3">
            <DialogFooter className="mt-0">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-[44px] sm:min-h-0"
                onClick={() => onOpenChange(false)}
              >
                {tCommon('close')}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      <UnassignPlannerDialog
        open={open && unassignPlanner !== null}
        onOpenChange={(next) => {
          if (!next) setUnassignPlanner(null);
        }}
        vehicle={
          target
            ? {
                id: target.vehicleId,
                plateNumber: target.plateNumber,
                sideNumber: target.sideNumber,
                dispatchTeam: target.dispatchTeam ?? null,
              }
            : null
        }
        planner={unassignPlanner}
        // The trigger left with the «Obecnie» node — focus the title instead.
        onUnassigned={() => requestAnimationFrame(() => titleRef.current?.focus())}
      />
    </>
  );
}

export { PlannerHistoryDialog };
