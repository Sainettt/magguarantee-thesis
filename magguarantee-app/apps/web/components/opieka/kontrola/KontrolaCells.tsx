'use client';

// Small cell renderers shared by the Kontrola sections (docs/14 §20.3.1–
// §20.3.3): the A5 mark of an A4 vehicle, the planista («Bez planisty» muted
// and in italics), the explanation state chip of an A6 day, and the carrier
// drill-down links of the A4 / A5 rows.
//
// The vehicle itself is the shared <VehicleLabel> (2026-11-19 — the plate
// first, the side number quieter; the plate alone without a side number):
// stacked in the table cells, inline in the narrow rows' title line.

import { Handshake, MessageSquareDashed, MessageSquareText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type {
  DailyKmExplanationDto,
  KontrolaCarrierRef,
  KontrolaPersonRef,
  KontrolaPostojRow,
} from '@magguarantee/shared';

import { formatDayMonthYear } from '@/lib/format/week';
import { cn } from '@/lib/utils';

/** An A4 vehicle that is also in A5 — `Handshake` + sr «na porozumieniu». */
export function AgreementMark({ className }: { className?: string }) {
  const t = useTranslations('opieka.kontrola.value');
  return (
    <span className={cn('inline-flex shrink-0 items-center text-text-sub', className)}>
      <Handshake size={12} aria-hidden className="shrink-0" />
      <span className="sr-only">{t('onAgreementSr')}</span>
    </span>
  );
}

export function PlannerName({
  planner,
  className,
}: {
  planner: KontrolaPersonRef | null;
  className?: string;
}) {
  const t = useTranslations('opieka.kontrola.value');
  return planner ? (
    <span className={className}>{planner.name}</span>
  ) : (
    <span className={cn('italic text-text-sub', className)}>{t('noPlanista')}</span>
  );
}

/** «Wyjaśnione» + one truncated line of the text, or «Brak» (§20.3.1). */
export function ExplanationState({
  explanation,
  compact = false,
}: {
  explanation: DailyKmExplanationDto | null;
  /** Chip only (narrow rows). */
  compact?: boolean;
}) {
  const t = useTranslations('opieka.kontrola.value');
  if (!explanation) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-warning/30 bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning-dark dark:text-warning">
        <MessageSquareDashed size={12} aria-hidden />
        {t('unexplained')}
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-2">
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-input px-2 py-0.5 text-xs font-semibold text-text">
        <MessageSquareText size={12} aria-hidden />
        {t('explained')}
      </span>
      {compact ? null : (
        <span className="min-w-0 truncate text-xs text-text-sub" title={explanation.text}>
          {explanation.text}
        </span>
      )}
    </span>
  );
}

/** `/employee/opieka/carriers/[login]?tab=…&vehicleId=…` — the A4 / A5 row targets. */
export function carrierVehicleHref(
  carrier: KontrolaCarrierRef,
  tab: 'vehicles' | 'porozumienia',
  vehicleId: string,
): string {
  const params = new URLSearchParams({ tab, vehicleId });
  return `/employee/opieka/carriers/${encodeURIComponent(carrier.login)}?${params.toString()}`;
}

/**
 * «Ostatni zjazd» — the day the A4 idle clock counts from. Always a real zjazd
 * since 2026-11-12: a vehicle that never returned is `bez_wyjazdu`, has no
 * clock and is never in A4 (the former «—» + «od dodania {date}» branch is gone).
 */
export function LastReturn({ row }: { row: Pick<KontrolaPostojRow, 'anchorAt'> }) {
  return <span className="tabular-nums">{formatDayMonthYear(row.anchorAt)}</span>;
}
