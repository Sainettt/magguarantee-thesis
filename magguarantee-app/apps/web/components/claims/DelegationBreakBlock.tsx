'use client';

// docs/14 §22.6 (docs/33 §4.4, decisions 8 and 14; stage 5b) — «Przerwa przed
// wyjazdem» at the bottom of the ClaimModal's «Powiązany wyjazd» row:
//
//   PRZERWA PRZED WYJAZDEM (LIMIT 10 DNI ROB.)            licząc od 20.10.2026
//   plan.   8 dni rob.  · wyjazd 31.10.2026
//   fakt.  11 dni rob.  · wyjazd 04.11.2026     ← past the deadline: emphasised
//   ┌ ⚠ Wyjazd zgłoszony w terminie, ale faktycznie ruszył po terminie … ┐
//   │   Informacja — nie blokuje decyzji. Zdecyduj, czy gwarancja …       │
//   └────────────────────────────────────────────────────────────────────┘
//
// A fact about the trip, so it shows in view AND edit and in every claim
// status. The amber box only when a deadline was missed (`role="note"`, not an
// alert) — it never gates the decision. Everything is computed by the api
// (`ClaimDto.delegationBreak`, staff-only); the pure selection lives in
// `lib/claims/delegationBreak.ts`. No data → renders nothing.

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ClaimDelegationBreak } from '@magguarantee/shared';

import { delegationBreakView } from '@/lib/claims/delegationBreak';
import { cn } from '@/lib/utils';

const MINI_LABEL =
  'text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub';

export interface DelegationBreakBlockProps {
  delegationBreak: ClaimDelegationBreak | null | undefined;
}

export function DelegationBreakBlock({ delegationBreak }: DelegationBreakBlockProps) {
  const t = useTranslations('employee.claims.modal.linkedDelegation.break');
  const view = delegationBreakView(delegationBreak);
  if (!view) return null;

  return (
    <div className="space-y-1.5 border-t border-border pt-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h4 className="text-xs font-bold uppercase tracking-wider text-text-sub">
          {t('title', { limit: view.limit })}
        </h4>
        <span className="text-xs text-text-sub tabular-nums">
          {t('since', { date: view.since })}
        </span>
      </div>

      <ul className="space-y-0.5 text-sm">
        {view.rows.map((row) => {
          const prefix = t(row.kind === 'planned' ? 'planned' : 'actual');
          return (
            <li key={row.kind} className="tabular-nums">
              <span className="sr-only">
                {t('aria', {
                  prefix,
                  n: row.days,
                  limit: view.limit,
                  date: row.date,
                })}
              </span>
              <span aria-hidden="true" className="flex flex-wrap items-baseline gap-x-1.5">
                <span
                  className={cn(
                    MINI_LABEL,
                    'inline-block w-10',
                    row.kind === 'actual' && 'text-success',
                  )}
                >
                  {prefix}
                </span>
                <span
                  className={cn(
                    row.late
                      ? 'font-semibold text-warning-dark dark:text-warning'
                      : 'text-text',
                  )}
                >
                  {t('days', { n: row.days })}
                </span>
                <span className="text-text-sub">
                  · {t('departure', { date: row.date })}
                </span>
              </span>
            </li>
          );
        })}
      </ul>

      {view.warning ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-dark dark:text-warning"
        >
          <AlertTriangle size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium">
              {t(view.warning.kind === 'planLate' ? 'warnPlanLate' : 'warnActualLate', {
                deadline: view.warning.deadline,
              })}
            </p>
            <p className="mt-0.5 text-xs">{t('warnNote')}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
