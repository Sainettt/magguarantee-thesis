'use client';

// docs/14 §19.17.5 (docs/39 §4.11, stage 3) — the card of an ARCHIVED carrier:
// `/employee/opieka/carriers/{login}?id={carrierId}` once `GET /carriers/:id`
// answered with `archivedAt` set (the dispatcher is `OpiekunCarrierDetailView`).
// One card for admin and opiekun, read-only:
//   - «Wróć do archiwum» → `/employee/carriers?view=archive`;
//   - the header as the working card's, its left stripe neutral
//     (`border-l-border` — muted by the stripe, not by opacity: the contrast
//     stays), <CarrierArchivedBadge>, no «Do uzupełnienia», the NIP plain;
//     «Przywróć» (`carriers.archive`) and «Usuń trwale» (`carriers.delete`) in
//     the h1 row, a row of their own under it below `sm`;
//   - the banner: when and by whom (or without «przez» — a migration row), the
//     reason in full, what the archive means;
//   - the tabs: «Dane firmy» (default — the §6.10 sections, a «Do uzupełnienia»
//     field shows «—», no company files: the api does not serve them for an
//     archived carrier) · «Ciągniki» / «Kierowcy» / «Naczepy» — `archivedFleet`,
//     rows NOT clickable (archived records have no card), the status column is
//     what «Przywróć» brings back · «Wyjazdy» (the shared <DelegationsTable>,
//     its card opens) · «Wnioski» (only with `claims.read`, D10; a row →
//     `/employee/claims?nrZgl=`). No «Dokumenty», no «Porozumienia» (the api
//     serves nothing for an archived carrier). `?tab=` picks one of these.
// No edit anywhere. «Przywróć» → the working card (`router.replace`, the `id`
// goes); «Usuń trwale» → the archive list.

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Trash2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState, type ReactNode } from 'react';
import {
  formatVehicleLabel,
  type CarrierArchivedFleet,
  type CarrierDto,
  type CarrierPendableField,
  type ClaimListItem,
} from '@magguarantee/shared';

import { CarrierArchiveDialogs } from '@/components/carriers/CarrierArchiveDialogs';
import { CarrierArchivedBadge } from '@/components/carriers/CarrierArchivedBadge';
import {
  CARRIERS_ARCHIVE_HREF,
  archivedCardTabFromParam,
  archivedCardTabs,
  carrierArchiveTarget,
  carrierCardHref,
  type ArchivedCardTab,
  type CarrierArchiveRequest,
} from '@/components/carriers/carrierArchiveModel';
import { carrierDetailSections } from '@/components/carriers/carrierDetailSections';
import { ClaimsTable } from '@/components/claims/ClaimsTable';
import { DelegationsTable } from '@/components/delegations/DelegationsTable';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CursorPager } from '@/components/ui/CursorPager';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { EntityDetailSections } from '@/components/ui/EntityDetailModal';
import { emptyValue } from '@/components/ui/entity-detail-values';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { formatDateTime } from '@/lib/format/numbers';
import { useCan } from '@/lib/hooks/useCan';
import { useClaims } from '@/lib/hooks/useClaims';
import { useDelegations } from '@/lib/hooks/useDelegations';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

const DT_LABEL = 'text-[11px] font-bold uppercase tracking-wider text-text-sub';

export function ArchivedCarrierDetailView({ carrier }: { carrier: CarrierDto }) {
  const t = useTranslations('opieka');
  const tArchived = useTranslations('opieka.archived');
  const tCarriers = useTranslations('carriers');
  const tCommon = useTranslations('common');
  const tConfirm = useTranslations('confirmDelete');
  const router = useRouter();
  const searchParams = useSearchParams();

  const canArchive = useCan('carriers.archive');
  const canDelete = useCan('carriers.delete');
  const canReadClaims = useCan('claims.read');

  // `?tab=` until the user picks one; derived each render, so «Wnioski»
  // becomes valid once the rights have loaded.
  const [pickedTab, setPickedTab] = useState<ArchivedCardTab | null>(null);
  const tabs = archivedCardTabs(canReadClaims);
  const tab =
    pickedTab !== null && tabs.includes(pickedTab)
      ? pickedTab
      : archivedCardTabFromParam(searchParams.get('tab'), canReadClaims);

  const [request, setRequest] = useState<CarrierArchiveRequest | null>(null);
  const target = carrierArchiveTarget(carrier);

  const date = formatDateTime(carrier.archivedAt);
  const by = carrier.archivedBy ? (carrier.archivedBy.name ?? carrier.archivedBy.login) : null;

  // «Dane firmy» — the §6.10 sections; a «Do uzupełnienia» field is «—»
  // (never its import placeholder), no badge: nothing is filled in here.
  const sections = carrierDetailSections(carrier, {
    t: tCarriers,
    tCommon,
    docs: null,
    marked: (key: CarrierPendableField, value: ReactNode) =>
      carrier.pendingFields.includes(key) ? emptyValue() : value,
  });

  const tabLabel: Record<ArchivedCardTab, string> = {
    company: tArchived('tabs.company'),
    vehicles: t('tabs.vehicles'),
    drivers: t('tabs.drivers'),
    trailers: t('tabs.trailers'),
    delegations: t('tabs.delegations'),
    claims: tArchived('tabs.claims'),
  };

  const fleet: CarrierArchivedFleet = carrier.archivedFleet ?? {
    vehicles: [],
    trailers: [],
    drivers: [],
  };

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <div className="mb-4">
        <Link
          href={CARRIERS_ARCHIVE_HREF}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:text-brand-dark"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {tArchived('backToArchive')}
        </Link>
      </div>

      <header className="mb-6">
        <div className="rounded-xl border border-border border-l-2 border-l-border bg-card shadow-card px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-extrabold tracking-tight text-text leading-tight">
              {carrier.company ?? carrier.name ?? carrier.login}
            </h1>
            <CarrierArchivedBadge />
            {canArchive || canDelete ? (
              <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
                {canArchive ? (
                  <Button
                    type="button"
                    size="sm"
                    className="min-h-11 flex-1 gap-1.5 sm:min-h-0 sm:flex-none"
                    onClick={() => setRequest({ action: 'restore', carrier: target })}
                  >
                    <ArchiveRestore size={14} aria-hidden="true" />
                    {tCarriers('restore.action')}
                  </Button>
                ) : null}
                {canDelete ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 flex-1 gap-1.5 border-danger/40 text-danger hover:bg-danger/10 sm:min-h-0 sm:flex-none"
                    onClick={() => setRequest({ action: 'hardDelete', carrier: target })}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    {tConfirm('confirm')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-8 gap-y-3">
              <div className="flex flex-col gap-0.5">
                <dt className={DT_LABEL}>{t('detail.loginLabel')}</dt>
                <dd className="font-mono text-sm text-text">{carrier.login}</dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className={DT_LABEL}>{t('detail.nipLabel')}</dt>
                <dd className="font-mono tabular-nums text-sm text-text">
                  {carrier.pendingFields.includes('nip') ? '—' : carrier.nip || '—'}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className={DT_LABEL}>{t('detail.opiekunLabel')}</dt>
                <dd className="text-sm text-text">
                  {carrier.opiekun?.name ?? carrier.opiekun?.login ?? '—'}
                </dd>
              </div>
            </dl>
            <div className="mt-3 flex gap-3 rounded-lg border border-border bg-input px-4 py-3 text-sm">
              <Archive size={16} className="mt-0.5 shrink-0 text-text-sub" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="font-medium text-text">
                  {by
                    ? tArchived('bannerBy', { date, name: by })
                    : tArchived('bannerNoActor', { date })}
                </p>
                {carrier.archiveReason ? (
                  <p className="whitespace-pre-line break-words text-text">
                    <span className="font-semibold">{tArchived('reasonLabel')}</span>{' '}
                    {carrier.archiveReason}
                  </p>
                ) : null}
                <p className="text-text-sub">{tArchived('bannerNote')}</p>
              </div>
            </div>
          </div>
        </div>
      </header>

      <Tabs
        value={tab}
        onValueChange={(next) => setPickedTab(next as ArchivedCardTab)}
        className="w-full"
      >
        <TabsList aria-label={t('tabs.ariaLabel')} className="mb-4 flex-wrap">
          {tabs.map((value) => (
            <TabsTrigger key={value} value={value}>
              {tabLabel[value]}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="company">
          <EntityDetailSections sections={sections} />
        </TabsContent>
        <TabsContent value="vehicles">
          <ArchivedVehiclesTable rows={fleet.vehicles} />
        </TabsContent>
        <TabsContent value="drivers">
          <ArchivedDriversTable rows={fleet.drivers} />
        </TabsContent>
        <TabsContent value="trailers">
          <ArchivedTrailersTable rows={fleet.trailers} />
        </TabsContent>
        <TabsContent value="delegations">
          <ArchivedCarrierTrips carrierId={carrier.id} />
        </TabsContent>
        {canReadClaims ? (
          <TabsContent value="claims">
            <ArchivedCarrierClaims carrierId={carrier.id} />
          </TabsContent>
        ) : null}
      </Tabs>

      <CarrierArchiveDialogs
        request={request}
        onClose={() => setRequest(null)}
        onRestored={() => router.replace(carrierCardHref(carrier.login))}
        onHardDeleted={() => router.replace(CARRIERS_ARCHIVE_HREF)}
      />
    </section>
  );
}

// ─── The fleet archived with the carrier (read-only, not clickable) ─────────

type ArchivedVehicle = CarrierArchivedFleet['vehicles'][number];
type ArchivedDriver = CarrierArchivedFleet['drivers'][number];
type ArchivedTrailer = CarrierArchivedFleet['trailers'][number];

/** «Status po przywróceniu» — the record's own `active`, as «Przywróć» brings it back. */
function StatusAfterRestore({ active }: { active: boolean }) {
  const tCommon = useTranslations('common');
  return active ? (
    <Badge variant="success">{tCommon('active')}</Badge>
  ) : (
    <Badge variant="muted">{tCommon('inactive')}</Badge>
  );
}

function ArchivedVehiclesTable({ rows }: { rows: ArchivedVehicle[] }) {
  const t = useTranslations('opieka.vehicles.columns');
  const tArchived = useTranslations('opieka.archived');
  const columns = useMemo<DataTableColumn<ArchivedVehicle>[]>(
    () => [
      {
        id: 'vehicle',
        header: t('vehicle'),
        cell: (row) => (
          <VehicleLabel layout="stacked" plateNumber={row.plateNumber} sideNumber={row.sideNumber} />
        ),
      },
      { id: 'type', header: t('type'), cell: (row) => row.type || '—' },
      {
        id: 'status',
        header: tArchived('statusAfterRestore'),
        width: 'tight',
        cell: (row) => <StatusAfterRestore active={row.active} />,
      },
    ],
    [t, tArchived],
  );
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      empty={<EmptyState title={tArchived('emptyVehicles')} />}
    />
  );
}

function ArchivedDriversTable({ rows }: { rows: ArchivedDriver[] }) {
  const t = useTranslations('opieka.documents.columns');
  const tArchived = useTranslations('opieka.archived');
  const columns = useMemo<DataTableColumn<ArchivedDriver>[]>(
    () => [
      {
        id: 'name',
        header: t('entityDriver'),
        cell: (row) => (
          <span className="font-semibold">
            {row.lastName} {row.firstName}
          </span>
        ),
      },
      {
        id: 'status',
        header: tArchived('statusAfterRestore'),
        width: 'tight',
        cell: (row) => <StatusAfterRestore active={row.active} />,
      },
    ],
    [t, tArchived],
  );
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      empty={<EmptyState title={tArchived('emptyDrivers')} />}
    />
  );
}

function ArchivedTrailersTable({ rows }: { rows: ArchivedTrailer[] }) {
  const t = useTranslations('opieka.documents.columns');
  const tFields = useTranslations('trailers.fields');
  const tArchived = useTranslations('opieka.archived');
  const columns = useMemo<DataTableColumn<ArchivedTrailer>[]>(
    () => [
      {
        id: 'plate',
        header: t('entityTrailer'),
        cell: (row) => <span className="font-mono font-semibold">{row.plateNumber}</span>,
      },
      { id: 'type', header: tFields('trailerType'), cell: (row) => row.trailerType || '—' },
      {
        id: 'status',
        header: tArchived('statusAfterRestore'),
        width: 'tight',
        cell: (row) => <StatusAfterRestore active={row.active} />,
      },
    ],
    [t, tFields, tArchived],
  );
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(r) => r.id}
      empty={<EmptyState title={tArchived('emptyTrailers')} />}
    />
  );
}

// ─── «Wyjazdy» / «Wnioski» — mounted with their tab only ────────────────────

function ArchivedCarrierTrips({ carrierId }: { carrierId: string }) {
  const tA11y = useTranslations('fleet.a11y');
  const delegationsQ = useDelegations({ carrierId, limit: 100 });
  return (
    <DelegationsTable
      rows={delegationsQ.data?.items ?? []}
      isLoading={delegationsQ.isLoading}
      {...queryErrorProps(delegationsQ)}
      namespace="opieka.delegations"
      // docs/14 §22.1 U6 — internal role: «Po terminie przerwy» + GPS number.
      audience="internal"
      // Every row is this carrier's — the «Archiwum» badge would only repeat.
      hideCarrierArchived
      rowAriaLabel={(r) =>
        tA11y('showDelegationDetails', {
          name: r.vehicle ? formatVehicleLabel(r.vehicle) : '—',
        })
      }
    />
  );
}

function ArchivedCarrierClaims({ carrierId }: { carrierId: string }) {
  const tArchived = useTranslations('opieka.archived');
  const router = useRouter();
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const claimsQ = useClaims({ carrierId, limit: 50, cursor });
  const data = claimsQ.data;

  const nextPage = () => {
    if (!data?.nextCursor) return;
    setCursorStack((stack) => [...stack, cursor ?? '']);
    setCursor(data.nextCursor);
  };
  const prevPage = () => {
    setCursorStack((stack) => {
      if (stack.length === 0) return stack;
      const next = [...stack];
      const prev = next.pop();
      setCursor(prev || undefined);
      return next;
    });
  };

  return (
    <>
      <ClaimsTable
        rows={data?.items ?? []}
        isLoading={claimsQ.isLoading}
        {...queryErrorProps(claimsQ)}
        hideCarrier
        // The verification modal lives on the claims page — its deep link.
        onRowClick={(row: ClaimListItem) =>
          router.push(`/employee/claims?nrZgl=${encodeURIComponent(row.nrZgl)}`)
        }
        empty={<EmptyState title={tArchived('claimsEmpty')} />}
      />
      {data?.nextCursor || cursorStack.length > 0 ? (
        <CursorPager
          onPrev={prevPage}
          onNext={nextPage}
          canPrev={cursorStack.length > 0}
          canNext={Boolean(data?.nextCursor)}
        />
      ) : null}
    </>
  );
}
