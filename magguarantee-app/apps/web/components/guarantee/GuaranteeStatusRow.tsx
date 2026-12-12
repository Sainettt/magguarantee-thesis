'use client';

// Phase 12 — carrier Porozumienie per-vehicle status ROW (docs/14 §12.3.2,
// REWORKED 2026-07-07 — replaces the rejected <GuaranteeStatusCard> grid).
//
// A full-width row (not a card): identity + truncating meta line on the left,
// a `shrink-0` right cluster (§12.1 countdown badge + «Zgłoś wyjazd» CTA) on the
// right. The STATE is NOT named here — it lives in the group-section header
// (§12.3.2), so there is no per-row state chip (the retired <GuaranteeStateChip>)
// and no long PL state string competing for the row's width budget. This is the
// structural fix for the v1 overflow.
//
// Carrier-only surface. Since 2026-11-05 (docs/32 D5) the identity is the
// <VehicleLabel> «WGM1234 · 117» — the plate first; the carrier sees the side number too.
//
// The `ok_active` (W trasie) variant diverges: no deadline, no countdown (the
// counter is paused), plain `bg-card`, and the CTA recedes to an outline — the
// carrier may still report the next wyjazd early, but nothing is owed.
//
// docs/33 decision 25 / docs/14 §22.7 (stage 5b): a tractor whose reported
// wyjazd is planned past the deadline (`lateDelegation`) keeps counting, gets
// the second line «Zgłoszony wyjazd DD.MM — po terminie», and its CTA becomes
// «Zgłoś wcześniejszy» → <LateDelegationDialog> (a plain «Zgłoś wyjazd» would
// hit the 409 «one active wyjazd per tractor»).
//
// docs/14 §7.9.22 C (stage A, 2026-11-13): a tractor that «czeka na
// przypisanie» (`awaitingAssignment`, from `/fleet/my` — the compliance item
// does not carry it) gets NO action at all — the badge «Czeka na przypisanie»
// stands in its place; a link into a form where it cannot be picked is a
// dead end.
//
// docs/14 §19.13.3 (docs/37 decision 7, 2026-11-20): the same for a tractor
// that «czeka na uzupełnienie danych w myfloat» (`departureBlocked`, also
// from `/fleet/my`) — `<RecordUnavailableBadge>` instead of the action; it
// wins the one slot over «Czeka na przypisanie» (BR1).

import { ArrowRight, CalendarClock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import type { GuaranteeComplianceItem } from '@magguarantee/shared';

import { GuaranteeCountdownBadge } from '@/components/carrier/GuaranteeCountdownBadge';
import { RecordUnavailableBadge } from '@/components/fleet/RecordUnavailableBadge';
import { LateDelegationDialog } from '@/components/guarantee/LateDelegationDialog';
import { LateDelegationLine } from '@/components/guarantee/LateDelegationLine';
import { Button } from '@/components/ui/Button';
import { AwaitingAssignmentBadge } from '@/components/vehicles/AwaitingAssignmentBadge';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDateFull } from '@/lib/format/numbers';
import {
  type GuaranteeCardGroup,
  guaranteeCardGroup,
  guaranteeRowCta,
} from '@/lib/guarantee';
import { cn } from '@/lib/utils';

// Worst-wins left-border + row tint (§12.3.2). Owed groups get a soft tint;
// `watched` (calm) and `okActive` stay plain `bg-card` — quiet by design (the
// calm group's only accent is its muted countdown pill; the fix for the
// rejected gray chip).
const ROW_TONE: Record<GuaranteeCardGroup, string> = {
  violated: 'border-l-danger bg-danger-bg/30 dark:bg-danger/10',
  dueSoon: 'border-l-warning bg-warning-bg/30 dark:bg-warning/10',
  watched: 'border-l-border bg-card',
  okActive: 'border-l-success bg-card',
};

interface GuaranteeStatusRowProps {
  item: GuaranteeComplianceItem;
  /** Pre-computed group (the page already partitioned; avoids re-deriving). */
  group?: GuaranteeCardGroup;
  /** The tractor «czeka na przypisanie» (`/fleet/my`) — badge instead of the action. */
  awaitingAssignment?: boolean;
  /** The tractor «czeka na uzupełnienie danych» (`/fleet/my`) — badge instead of the action. */
  departureBlocked?: boolean;
}

export function GuaranteeStatusRow({
  item,
  group,
  awaitingAssignment = false,
  departureBlocked = false,
}: GuaranteeStatusRowProps) {
  const t = useTranslations('guarantee.porozumienie');
  const tLate = useTranslations('guarantee.lateDelegation');
  const [lateOpen, setLateOpen] = useState(false);
  const variant = group ?? guaranteeCardGroup(item);
  // `inactive` (null) never reaches a row — the page filters it out — but keep
  // the guard so the component is total.
  if (variant == null) return null;

  const isOkActive = variant === 'okActive';
  const cta = guaranteeRowCta(item, { awaitingAssignment, departureBlocked });

  // ── Meta line — anchor + deadline joined by « · », one truncating line.
  //    ok_active shows just «w trasie» (counter paused, no deadline). ────────
  let metaLine: string;
  if (isOkActive) {
    metaLine = t('onRoad');
  } else {
    const anchorKey =
      item.anchorSource === 'agreement' ? 'anchor.agreement' : 'anchor.zjechal';
    const parts: string[] = [];
    if (item.anchorAt) {
      parts.push(t(anchorKey, { date: formatDateFull(item.anchorAt) }));
    }
    if (item.deadlineAt) {
      parts.push(t('deadline', { date: formatDateFull(item.deadlineAt) }));
    }
    metaLine = parts.join(' · ');
  }

  return (
    <li
      className={cn(
        'flex flex-col gap-3 border-l-4 px-4 py-3 sm:flex-row sm:items-center',
        ROW_TONE[variant],
      )}
    >
      {/* Identity + meta — grows, truncates. Line 1 = «WGM1234 · 117» inline
          (the plate first, carriers see the side number too), the meta line under. */}
      <div className="min-w-0 flex-1">
        <div className="text-text">
          <VehicleLabel
            layout="inline"
            plateNumber={item.plateNumber}
            sideNumber={item.sideNumber}
          />
        </div>
        {metaLine ? (
          <p className="mt-0.5 truncate text-xs text-text-sub tabular-nums">
            {metaLine}
          </p>
        ) : null}
        <LateDelegationLine item={item} />
      </div>

      {/* Right cluster — never shrinks, never overflows. */}
      <div className="flex shrink-0 items-center gap-2 max-sm:justify-end">
        {!isOkActive ? (
          <GuaranteeCountdownBadge daysLeft={item.daysLeft ?? 0} />
        ) : null}
        {cta.kind === 'unavailable' ? (
          <RecordUnavailableBadge kind="vehicle" />
        ) : cta.kind === 'awaiting' ? (
          <AwaitingAssignmentBadge />
        ) : cta.kind === 'reportEarlier' ? (
          <>
            <Button
              type="button"
              size="sm"
              className="min-h-[44px] whitespace-nowrap"
              aria-haspopup="dialog"
              onClick={() => setLateOpen(true)}
            >
              <CalendarClock size={14} aria-hidden />
              {tLate('cta')}
            </Button>
            <LateDelegationDialog
              open={lateOpen}
              onOpenChange={setLateOpen}
              item={item}
              lateDelegation={cta.lateDelegation}
            />
          </>
        ) : (
          <Link href={cta.href}>
            <Button
              size="sm"
              variant={isOkActive ? 'outline' : 'default'}
              className="min-h-[44px] whitespace-nowrap"
            >
              {t('reportCta')}
              <ArrowRight size={14} aria-hidden />
            </Button>
          </Link>
        )}
      </div>
    </li>
  );
}
