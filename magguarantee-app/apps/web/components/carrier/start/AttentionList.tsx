'use client';

// «Wymaga uwagi» on the carrier «Start» (docs/14 §27.5.1, §27.5.5, docs/42
// stage 5). What to show is `buildStartAttention` (lib/carrier/startAttention.ts);
// this block only gathers its sources and renders the rows.
//
// Sources — every one an existing read under an existing key prefix, so the
// carrier's own mutations refresh the block (he has no live stream):
//   core      `GET /carriers/me` (CARRIERS_KEY), `GET /guarantee-compliance/me`
//             (GUARANTEE_KEY), the `w_trasie` trips and `?claimable=true`
//             (DELEGATIONS_KEY);
//   optional  `GET /fleet/my` (MY_FLEET_KEY — the action of items 2 / 4) and,
//             with the «Dokumenty» right only, the documents overview
//             (CARRIER_DOCUMENTS_OVERVIEW_KEY — item 7).
//
// States: the skeleton until every core source answered (and the optional
// ones finished their first load, so a row's button and the documents rows do
// not pop in later); a failed core source → a compact `<ErrorState>` whose
// retry re-reads ALL core sources — or, when a refetch failed over rows
// already on screen, the «stale» banner above them. The calm «Wszystko w
// porządku…» line only when every core source answered and none failed. A
// failed optional source degrades silently (rows keep «Zgłoś wyjazd», no
// documents rows). No toasts of its own (§27.5.5).

import {
  CalendarX2,
  CircleAlert,
  CircleCheck,
  Clock,
  FilePlus2,
  FileWarning,
  PencilLine,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';

import { CARRIER_COMPANY_READY } from '@/components/carrier/carrierTabsConfig';
import { SectionCard } from '@/components/carrier/SectionCard';
import { countAlertingDocuments } from '@/components/documents/carrierDocumentsExpiry';
import { Badge } from '@/components/ui/Badge';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { carrierDocumentsCarrierId } from '@/lib/auth/carrierDocuments';
import {
  buildStartAttention,
  type StartAttentionAction,
  type StartAttentionItem,
  type StartAttentionKind,
} from '@/lib/carrier/startAttention';
import { useAuth } from '@/lib/hooks/useAuth';
import { useCarrierDocumentsOverview } from '@/lib/hooks/useCarriers';
import {
  useCarrierInTransitDelegations,
  useClaimableDelegations,
} from '@/lib/hooks/useDelegations';
import { useMyGuaranteeCompliance } from '@/lib/hooks/useGuarantee';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';
import { useMyFleet } from '@/lib/hooks/useMyFleet';

import { AttentionItem, AttentionMoreRow } from './AttentionItem';

/** §27.5.1 icons — the tone is set by the model. */
const ICON: Record<StartAttentionKind, LucideIcon> = {
  companyPending: PencilLine,
  violated: CircleAlert,
  returnOverdue: CalendarX2,
  dueSoon: Clock,
  claimable: FilePlus2,
  fleetPending: PencilLine,
  docsExpired: FileWarning,
  docsExpiring: FileWarning,
};

const ACTION_LABEL_KEY: Record<StartAttentionAction['kind'], string> = {
  reportTrip: 'reportTrip',
  fileClaim: 'fileClaim',
  view: 'view',
};

export function AttentionList({ className }: { className?: string }) {
  const t = useTranslations('carrier.start.attention');
  const { user } = useAuth();
  const documentsCarrierId = user ? carrierDocumentsCarrierId(user) : null;

  const carrierQ = useMyCarrier();
  const complianceQ = useMyGuaranteeCompliance();
  const inTransitQ = useCarrierInTransitDelegations();
  const claimableQ = useClaimableDelegations();
  const fleetQ = useMyFleet();
  const documentsQ = useCarrierDocumentsOverview(documentsCarrierId);

  const attention = useMemo(() => {
    if (!carrierQ.data || !complianceQ.data || !inTransitQ.data || !claimableQ.data) return null;
    return buildStartAttention(
      {
        carrier: carrierQ.data,
        compliance: complianceQ.data.items,
        fleetVehicles: fleetQ.data?.vehicles,
        inTransit: inTransitQ.data.items,
        claimable: claimableQ.data.items,
        documents: documentsQ.data ? countAlertingDocuments(documentsQ.data) : null,
      },
      { companyReady: CARRIER_COMPANY_READY },
    );
  }, [carrierQ.data, complianceQ.data, inTransitQ.data, claimableQ.data, fleetQ.data, documentsQ.data]);

  const core = [carrierQ, complianceQ, inTransitQ, claimableQ];
  const coreError = core.find((q) => q.isError)?.error;
  const anyCoreError = core.some((q) => q.isError);
  const retryCore = () => {
    for (const q of core) void q.refetch();
  };
  const retrying = core.some((q) => q.isFetching);
  const loading = attention === null || fleetQ.isLoading || documentsQ.isLoading;

  const itemText = (item: StartAttentionItem): string => {
    switch (item.kind) {
      case 'companyPending':
        return t('companyPending');
      case 'violated':
      case 'dueSoon':
      case 'returnOverdue':
        return t(item.kind, { vehicle: item.vehicle, date: item.date });
      case 'claimable':
        return t('claimable', { vehicle: item.vehicle, from: item.from, to: item.to });
      case 'fleetPending':
      case 'docsExpired':
      case 'docsExpiring':
        return t(item.kind, { count: item.count });
    }
  };

  let body: ReactNode;
  if (anyCoreError && (attention === null || attention.rows.length === 0)) {
    // Never the calm line over a failed source — it could hide a real item.
    body = (
      <ErrorState className="py-6" error={coreError} onRetry={retryCore} isRetrying={retrying} />
    );
  } else if (loading) {
    body = (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  } else if (attention.rows.length === 0) {
    body = (
      <p className="flex items-center gap-2 text-sm text-text-sub">
        <CircleCheck size={16} aria-hidden className="shrink-0 text-success" />
        {t('empty')}
      </p>
    );
  } else {
    body = (
      <>
        {anyCoreError ? (
          <ErrorState
            variant="banner"
            className="mb-3"
            error={coreError}
            onRetry={retryCore}
            isRetrying={retrying}
          />
        ) : null}
        <ul>
          {attention.rows.map((row) =>
            row.type === 'more' ? (
              <AttentionMoreRow
                key={`more:${row.kind}`}
                label={t('more', { count: row.count })}
                href={row.href}
              />
            ) : (
              <AttentionItem
                key={row.item.id}
                icon={ICON[row.item.kind]}
                tone={row.item.tone}
                text={itemText(row.item)}
                action={
                  row.item.action
                    ? { label: t(ACTION_LABEL_KEY[row.item.action.kind]), href: row.item.action.href }
                    : null
                }
              />
            ),
          )}
        </ul>
      </>
    );
  }

  const badge =
    !loading && attention.badgeTone ? (
      <Badge variant={attention.badgeTone}>{attention.total}</Badge>
    ) : null;

  return (
    <SectionCard title={t('title')} badge={badge} busy={loading && !anyCoreError} className={className}>
      {body}
    </SectionCard>
  );
}
