// Pure models of the two per-file cells shared by the «Dokumenty» tab Sheet
// (docs/14 B.5) and the «Weryfikacja dokumentów» queue (§19.4):
// <DocumentExpiryCell> («Ważny do») and <DocumentStatusBadge> («Status»).
// React-free so `documentCells.test.ts` pins the rules.

import {
  daysToExpiry,
  severityForExpiry,
  type AlertSeverity,
  type DocumentExpiryRule,
  type DocumentStatus,
} from '@magguarantee/shared';

/** The tone family of a dated cell (D6: upcoming → `info`, the yellow). */
export type ExpiryTone = 'danger' | 'warning' | 'info' | 'neutral' | 'muted';

/** Line 2 of a dated cell — the non-colour signal (`alerts.countdown.*`). */
export type ExpiryCountdown =
  | { key: 'expired'; days: number }
  | { key: 'today' }
  | { key: 'upcoming'; days: number };

export type ExpiryCellModel =
  | { kind: 'date'; date: string; tone: ExpiryTone; countdown: ExpiryCountdown | null }
  /** `null` date under rule `required` — «brak daty». */
  | { kind: 'noDate' }
  /** `null` date under rule `optional`, and ANY value under rule `none` — «—». */
  | { kind: 'dash' };

const TONE: Record<AlertSeverity, ExpiryTone> = {
  expired: 'danger',
  critical: 'danger',
  warning: 'warning',
  upcoming: 'info',
};

function dateOnly(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00.000Z`);
}

/**
 * «Ważny do» of one file (B.5):
 *  - `approved` — tone from the api's `expirySeverity`;
 *  - `pending`  — toned the same way, the severity computed here with the
 *    shared `severityForExpiry` (the api sends none for a pending file);
 *  - `rejected` — the date only, muted, no countdown;
 *  - no date    — «brak daty» under rule `required`, «—» otherwise;
 *  - rule `none` — always «—», whatever `expiresAt` holds: the type has no
 *    date (CEIDG / KRS; umowa GPS / porozumienie since 2026-11-12, whose old
 *    rows may still carry one until the data migration ran).
 * Beyond the 7-day window the date is plain text, without line 2.
 */
export function expiryCellModel(args: {
  expiresAt: string | null;
  rule: DocumentExpiryRule;
  status: DocumentStatus;
  expirySeverity: AlertSeverity | null;
  now?: Date;
}): ExpiryCellModel {
  const { expiresAt, rule, status } = args;
  if (rule === 'none') return { kind: 'dash' };
  if (expiresAt === null) return rule === 'required' ? { kind: 'noDate' } : { kind: 'dash' };
  if (status === 'rejected') return { kind: 'date', date: expiresAt, tone: 'muted', countdown: null };

  const now = args.now ?? new Date();
  const severity =
    status === 'approved' ? args.expirySeverity : severityForExpiry(dateOnly(expiresAt), now);
  if (severity === null) return { kind: 'date', date: expiresAt, tone: 'neutral', countdown: null };

  const days = daysToExpiry(dateOnly(expiresAt), now);
  const countdown: ExpiryCountdown =
    days < 0 ? { key: 'expired', days: -days } : days === 0 ? { key: 'today' } : { key: 'upcoming', days };
  return { kind: 'date', date: expiresAt, tone: TONE[severity], countdown };
}

export type StatusBadgeModel =
  /** Approved — no badge, a screen-reader word only. */
  | { kind: 'approved'; srKey: 'status.approvedSr' }
  | { kind: 'pending'; variant: 'warning'; labelKey: 'status.pending' }
  /** Rejected — the danger badge plus the full reason as a second line (D5). */
  | { kind: 'rejected'; variant: 'danger'; labelKey: 'status.rejected'; reason: string | null };

/** «Status» of one file (B.5); keys relative to `opieka.documents`. */
export function statusBadgeModel(
  status: DocumentStatus,
  rejectReason: string | null,
): StatusBadgeModel {
  switch (status) {
    case 'pending':
      return { kind: 'pending', variant: 'warning', labelKey: 'status.pending' };
    case 'rejected': {
      const reason = rejectReason?.trim();
      return {
        kind: 'rejected',
        variant: 'danger',
        labelKey: 'status.rejected',
        reason: reason ? reason : null,
      };
    }
    default:
      return { kind: 'approved', srKey: 'status.approvedSr' };
  }
}
