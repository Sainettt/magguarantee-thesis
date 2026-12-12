'use client';

// The carrier «Start» (docs/14 §27.5, docs/42 §4.1 / §6.1 пп. 1, 12, stage 5) —
// for a carrier with an own company only (`canReadMyCarrier`; the page shows
// the admin preview instead and mounts none of this, so no carrier read fires
// for him).
//
//   h1 «Start», the company (`company ?? name`) under it, then the grid
//   `grid gap-6 lg:grid-cols-3` — DOM order = phone order:
//     «Wymaga uwagi» (lg: 2 columns, row 1) → «Wnioski» money (lg: column 3,
//     row 1) → «Teraz w trasie» (lg: 2 columns, row 2) → «Twój opiekun» (lg:
//     column 3, row 2).
//
// Every block loads and fails on its own (§27.5.5). «Twój opiekun» is not
// rendered at all for a carrier without one (decision Y6); while
// `GET /carriers/me` loads it keeps its place with a skeleton, a failed read
// gets the block's own retry.

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { ClaimMoneySummary } from '@/components/carrier/ClaimMoneySummary';
import { OpiekunContactCard } from '@/components/carrier/OpiekunContactCard';
import { SectionCard } from '@/components/carrier/SectionCard';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { CARRIER_CLAIMS_PATH } from '@/lib/carrier/listUrl';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

import { AttentionList } from './AttentionList';
import { InTransitList } from './InTransitList';

const OPIEKUN_PLACE = 'lg:col-start-3 lg:row-start-2 self-start';

export function CarrierStart() {
  const t = useTranslations('carrier.start');
  const tOpiekun = useTranslations('carrier.opiekun');
  const carrierQ = useMyCarrier();
  const carrier = carrierQ.data;
  const companyName = carrier ? (carrier.company ?? carrier.name ?? '') : '';

  let opiekun: ReactNode = null;
  if (carrierQ.isLoading) {
    opiekun = (
      <SectionCard title={tOpiekun('title')} busy className={OPIEKUN_PLACE}>
        <Skeleton className="h-10 w-full" />
      </SectionCard>
    );
  } else if (carrierQ.isError && !carrier) {
    opiekun = (
      <SectionCard title={tOpiekun('title')} className={OPIEKUN_PLACE}>
        <ErrorState className="py-6" {...queryErrorProps(carrierQ)} />
      </SectionCard>
    );
  } else if (carrier?.opiekun) {
    opiekun = (
      <OpiekunContactCard
        name={carrier.opiekun.name}
        email={carrier.opiekun.email}
        company={companyName}
        className={OPIEKUN_PLACE}
      />
    );
  }

  return (
    <>
      <h1 className="text-2xl font-extrabold tracking-tight text-text">{t('title')}</h1>
      {carrierQ.isLoading ? (
        <Skeleton className="mt-2 h-4 w-48" />
      ) : companyName ? (
        <p className="mt-1 text-sm text-text-sub">{companyName}</p>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <AttentionList className="lg:col-span-2 lg:row-start-1" />

        <SectionCard
          title={t('claims.title')}
          className="lg:col-start-3 lg:row-start-1 self-start"
        >
          <ClaimMoneySummary layout="stack" />
          <Link
            href={CARRIER_CLAIMS_PATH}
            className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-sm text-sm font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {t('claims.all')}
            <ArrowRight size={14} aria-hidden />
          </Link>
        </SectionCard>

        <InTransitList className="lg:col-span-2 lg:row-start-2" />

        {opiekun}
      </div>
    </>
  );
}
