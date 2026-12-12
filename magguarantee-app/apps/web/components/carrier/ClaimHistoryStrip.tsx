'use client';

// «Historia wniosku» (docs/14 §27.8, docs/42 §6.1 п. 11, stage 7; amounts as a
// chain — owner decision 2026-12-11, §27.27) — the main content of the claim
// page's header card, right under the meta: a visible `h2`, the steps
// Złożony → Weryfikacja (→ Autoryzacja) → Zaakceptowany / Odrzucony
// (→ Reklamacja → Reklamacja uznana / odrzucona), each reached step with its
// amount, and «Razem zatwierdzono» under the strip after an UZNANA
// reklamacja. No «Wypłacono». Steps — `claimHistorySteps`
// (lib/carrier/claimHistory.ts); amounts — `claimMoneyChain`, the very rows
// the list card and the CSV show.
//
// The §6.4.1a stepper recipe — a dot `h-2 w-2 rounded-full` on a hairline
// `bg-border` — horizontal from `lg` (not `md`: up to six columns with an
// amount do not fit 768 px):
//   - below `lg` a «statement»: label + date on the left, the amount on the
//     right, the figures one right-aligned column;
//   - `lg+` `grid grid-flow-col auto-cols-fr`; the amount block is pushed to
//     the bottom of its column (`mt-auto`), so the figures stay on one line
//     even when a label wraps.
// The amount block is a `<dl>` (label `<dt>`, «{amount} €» `<dd>`); the last
// amount shown is bold in its verdict's tone, «—» never (`claimMoneyValueClass`).
// Colour is never the only carrier: every verdict is named by the step's
// label; the step in progress is `aria-current="step"`.

import { useId } from 'react';
import { useTranslations } from 'next-intl';

import {
  claimHistorySteps,
  claimHistoryTotal,
  type ClaimHistoryDot,
  type ClaimHistoryLine,
  type ClaimHistorySource,
} from '@/lib/carrier/claimHistory';
import {
  claimMoneyValueClass,
  formatClaimMoney,
  type ClaimMoneyRow,
} from '@/lib/carrier/claimMoneyChain';
import { formatDateTime } from '@/lib/format/numbers';
import { cn } from '@/lib/utils';

const DOT: Record<ClaimHistoryDot, string> = {
  success: 'bg-success',
  danger: 'bg-danger',
  warning: 'bg-warning',
  pending: 'bg-border',
};

function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

export function ClaimHistoryStrip({
  claim,
  className,
}: {
  claim: ClaimHistorySource;
  className?: string;
}) {
  const t = useTranslations('carrier.claims.history');
  const tAmounts = useTranslations('carrier.claims.amounts');
  const headingId = useId();
  const steps = claimHistorySteps(claim);
  const total = claimHistoryTotal(claim);

  const line = (l: ClaimHistoryLine) => {
    switch (l.kind) {
      case 'date':
        return <When at={l.at} />;
      case 'inProgress':
        return t('inProgress');
      case 'pending':
        return t('pending');
    }
  };

  const money = (row: ClaimMoneyRow) => (
    <dl className="shrink-0 text-right lg:mt-auto lg:pt-1 lg:text-left">
      <dt className="text-xs text-text-sub">{tAmounts(row.key)}</dt>
      <dd className={cn('text-base tabular-nums whitespace-nowrap', claimMoneyValueClass(row))}>
        {formatClaimMoney(row.amount)}
      </dd>
    </dl>
  );

  return (
    <div className={className}>
      <h2
        id={headingId}
        className="text-sm font-bold uppercase tracking-wider text-text-sub mb-3"
      >
        {t('title')}
      </h2>
      <ol aria-labelledby={headingId} className="flex flex-col lg:grid lg:grid-flow-col lg:auto-cols-fr">
        {steps.map((step, i) => {
          const last = i === steps.length - 1;
          return (
            <li
              key={step.kind}
              aria-current={step.current ? 'step' : undefined}
              className="flex gap-3 lg:flex-col lg:gap-2"
            >
              {/* Spine — the dot and the hairline to the next step: down below
                  `lg`, across from `lg`. */}
              <div className="flex flex-col items-center lg:flex-row" aria-hidden="true">
                <span
                  className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full lg:mt-0', DOT[step.dot])}
                />
                {!last ? <span className="w-px flex-1 bg-border lg:ml-2 lg:h-px lg:w-auto" /> : null}
              </div>
              <div
                className={cn(
                  'flex min-w-0 flex-1 items-start justify-between gap-3',
                  'lg:flex-col lg:items-stretch lg:justify-start lg:gap-1 lg:pr-3',
                  !last && 'pb-4 lg:pb-0',
                )}
              >
                <div className="min-w-0">
                  <p
                    className={cn(
                      'text-sm font-medium',
                      step.reached ? 'text-text' : 'text-text-sub',
                    )}
                  >
                    {t(step.labelKey)}
                  </p>
                  {step.lines.map((l, j) => (
                    <p key={j} className="text-xs text-text-sub tabular-nums">
                      {line(l)}
                    </p>
                  ))}
                </div>
                {/* A step not reached shows no amount. */}
                {step.money ? money(step.money) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {/* «Razem zatwierdzono» — a total, not a step: no dot, no date. Only
          after an UZNANA reklamacja (decision b, §27.27.2). */}
      {total ? (
        <dl className="mt-4 flex items-baseline justify-between gap-3 border-t border-border pt-3">
          <dt className="text-sm font-medium text-text">{tAmounts('total')}</dt>
          <dd className={cn('text-lg tabular-nums whitespace-nowrap', claimMoneyValueClass(total))}>
            {formatClaimMoney(total.amount)}
          </dd>
        </dl>
      ) : null}
    </div>
  );
}
