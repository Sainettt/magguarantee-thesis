'use client';

// docs/14 §17.6 — <PlannerHistoryTimeline>: who planned the vehicle, from when
// to when, from whom to whom, who asked and who approved. Newest first, on the
// §6.4.1a stepper spine (dot + hairline).
//
//   ◍ pending request (always first, amber dot)
//   ● current assignment («Obecnie», green dot)
//   ○ «Bez planisty» — the gap after a removal (hollow dot, stage B)
//   ● closed assignments (neutral dot)
//   ▸ <details> rejected / cancelled requests (the planista never changed)
//
// Presentational: the caller owns the query (`useVehiclePlannerHistory`) and
// passes its state in, so the vehicle modal can also read the pending request
// from the same cache entry. A 403 is not rendered here — callers omit the
// whole section for viewers outside U11 (§17.6.1).
//
// Stage B (2026-11-13, §7.9.23 A / D): a removal shows as its own gap node
// «Bez planisty» between the removed planista and the next assignment, with
// who removed him and why. «Zdejmij planistę» sits on the «Obecnie» node when
// the api allowed it to the viewer (`unassign.allowed`) and the caller passed
// `onUnassign` — the caller owns the dialog (the node, and with it the
// button, is gone after a success while the dialog still finishes).
//
// Resignation (2026-11-17, §17.16.5): a pending one is the amber node «Oczekuje
// na decyzję: rezygnacja planisty»; an approved one is the same hollow «Bez
// planisty» gap as a removal, but sourced «Rezygnacja planisty» and signed
// «Zrezygnował: … · Zatwierdził: …» with the planista's own reason (and the
// approver's comment, if any) — never «Zdjął». Rejected / cancelled ones sit
// in the <details> like any closed request (the compact card shows the kind).

import { useTranslations } from 'next-intl';
import type {
  PlannerAssignmentDto,
  PlannerTransferDto,
  PlannerTransferPersonDto,
  VehiclePlannerHistoryDto,
} from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatDateFull, formatDateTime } from '@/lib/format/numbers';
import { roleLabelKey } from '@/lib/roles';
import { marker, splitMarked } from '@/lib/transfers/interpolateNodes';
import {
  buildPlannerTimeline,
  type UnassignedGapNode,
} from '@/lib/transfers/plannerTimeline';
import { isHistoryForbidden } from '@/lib/transfers/transferErrors';
import { personName } from '@/lib/transfers/transferUi';
import { canShowUnassign } from '@/lib/transfers/unassignPlanner';
import { cn } from '@/lib/utils';

import { TransferRequestCard } from './TransferRequestCard';
import { TransferStatusBadge } from './TransferStatusBadge';
import { UnassignPlannerButton } from './UnassignPlannerButton';

export interface PlannerHistoryTimelineProps {
  /** The vehicle's one-line label for the list's aria name —
   *  `formatVehicleLabel(vehicle)` («WGM1234 · 117»). */
  plate: string;
  history: VehiclePlannerHistoryDto | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  isRetrying?: boolean;
  /**
   * «Zdejmij planistę» on the «Obecnie» node (§7.9.23 A, point 2) — opens the
   * caller's <UnassignPlannerDialog> for that planista. Omitted → no button.
   */
  onUnassign?: (planner: PlannerTransferPersonDto) => void;
}

/** Spine: every item but the last draws the hairline down to the next dot. */
const ITEM =
  'relative pl-5 before:absolute before:left-[3px] before:top-3 before:bottom-[-1rem] before:w-px before:bg-border last:before:hidden';
const DOT = 'absolute left-0 top-1.5 h-2 w-2 rounded-full';
/** «Bez planisty» — a HOLLOW dot: the gap reads by shape, not colour (§7.9.23 D). */
const GAP_DOT = 'border border-text-sub bg-card';
const QUOTE =
  'mt-1 border-l-2 border-border pl-2 text-sm text-text whitespace-pre-line break-words';

function When({ iso, dateOnly = false }: { iso: string; dateOnly?: boolean }) {
  return (
    <time dateTime={iso}>{dateOnly ? formatDateFull(iso) : formatDateTime(iso)}</time>
  );
}

export function PlannerHistorySkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-start gap-3">
          <Skeleton className="mt-1.5 h-2 w-2 rounded-full" />
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-56" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function PlannerHistoryTimeline({
  plate,
  history,
  isLoading,
  error,
  onRetry,
  isRetrying = false,
  onUnassign,
}: PlannerHistoryTimelineProps) {
  const t = useTranslations('transfers');
  const tRoot = useTranslations();
  const roleOf = (p: { role: PlannerTransferDto['requestedBy']['role']; lider: boolean }) =>
    tRoot(roleLabelKey(p.role, p.lider));
  // A later re-read that answered 403 (a lider who lost the flag) outranks
  // the `allowed` of the journal still on screen.
  const unassignShown =
    onUnassign !== undefined &&
    canShowUnassign(history, {
      readForbidden: Boolean(error) && isHistoryForbidden(error),
    });

  if (isLoading) return <PlannerHistorySkeleton />;

  if (!history) {
    if (error && isHistoryForbidden(error)) {
      return <p className="text-sm text-text-sub">{t('history.forbidden')}</p>;
    }
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-text-sub">{t('history.error')}</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRetry}
          disabled={isRetrying}
        >
          {t('history.retry')}
        </Button>
      </div>
    );
  }

  const { pending, nodes, closed } = buildPlannerTimeline(history);

  /** «od {from}» / «{from} – {to}» with real <time> elements in the slots. */
  const period = (from: string, to: string | null, fromDateOnly = false) =>
    splitMarked(
      to === null
        ? t('history.since', { from: marker('from') })
        : t('history.range', { from: marker('from'), to: marker('to') }),
    ).map((part, i) =>
      typeof part === 'string' ? (
        part
      ) : part.name === 'from' ? (
        <When key={i} iso={from} dateOnly={fromDateOnly} />
      ) : (
        <When key={i} iso={to ?? from} />
      ),
    );

  // §7.9.23 D — the stretch without a planista after a removal: who and why.
  // An approved resignation (§17.16.5): who resigned, who approved, his reason.
  const renderGap = (gap: UnassignedGapNode) => {
    const open = gap.to === null;
    const resigned = gap.cause === 'resignation';
    const who = resigned
      ? [
          gap.resigned ? t('history.resignedBy', { name: personName(gap.resigned) }) : null,
          gap.by
            ? t('history.approvedBy', { name: personName(gap.by), role: roleOf(gap.by) })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : gap.by
        ? t('history.unassignedBy', { name: personName(gap.by), role: roleOf(gap.by) })
        : null;
    return (
      <li key={gap.id} className={ITEM}>
        <span aria-hidden="true" className={cn(DOT, GAP_DOT)} />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-text-sub">
            {t('history.unassignedNode')}
          </span>
          {open ? (
            <Badge variant="warning">{tRoot('vehicles.unassigned.noPlanner')}</Badge>
          ) : null}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-sub tabular-nums">
          <span>{period(gap.from, gap.to)}</span>
          <Badge variant="muted">{t(`history.source.${gap.cause}`)}</Badge>
        </p>
        {who ? <p className="mt-0.5 text-xs text-text-sub">{who}</p> : null}
        {gap.reason ? <p className={QUOTE}>{gap.reason}</p> : null}
        {gap.comment ? (
          <p className={QUOTE}>
            <span className="font-semibold">{t('card.commentLabel')}: </span>
            {gap.comment}
          </p>
        ) : null}
      </li>
    );
  };

  const renderAssignment = (a: PlannerAssignmentDto) => {
    const current = a.validTo === null;
    const backfill = a.source === 'backfill';
    let who: React.ReactNode = null;
    if (a.source === 'create') {
      who = t('history.createdBy', { name: personName(a.actor) });
    } else if (a.source === 'assign') {
      // The first planista set later in the edit form (stage A, 2026-11-13):
      // `actor` = who set him; no request behind it.
      who = t('history.assignedBy', { name: personName(a.actor) });
    } else if (a.source === 'transfer') {
      const requester = a.transfer?.requestedBy ?? null;
      const approver = a.transfer?.decidedBy ?? a.actor;
      who = [
        requester
          ? t('history.requestedBy', {
              name: personName(requester),
              role: roleOf(requester),
            })
          : null,
        approver
          ? t('history.approvedBy', {
              name: personName(approver),
              role: roleOf(approver),
            })
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
    } else {
      who = t('history.backfillNote');
    }

    return (
      <li key={a.id} className={ITEM}>
        <span
          aria-hidden="true"
          className={cn(DOT, current ? 'bg-success' : 'bg-border')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-text">
            {personName(a.planner)}
          </span>
          {current ? <Badge variant="success">{t('history.current')}</Badge> : null}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-sub tabular-nums">
          {/* The locale keeps control of the word order; a backfill start is
              the vehicle's creation — its time means nothing. */}
          <span>{period(a.validFrom, a.validTo, backfill)}</span>
          <Badge variant="muted">{t(`history.source.${a.source}`)}</Badge>
        </p>
        {who ? <p className="mt-0.5 text-xs text-text-sub">{who}</p> : null}
        {a.source === 'transfer' && a.transfer ? (
          <>
            <p className={QUOTE}>{a.transfer.reason}</p>
            {a.transfer.decisionComment ? (
              <p className={QUOTE}>
                <span className="font-semibold">{t('card.commentLabel')}: </span>
                {a.transfer.decisionComment}
              </p>
            ) : null}
          </>
        ) : null}
        {current && unassignShown && onUnassign ? (
          <div className="mt-1.5">
            <UnassignPlannerButton
              // Many nodes, one button — the name says whom from what (§7.9.23 E).
              ariaLabel={t('unassign.buttonAria', {
                planner: personName(a.planner),
                vehicle: plate,
              })}
              className="-ml-3"
              onClick={() => onUnassign(a.planner)}
            />
          </div>
        ) : null}
      </li>
    );
  };

  const empty = !pending && nodes.length === 0;

  return (
    <div>
      {empty ? (
        <p className="text-sm text-text-sub">—</p>
      ) : (
        <ol
          aria-label={t('history.listAria', { vehicle: plate })}
          className="relative flex flex-col gap-4"
        >
          {pending ? (
            <li className={ITEM}>
              <span aria-hidden="true" className={cn(DOT, 'bg-warning')} />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-text">
                  {pending.kind === 'resignation'
                    ? t('history.pendingNodeResignation')
                    : t('history.pendingNode', { to: personName(pending.toPlanner) })}
                </span>
                <TransferStatusBadge status="pending" />
              </div>
              <p className="mt-0.5 text-xs text-text-sub">
                {t('history.pendingMeta', {
                  date: formatDateTime(pending.createdAt),
                  name: personName(pending.requestedBy),
                  role: roleOf(pending.requestedBy),
                })}
              </p>
              <p className={QUOTE}>{pending.reason}</p>
            </li>
          ) : null}
          {nodes.map((node) =>
            node.kind === 'unassigned'
              ? renderGap(node)
              : renderAssignment(node.assignment),
          )}
        </ol>
      )}

      {closed.length > 0 ? (
        <details className="mt-3">
          <summary className="cursor-pointer rounded-sm text-xs font-semibold text-text-sub hover:text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40">
            {t('history.closedRequests', { count: closed.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {closed.map((tr) => (
              <li key={tr.id}>
                <TransferRequestCard transfer={tr} mode="author" compact />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export { PlannerHistoryTimeline };
