'use client';

// <DocumentExpiryCell> — the «Ważny do» cell of one file (docs/14 B.5), shared
// by the «Dokumenty» tab Sheet and the «Weryfikacja dokumentów» queue (§19.4).
//
// Line 1 — the date, toned by the alert severity (D6: expired / critical →
// danger, warning → warning, upcoming → info; plain beyond 7 days; muted for a
// rejected file). Line 2 — the countdown words («Za 3 dni» / «Wygasa dziś» /
// «Przeterminowany o 2 dni»), the non-colour signal (§8.5). No date →
// «brak daty» (rule `required`) or «—»; a type without a date (rule `none`:
// CEIDG / KRS, umowa GPS / porozumienie) → always «—», even for a leftover
// value. The rules live in `./documentCells.ts`.
// `trailing` sits right of line 1 — the inline-edit pencil of the tab (B.5a).

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type {
  AlertSeverity,
  DocumentExpiryRule,
  DocumentStatus,
} from '@magguarantee/shared';

import { formatWallClockDate } from '@/lib/format/numbers';
import { cn } from '@/lib/utils';

import { expiryCellModel, type ExpiryTone } from './documentCells';

const TONE_CLASS: Record<ExpiryTone, string> = {
  danger: 'font-semibold text-danger-dark dark:text-danger',
  warning: 'font-semibold text-warning-dark dark:text-warning',
  info: 'font-semibold text-info-dark dark:text-info',
  neutral: 'text-text',
  muted: 'text-text-sub',
};

const LINE2_CLASS: Record<ExpiryTone, string> = {
  danger: 'text-danger-dark dark:text-danger',
  warning: 'text-warning-dark dark:text-warning',
  info: 'text-info-dark dark:text-info',
  neutral: 'text-text-sub',
  muted: 'text-text-sub',
};

export interface DocumentExpiryCellProps {
  expiresAt: string | null;
  rule: DocumentExpiryRule;
  status: DocumentStatus;
  expirySeverity: AlertSeverity | null;
  /** Rendered right of line 1 (the B.5a pencil). */
  trailing?: ReactNode;
}

export function DocumentExpiryCell({
  expiresAt,
  rule,
  status,
  expirySeverity,
  trailing,
}: DocumentExpiryCellProps) {
  const t = useTranslations('opieka.documents');
  const tCountdown = useTranslations('alerts.countdown');
  const model = expiryCellModel({ expiresAt, rule, status, expirySeverity });

  const line1 =
    model.kind === 'noDate' ? (
      <span className="text-xs italic text-text-sub">{t('expiry.none')}</span>
    ) : model.kind === 'dash' ? (
      <span className="text-text-sub">—</span>
    ) : (
      <span className={cn('tabular-nums', TONE_CLASS[model.tone])}>
        {formatWallClockDate(model.date)}
      </span>
    );

  const countdown =
    model.kind === 'date' && model.countdown
      ? model.countdown.key === 'today'
        ? tCountdown('today')
        : tCountdown(model.countdown.key, { days: model.countdown.days })
      : null;

  return (
    <span className="block">
      <span className="inline-flex items-center gap-1">
        {line1}
        {trailing}
      </span>
      {countdown && model.kind === 'date' && (
        <span className={cn('block text-xs', LINE2_CLASS[model.tone])}>{countdown}</span>
      )}
    </span>
  );
}
