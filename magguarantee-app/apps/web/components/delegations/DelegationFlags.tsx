'use client';

// docs/14 §22.1 (docs/33 stage 5a, 2026-11-06) — the outline chips after a
// wyjazd's status badge: «< 48 h» → «Bez GPS» → «Po terminie przerwy» →
// «Przywrócony». The badge is filled, the chips are only a border (U2), so
// the status still reads first. Tones: `warning` for a guarantee consequence,
// `muted` for «Przywrócony» (U3). The text is always there — not colour or
// icon alone; the `title` adds the full sentence (the card's «Gwarancja i
// terminy» block repeats it for touch screens, U7).
//
// `audience` defaults to `'carrier'` (U6): «Po terminie przerwy» can only
// appear where an internal screen passes `'internal'` explicitly. Which chips
// show is decided by `delegationFlagKinds` (lib/delegations/delegationFlags.ts).
//
// docs/42 stage 3 (docs/14 §27.6) — «Powrót opóźniony» (`CalendarX2`,
// warning, first in the row) only for an EXPLICIT `audience="carrier"`: an
// omitted audience is passed through as `undefined`, so the shared tables and
// the card of the internal screens never show it.

import {
  CalendarClock,
  CalendarX2,
  Hourglass,
  type LucideIcon,
  MapPinOff,
  RotateCcw,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactElement } from 'react';
import {
  DELEGATION_TIME_RULES_DEFAULTS,
  type DelegationDto,
} from '@magguarantee/shared';

import {
  delegationFlagKinds,
  noticeHoursOf,
  type DelegationFlagKind,
  type DelegationFlagsAudience,
} from '@/lib/delegations/delegationFlags';
import {
  formatDateFull,
  formatWallClockDate,
} from '@/lib/format/numbers';
import { cn } from '@/lib/utils';

export type DelegationFlagTone = 'warning' | 'muted';

const TONE_CLASSES: Record<DelegationFlagTone, string> = {
  warning: 'border-warning/40 text-warning-dark dark:text-warning',
  muted: 'border-border text-text-sub',
};

export interface DelegationFlagChipProps {
  tone: DelegationFlagTone;
  icon: LucideIcon;
  label: string;
  title?: string;
}

/** One outline chip (§22.1 anatomy). */
export function DelegationFlagChip({
  tone,
  icon: Icon,
  label,
  title,
}: DelegationFlagChipProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border bg-transparent px-1.5 py-0.5 text-xs font-medium',
        TONE_CLASSES[tone],
      )}
      title={title}
    >
      <Icon size={12} aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * «Powrót opóźniony» (§27.6) — the chip of the carrier list, also on the
 * «Teraz w trasie» rows of «Start» (§27.5.2). Carrier surfaces only.
 */
export function ReturnOverdueChip({ plannedReturnAt }: { plannedReturnAt: string }) {
  const t = useTranslations('carrier.delegations.flags');
  return (
    <DelegationFlagChip
      tone="warning"
      icon={CalendarX2}
      label={t('returnOverdue')}
      // `plannedReturnAt` is date-only → the UTC-pinned date helper.
      title={t('returnOverdueTitle', { date: formatWallClockDate(plannedReturnAt) })}
    />
  );
}

export interface DelegationFlagsProps {
  delegation: DelegationDto;
  /**
   * Default — the carrier rules (U6): internal screens opt in to «Po terminie
   * przerwy». Only an explicit `'carrier'` adds «Powrót opóźniony» (§27.6).
   */
  audience?: DelegationFlagsAudience;
  /**
   * `{hours}` of «< 48 h» — the carrier's threshold from `GET
   * /delegations/eligibility`; internal screens fall back to the shared
   * default (their responses carry no threshold, U14).
   */
  minNoticeHours?: number;
}

/**
 * The chips as separate elements, so a caller can lay them out itself (the
 * table status cell keeps the badge and the first chip on one line).
 */
export function useDelegationFlagChips({
  delegation,
  audience,
  minNoticeHours = DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours,
}: DelegationFlagsProps): ReactElement[] {
  const t = useTranslations('carrier.delegations.flags');

  const chip = (kind: DelegationFlagKind): ReactElement => {
    switch (kind) {
      case 'returnOverdue':
        return <ReturnOverdueChip key={kind} plannedReturnAt={delegation.plannedReturnAt} />;
      case 'lateNotice':
        return (
          <DelegationFlagChip
            key={kind}
            tone="warning"
            icon={Hourglass}
            label={t('lateNotice', { hours: minNoticeHours })}
            title={t('lateNoticeTitle', {
              notice: noticeHoursOf(delegation),
              hours: minNoticeHours,
            })}
          />
        );
      case 'noGps':
        return (
          <DelegationFlagChip
            key={kind}
            tone="warning"
            icon={MapPinOff}
            label={t('noGps')}
            title={t('noGpsTitle')}
          />
        );
      case 'pastBreak':
        return (
          <DelegationFlagChip
            key={kind}
            tone="warning"
            icon={CalendarClock}
            label={t('pastBreak')}
            title={t('pastBreakTitle', {
              // `breakDeadlineAt` is date-only, `actualDepartureAt` wall-clock
              // labelled UTC → UTC-pinned; `departureAt` is a true instant.
              deadline: formatWallClockDate(delegation.breakDeadlineAt),
              planned: formatDateFull(delegation.departureAt),
              actual: formatWallClockDate(delegation.actualDepartureAt),
            })}
          />
        );
      case 'restored':
        return (
          <DelegationFlagChip
            key={kind}
            tone="muted"
            icon={RotateCcw}
            label={t('restored')}
            title={t('restoredTitle', {
              date: formatDateFull(delegation.restoredAt),
            })}
          />
        );
    }
  };

  return delegationFlagKinds(delegation, audience).map(chip);
}

/** The chips in a row — renders nothing when the wyjazd has none. */
export function DelegationFlags(props: DelegationFlagsProps) {
  const chips = useDelegationFlagChips(props);
  return chips.length > 0 ? <>{chips}</> : null;
}
