'use client';

// «Teraz w trasie» on the carrier «Start» (docs/14 §27.5.2, docs/42 stage 5):
// the trips in `w_trasie` (the same cached read as item 3 of «Wymaga uwagi»),
// up to five rows — then «Wszystkie w trasie ({count})». A row is ONE link to
// the trip card (`/carrier/delegations?open={id}`): the tractor, the driver,
// «od {date} · powrót {planned}» and «Powrót opóźniony» when the api flags it;
// on a phone the dates go to a second line. Nothing interactive inside the
// link (the chip is text with a `title`).
//
// Empty: «Żaden ciągnik nie jest teraz w trasie.» and «Zgłoś wyjazd» — only for
// a carrier that may report (not while his data waits for myfloat, and not
// before `GET /carriers/me` told; if that read failed the form decides).
// Own skeleton and own compact error with retry; no toasts (§27.5.5).

import { ArrowRight, ChevronRight, Route } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';

import { SectionCard } from '@/components/carrier/SectionCard';
import { ReturnOverdueChip } from '@/components/delegations/DelegationFlags';
import { Badge } from '@/components/ui/Badge';
import { buttonClassName } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { isCarrierBlocked } from '@/lib/carrier/delegationClaimCell';
import { inTransitView, type InTransitRow } from '@/lib/carrier/startInTransit';
import { useCarrierInTransitDelegations } from '@/lib/hooks/useDelegations';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

const NEW_TRIP_HREF = '/carrier/delegations/new';

export function InTransitList({ className }: { className?: string }) {
  const t = useTranslations('carrier.start.inTransit');
  const tAttention = useTranslations('carrier.start.attention');
  const tripsQ = useCarrierInTransitDelegations();
  const carrierQ = useMyCarrier();
  const view = useMemo(() => (tripsQ.data ? inTransitView(tripsQ.data) : null), [tripsQ.data]);
  const canReport = carrierQ.data ? !isCarrierBlocked(carrierQ.data) : carrierQ.isError;

  let body: ReactNode;
  if (tripsQ.isError && !view) {
    body = <ErrorState className="py-6" {...queryErrorProps(tripsQ)} />;
  } else if (!view) {
    body = (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  } else if (view.count === 0) {
    body = (
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-center gap-2 text-sm text-text-sub">
          <Route size={16} aria-hidden className="shrink-0" />
          {t('empty')}
        </p>
        {canReport ? (
          <Link
            href={NEW_TRIP_HREF}
            className={buttonClassName({
              variant: 'outline',
              size: 'sm',
              className: 'w-full shrink-0 whitespace-nowrap min-h-11 sm:w-auto sm:min-h-0',
            })}
          >
            {tAttention('reportTrip')}
          </Link>
        ) : null}
      </div>
    );
  } else {
    body = (
      <>
        {tripsQ.isError ? (
          <ErrorState variant="banner" className="mb-3" {...queryErrorProps(tripsQ)} />
        ) : null}
        <ul>
          {view.rows.map((row) => (
            <InTransitRowItem
              key={row.id}
              row={row}
              meta={t('meta', { date: row.since, planned: row.planned })}
            />
          ))}
        </ul>
        {view.allHref ? (
          <Link
            href={view.allHref}
            className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-sm text-sm font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {t('all', { count: view.countLabel })}
            <ArrowRight size={14} aria-hidden />
          </Link>
        ) : null}
      </>
    );
  }

  const badge = view && view.count > 0 ? <Badge variant="muted">{view.countLabel}</Badge> : null;

  return (
    <SectionCard
      title={t('title')}
      badge={badge}
      busy={!view && !tripsQ.isError}
      className={className}
    >
      {body}
    </SectionCard>
  );
}

function InTransitRowItem({ row, meta }: { row: InTransitRow; meta: string }) {
  return (
    <li className="border-b border-border last:border-0">
      <Link
        href={row.href}
        className="-mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 py-3 transition-colors hover:bg-input/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/40"
      >
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex min-w-0 max-w-full items-center gap-3">
            {row.vehicle ? (
              <VehicleLabel
                layout="inline"
                plateNumber={row.vehicle.plateNumber}
                sideNumber={row.vehicle.sideNumber}
                className="text-text"
              />
            ) : (
              <span className="text-text-sub">—</span>
            )}
            <span className="min-w-0 truncate text-sm text-text-sub">{row.driver}</span>
          </span>
          <span className="flex basis-full flex-wrap items-center gap-2 sm:basis-auto">
            <span className="text-xs tabular-nums text-text">{meta}</span>
            {row.returnOverdue ? <ReturnOverdueChip plannedReturnAt={row.plannedReturnAt} /> : null}
          </span>
        </span>
        <ChevronRight size={16} aria-hidden className="shrink-0 text-text-sub" />
      </Link>
    </li>
  );
}
