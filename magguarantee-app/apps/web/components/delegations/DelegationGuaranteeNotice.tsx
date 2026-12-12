'use client';

// docs/14 §22.2 (docs/33 stage 5a) — the «Gwarancja i terminy» block of the
// wyjazd card: the full sentences behind the badge variant and the chips, so
// they also reach touch screens where `title` tooltips do not work (U7).
//
// Shell — the §20.8 recipe: `rounded-md border border-border bg-input px-3
// py-2 text-sm`, `role="note"`; one `flex gap-2` row per fact with a 14 px
// icon in the tone of its label, the sentence `text-text`, the follow-up
// `text-xs text-text-sub`. The rows (and whether the block exists at all)
// come from `guaranteeNoticeKinds`; «Po terminie przerwy» only for
// `audience: 'internal'`.
//
// docs/42 stage 7 (docs/14 §27.13): `carrierContact` — OPT-IN, rendered under
// the carrier's auto-cancel note («Jeśli to pomyłka, skontaktuj się z
// opiekunem.») and nowhere else; omitted → the block exactly as before.

import {
  CalendarClock,
  Hourglass,
  type LucideIcon,
  MapPinOff,
  RotateCcw,
  TimerOff,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  DELEGATION_TIME_RULES_DEFAULTS,
  type DelegationDto,
} from '@magguarantee/shared';

import {
  autoCancelHint,
  guaranteeNoticeKinds,
  noticeHoursOf,
  pastBreakNoticeVariant,
  type DelegationFlagsAudience,
  type GuaranteeNoticeKind,
} from '@/lib/delegations/delegationFlags';
import { formatDateFull, formatWallClockDate } from '@/lib/format/numbers';

const ICON_TONE = {
  danger: 'text-danger',
  warning: 'text-warning-dark dark:text-warning',
  muted: 'text-text-sub',
} as const;

function NoticeRow({
  icon: Icon,
  tone,
  children,
  note,
  after,
}: {
  icon: LucideIcon;
  tone: keyof typeof ICON_TONE;
  children: ReactNode;
  note?: ReactNode;
  /** A line under the note (the carrier's opiekun link); omitted → nothing. */
  after?: ReactNode;
}) {
  return (
    <li className="flex gap-2">
      <Icon
        size={14}
        className={`mt-0.5 shrink-0 ${ICON_TONE[tone]}`}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <p className="text-text">{children}</p>
        {note ? <p className="mt-0.5 text-xs text-text-sub">{note}</p> : null}
        {after ? <div className="mt-0.5">{after}</div> : null}
      </div>
    </li>
  );
}

export interface DelegationGuaranteeNoticeProps {
  delegation: DelegationDto;
  audience: DelegationFlagsAudience;
  /** The viewer holds `delegations.restore` (admin) — picks the auto-cancel hint. */
  canRestore: boolean;
  minNoticeHours?: number;
  /**
   * OPT-IN (docs/14 §27.13): placed under the carrier's auto-cancel note
   * (`autoCancelHint` = `'carrier'`) only. Omitted → as before.
   */
  carrierContact?: ReactNode;
}

/** Whether the card should draw the block at all (it has at least one row). */
export function hasGuaranteeNotice(
  delegation: DelegationDto,
  audience: DelegationFlagsAudience,
): boolean {
  return guaranteeNoticeKinds(delegation, audience).length > 0;
}

export function DelegationGuaranteeNotice({
  delegation,
  audience,
  canRestore,
  minNoticeHours = DELEGATION_TIME_RULES_DEFAULTS.minNoticeHours,
  carrierContact,
}: DelegationGuaranteeNoticeProps) {
  const t = useTranslations('carrier.delegations.notice');
  const kinds = guaranteeNoticeKinds(delegation, audience);
  if (kinds.length === 0) return null;

  const row = (kind: GuaranteeNoticeKind): ReactNode => {
    switch (kind) {
      case 'autoCancelled': {
        const hint = autoCancelHint(delegation, audience, canRestore);
        return (
          <NoticeRow
            key={kind}
            icon={TimerOff}
            tone="danger"
            note={
              hint === 'carrier'
                ? t('autoCancelledCarrier')
                : hint === 'admin'
                  ? t('autoCancelledAdmin')
                  : undefined
            }
            after={hint === 'carrier' ? carrierContact : undefined}
          >
            {t('autoCancelled', {
              cancelledAt: formatDateFull(delegation.cancelledAt),
              date: formatDateFull(delegation.departureAt),
            })}
          </NoticeRow>
        );
      }
      case 'restored':
        return (
          <NoticeRow key={kind} icon={RotateCcw} tone="muted">
            {t('restored', {
              date: formatDateFull(delegation.restoredAt),
              name:
                delegation.restoredBy?.name ??
                delegation.restoredBy?.login ??
                '—',
            })}
          </NoticeRow>
        );
      case 'lateNotice':
        return (
          <NoticeRow key={kind} icon={Hourglass} tone="warning">
            {t('lateNotice', {
              notice: noticeHoursOf(delegation),
              hours: minNoticeHours,
            })}
          </NoticeRow>
        );
      case 'noGps':
        return (
          <NoticeRow key={kind} icon={MapPinOff} tone="warning">
            {t('noGps')}
          </NoticeRow>
        );
      case 'pastBreak': {
        const values = {
          deadline: formatWallClockDate(delegation.breakDeadlineAt),
          planned: formatDateFull(delegation.departureAt),
          actual: formatWallClockDate(delegation.actualDepartureAt),
        };
        return (
          <NoticeRow
            key={kind}
            icon={CalendarClock}
            tone="warning"
            note={t('pastBreakNote')}
          >
            {pastBreakNoticeVariant(delegation) === 'planLate'
              ? t('pastBreakPlanLate', values)
              : t('pastBreakPlanOk', values)}
          </NoticeRow>
        );
      }
    }
  };

  return (
    <div
      role="note"
      className="rounded-md border border-border bg-input px-3 py-2 text-sm"
    >
      <ul className="flex flex-col gap-2">{kinds.map(row)}</ul>
    </div>
  );
}
