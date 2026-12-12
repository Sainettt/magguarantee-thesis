'use client';

// docs/14 §17.5.2 — <TransferRequestCard>: one planner-transfer request.
//
// A card, not a table row (D7): the free text (reason, comment, rejection
// reason) is what the decision is about, so it is shown in FULL. Buttons come
// from the viewer flags the api computed (`cardActions`, §17.5.3) — never
// re-derived here. A decider who may not decide a row (he is its author /
// target, R4) gets the REASON in a <LockNotice> instead of the buttons (not
// disabled buttons — §6.5.13); an admin-author is told that ANOTHER admin or
// the current planner's lider decides (`blockedRequesterAdmin`, §17.5.4).
//
// `compact` — the rejected / cancelled rows under the history timeline
// (§17.6.2): same anatomy, `p-3`, no action row.
//
// A RESIGNATION (2026-11-17, §17.16.1–2) has no target: row 3 is the planista
// (bold — his leaving is what is decided) + the `info` badge «Rezygnacja» in
// place of «from → to» (D10; a transfer gets no kind badge). While the vehicle
// has an unfinished trip, a decider who may decide it reads why approving has
// to wait, and «Zatwierdź» stays rendered but `disabled` (D11 — the block
// lifts by itself; «Odrzuć» is possible at once). The author's own approved
// resignation offers nothing — not even «Historia planistów» (decision 12) —
// so its action row is not rendered at all.

import { ArrowRight, History, UserMinus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import {
  formatVehicleLabel,
  type PlannerTransferDto,
  type Role,
} from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { LockNotice } from '@/components/ui/LockNotice';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDateTime } from '@/lib/format/numbers';
import { roleLabelKey } from '@/lib/roles';
import {
  approveBlockedOnCard,
  blockedNoticeKey,
  cardActions,
  cardShowsHistory,
  decisionLineKey,
  personName,
} from '@/lib/transfers/transferUi';
import { cn } from '@/lib/utils';

import { TransferStatusBadge } from './TransferStatusBadge';

export interface TransferRequestCardProps {
  transfer: PlannerTransferDto;
  mode: 'decider' | 'author';
  /** The viewer's role — picks the <LockNotice> sentence of a blocked row. */
  viewerRole?: Role;
  /** Admin inbox: the «Lider planisty: …» line (who else could decide). */
  showLeader?: boolean;
  /** History-timeline variant: `p-3`, no action row. */
  compact?: boolean;
  onApprove?: (t: PlannerTransferDto) => void;
  onReject?: (t: PlannerTransferDto) => void;
  onCancel?: (t: PlannerTransferDto) => void;
  onShowHistory?: (t: PlannerTransferDto) => void;
}

/** The small caption above a free-text block. */
function Caption({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-wider text-text-sub">
      {children}
    </p>
  );
}

export default function TransferRequestCard({
  transfer,
  mode,
  viewerRole,
  showLeader = false,
  compact = false,
  onApprove,
  onReject,
  onCancel,
  onShowHistory,
}: TransferRequestCardProps) {
  const t = useTranslations('transfers.card');
  const tRoot = useTranslations();
  const fromToId = useId();
  const lockId = useId();
  const tripNoteId = useId();

  const roleOf = (p: { role: PlannerTransferDto['requestedBy']['role']; lider: boolean }) =>
    tRoot(roleLabelKey(p.role, p.lider));

  const actions = compact ? { kind: 'none' as const } : cardActions(transfer, mode);
  const { vehicle, fromPlanner, toPlanner, requestedBy, decidedBy } = transfer;
  const resignation = transfer.kind === 'resignation';
  const approveBlocked = !compact && approveBlockedOnCard(transfer, mode);
  const showHistory =
    onShowHistory !== undefined && cardShowsHistory(transfer, mode);
  // No row (and no `border-t`) when it would be empty (§17.16.1).
  const showActionRow = !compact && (showHistory || actions.kind !== 'none');

  // Decision block (decided rows) — who closed it, when, and the text.
  const lineKey = decisionLineKey(transfer);
  let decisionLine: string | null = null;
  if (lineKey) {
    const date = formatDateTime(transfer.decidedAt ?? transfer.updatedAt);
    decisionLine =
      lineKey === 'cancelledAt' || !decidedBy
        ? t('cancelledAt', { date })
        : t(lineKey, {
            name: personName(decidedBy),
            role: roleOf(decidedBy),
            date,
          });
  }

  // Plain join — `cn`/tailwind-merge would mangle React ids like ":r1:".
  const describedBy = [fromToId, actions.kind === 'blocked' ? lockId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      // The one-line label, not `aria-labelledby` on the stacked label: its two
      // lines would be joined without a separator («117WGM1234»).
      aria-label={formatVehicleLabel(vehicle)}
      aria-describedby={describedBy}
      className={cn(
        'flex flex-col gap-3 rounded-xl border border-border bg-card',
        compact ? 'p-3' : 'p-4 sm:p-5',
      )}
    >
      {/* Row 1 — vehicle (plate, side number under it) · status · filed at */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <VehicleLabel plateNumber={vehicle.plateNumber} sideNumber={vehicle.sideNumber} />
        <TransferStatusBadge status={transfer.status} />
        <time
          dateTime={transfer.createdAt}
          className="ml-auto text-xs text-text-sub tabular-nums"
        >
          {formatDateTime(transfer.createdAt)}
        </time>
      </div>

      <div className="flex flex-col gap-1">
        {/* Row 2 — carrier */}
        {vehicle.carrier ? (
          <p className="text-sm text-text-sub">{personName(vehicle.carrier)}</p>
        ) : null}

        {resignation ? (
          // Row 3 — a resignation: the planista + the kind badge (D10). No
          // arrow: there is no target; HIS leaving is what is decided.
          <p id={fromToId} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-text">{personName(fromPlanner)}</span>
            <Badge variant="info" className="gap-1">
              <UserMinus size={12} aria-hidden="true" />
              {tRoot('transfers.kind.resignation')}
            </Badge>
          </p>
        ) : (
          // Row 3 — from → to. The target is bolder: it is WHAT is approved.
          <p id={fromToId} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-text">{personName(fromPlanner)}</span>
            <ArrowRight size={14} aria-hidden="true" className="text-text-sub" />
            <span className="sr-only">{t('fromToSr')}</span>
            <span className="font-semibold text-text">{personName(toPlanner)}</span>
          </p>
        )}

        {/* Row 4 — who filed it */}
        <p className="text-xs text-text-sub">
          {t('requestedBy', {
            name: personName(requestedBy),
            role: roleOf(requestedBy),
          })}
        </p>

        {showLeader ? (
          <p className="text-xs text-text-sub">
            {fromPlanner.leader
              ? t('liderOf', { name: personName(fromPlanner.leader) })
              : t('noLider')}
          </p>
        ) : null}
      </div>

      {/* Reason — in full, never clamped (it is what the decision is about). */}
      <div className="flex flex-col gap-1">
        <Caption>{t('reasonLabel')}</Caption>
        <p className="whitespace-pre-line break-words text-sm text-text">
          {transfer.reason}
        </p>
      </div>

      {decisionLine ? (
        <div
          className={cn(
            'flex flex-col gap-1 border-l-2 pl-3 text-sm',
            transfer.status === 'approved'
              ? 'border-l-success'
              : transfer.status === 'rejected'
                ? 'border-l-danger'
                : 'border-l-border',
          )}
        >
          <p className="text-xs text-text-sub">{decisionLine}</p>
          {transfer.decisionComment ? (
            <>
              <Caption>
                {transfer.status === 'rejected'
                  ? t('rejectionLabel')
                  : t('commentLabel')}
              </Caption>
              <p className="whitespace-pre-line break-words text-sm text-text">
                {transfer.decisionComment}
              </p>
            </>
          ) : null}
        </div>
      ) : null}

      {approveBlocked ? (
        // Before the buttons in the DOM: a screen reader meets the reason
        // first, and the disabled «Zatwierdź» points back at it (D11).
        <p
          id={tripNoteId}
          role="note"
          className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
        >
          {t('approveBlockedActiveTrip')}
        </p>
      ) : null}

      {showActionRow ? (
        <div className="flex flex-col-reverse gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center">
          {showHistory && onShowHistory ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] w-full sm:min-h-0 sm:w-auto"
              onClick={() => onShowHistory(transfer)}
            >
              <History size={14} aria-hidden="true" />
              {t('history')}
            </Button>
          ) : null}

          {actions.kind === 'decide' ? (
            <div className="flex flex-col-reverse gap-2 sm:ml-auto sm:flex-row">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[44px] w-full sm:min-h-0 sm:w-auto"
                onClick={() => onReject?.(transfer)}
              >
                {t('reject')}
              </Button>
              <Button
                type="button"
                size="sm"
                className="min-h-[44px] w-full sm:min-h-0 sm:w-auto"
                disabled={approveBlocked}
                aria-describedby={approveBlocked ? tripNoteId : undefined}
                onClick={() => onApprove?.(transfer)}
              >
                {t('approve')}
              </Button>
            </div>
          ) : actions.kind === 'blocked' ? (
            <LockNotice id={lockId} className="sm:ml-auto sm:max-w-md">
              {t(blockedNoticeKey(actions.reason, viewerRole))}
            </LockNotice>
          ) : actions.kind === 'cancel' ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] w-full sm:ml-auto sm:min-h-0 sm:w-auto"
              onClick={() => onCancel?.(transfer)}
            >
              {t('cancel')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export { TransferRequestCard };
