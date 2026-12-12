'use client';

// The carrier's money tiles (docs/14 §27.7.1, docs/42 §6.1 п. 12, stage 5) —
// two `<KpiCard>`s from `GET /claims/summary`, company-wide (the list filters
// do not narrow them):
//   - «Czekają na decyzję» — Σ «kwota wyliczona» of NA_WERYFIKACJI +
//     OCZEKUJE_NA_AUTORYZACJE, «{n} wniosków» and, when some wait for
//     authorisation, «w tym {m} czeka na autoryzację» (decision Y4);
//   - «Zaakceptowane — {miesiąc}» — Σ «kwota zatwierdzona» of the claims
//     accepted this Warsaw month by the date of the first decision (Y5).
// No claims → «€ 0,00» and «0 wniosków»; the tiles never hide.
//
// `layout="stack"` — «Start» (§27.5.3): one under the other, both LINKS
// (pending → the whole list, accepted → `?status=ZAAKCEPTOWANO`).
// `layout="row"` — above the «Wnioski» list: two columns from `sm`, inert.
//
// Own loading (the tiles' skeleton) and own failure (a compact `<ErrorState>`
// with «Spróbuj ponownie» in place of the tiles) — the rest of the screen
// does not wait for it.

import { CircleCheck, Hourglass } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { KpiCard } from '@/components/dashboard/KpiCard';
import { ErrorState } from '@/components/ui/ErrorState';
import {
  acceptedMonthLabel,
  CLAIMS_ACCEPTED_HREF,
  CLAIMS_PENDING_HREF,
  currentWarsawMonth,
} from '@/lib/carrier/claimMoneySummary';
import { formatEur } from '@/lib/format/numbers';
import { useClaimsSummary } from '@/lib/hooks/useClaims';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

export interface ClaimMoneySummaryProps {
  /** `stack` — Start (links, one column); `row` — above the «Wnioski» list. */
  layout: 'stack' | 'row';
}

export function ClaimMoneySummary({ layout }: ClaimMoneySummaryProps) {
  const t = useTranslations('carrier.claims.summary');
  const locale = useLocale();
  const summaryQ = useClaimsSummary();
  const summary = summaryQ.data;
  const asLinks = layout === 'stack';

  if (summaryQ.isError && !summary) {
    const error = <ErrorState className="py-6" {...queryErrorProps(summaryQ)} />;
    return layout === 'row' ? (
      <div className="mb-6 rounded-lg border border-border bg-card">{error}</div>
    ) : (
      error
    );
  }

  const loading = summaryQ.isLoading;
  const pending = summary?.pending;
  const accepted = summary?.accepted;
  const month = acceptedMonthLabel(accepted?.month ?? currentWarsawMonth(), locale);

  return (
    <div className={layout === 'row' ? 'mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2' : 'grid gap-3'}>
      <KpiCard
        label={t('awaitingDecision')}
        value={formatEur(pending?.sumEur ?? 0)}
        sub={
          pending ? (
            <>
              <span className="block">{t('count', { count: pending.count })}</span>
              {pending.awaitingAuthorizationCount > 0 ? (
                <span className="block">
                  {t('awaitingAuthorisation', { count: pending.awaitingAuthorizationCount })}
                </span>
              ) : null}
            </>
          ) : undefined
        }
        tone="neutral"
        icon={Hourglass}
        title={t('awaitingDecisionTitle')}
        loading={loading}
        href={asLinks ? CLAIMS_PENDING_HREF : undefined}
      />
      <KpiCard
        label={t('acceptedMonth', { month })}
        value={formatEur(accepted?.sumEur ?? 0)}
        sub={accepted ? t('count', { count: accepted.count }) : undefined}
        tone="green"
        icon={CircleCheck}
        title={t('acceptedMonthTitle')}
        loading={loading}
        href={asLinks ? CLAIMS_ACCEPTED_HREF : undefined}
      />
    </div>
  );
}
