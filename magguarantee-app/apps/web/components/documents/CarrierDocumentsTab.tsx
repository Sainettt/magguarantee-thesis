'use client';

// "Dokumenty" tab — shared by the opieka carrier drill-down
// (`/employee/opieka/carriers/[login]`) and the carrier's own
// `/carrier/dokumenty` (docs/14 «Carrier „Dokumenty” tab» B.1–B.9, the
// 2026-10-29 rework; §5R where B.* does not override it).
//
// A fleet-wide document-TYPE catalog in four fixed groups — company (OCP,
// Licencja, KREPTD, CEIDG / KRS / Rejestr zagraniczny by `registryKind` (the
// foreign one with its «Niemcy · HRB …» line, docs/14 §19.18.4), Ubezpieczenie
// kabotażowe DE, Inne), vehicles (Umowa GPS, Porozumienie), trailers
// (Certyfikat XL), drivers (Świadectwo ADR kierowcy). There is no ADR group
// any more. Each card
// shows at most one chip (B.4a: countdown › «Oczekuje» › «Brak» › count) and
// opens <DocumentTypeSheet> with the files, their expiry and status, and ONE
// upload footer for every group. A carrier without `registryKind` gets a
// dashed, non-clickable «Rejestr firmy — brak» card instead of the registry type.
//
// Data: one aggregate, `GET /carriers/:id/documents/overview`
// (`useCarrierDocumentsOverview`) — every live file of the carrier and its
// fleet in any status, plus `registryKind`, `cabotageDe`, `missingDocuments`
// and the ACTIVE fleet for the footer's entity picker. The model is pure
// (`./carrierDocumentsModel.ts`); the controls follow the viewer's
// PERMISSIONS, never the role (`./carrierDocumentsAccess.ts`).

import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { ErrorState } from '@/components/ui/ErrorState';
import type { FileUploadLabels } from '@/components/ui/FileUpload';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatRegistryForeign } from '@/lib/carriers/registryCountries';
import { useCan } from '@/lib/hooks/useCan';
import { useCarrierDocumentsOverview } from '@/lib/hooks/useCarriers';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

import { DocumentTypeCard } from './DocumentTypeCard';
import { DocumentTypeSheet } from './DocumentTypeSheet';
import { RegistryUnsetCard } from './RegistryUnsetCard';
import { carrierDocumentsUi } from './carrierDocumentsAccess';
import {
  allDocumentTypes,
  buildDocumentGroups,
  documentTypeChip,
  type DocumentGroupId,
  type DocumentType,
} from './carrierDocumentsModel';

interface Props {
  carrierId: string;
}

export function CarrierDocumentsTab({ carrierId }: Props) {
  const t = useTranslations('opieka.documents');
  const tFile = useTranslations('fileUpload');
  const locale = useLocale();

  const overviewQ = useCarrierDocumentsOverview(carrierId);
  const data = overviewQ.data;

  const canAdd = useCan('carrier_documents.add');
  const canDelete = useCan('carrier_documents.delete');
  const canEditExpiry = useCan('carrier_documents.edit_expiry');
  const isCarrierPanel = useCan('panel.carrier');
  // Not a date right: who may set `registryKind` in the carrier form — picks
  // the hint line of the «Rejestr firmy — brak» card.
  const canWriteCarrier = useCan('carriers.write');
  const ui = useMemo(
    () => carrierDocumentsUi({ canAdd, canDelete, canEditExpiry, isCarrierPanel }),
    [canAdd, canDelete, canEditExpiry, isCarrierPanel],
  );

  const fileLabels = useMemo<FileUploadLabels>(
    () => ({
      prompt: tFile('prompt'),
      promptCompact: tFile('promptCompact'),
      constraints: tFile('constraints'),
      errTooLarge: tFile('errTooLarge'),
      errWrongType: tFile('errWrongType'),
      errUploadFailed: tFile('errUploadFailed'),
      retry: tFile('retry'),
      dropzoneAria: tFile('dropzoneAria'),
      removeAria: (name: string) => tFile('removeAria', { name }),
      change: tFile('change'),
    }),
    [tFile],
  );

  // Which type-card's Sheet is open. Null = closed.
  const [openTypeKey, setOpenTypeKey] = useState<string | null>(null);

  const groups = useMemo(() => (data ? buildDocumentGroups(data) : null), [data]);
  const openType = useMemo(
    () => (groups ? (allDocumentTypes(groups).find((ty) => ty.key === openTypeKey) ?? null) : null),
    [groups, openTypeKey],
  );

  const countLine = (type: DocumentType): string => {
    if (type.files.length === 0) return t('count.noFiles');
    const files = t('count.files', { count: type.files.length });
    if (type.entityKind === 'company') return files;
    const entityKey =
      type.entityKind === 'vehicle' ? 'vehicles' : type.entityKind === 'trailer' ? 'trailers' : 'drivers';
    const entities = t(`count.${entityKey}`, { count: type.entityCount });
    return t('count.summary', { files, entities });
  };

  /** The foreign register's D4 line on its card and Sheet (§19.18.4); `undefined` elsewhere. */
  const detailOf = (type: DocumentType): string | undefined => {
    if (!type.registryForeign) return undefined;
    const line = formatRegistryForeign(
      type.registryForeign.country,
      type.registryForeign.details,
      locale,
    );
    return line === '' ? undefined : line;
  };

  // A failed overview must not spin the skeleton forever.
  if (!groups && overviewQ.isError) {
    return (
      <div className="rounded-xl border border-border bg-card shadow-card">
        <ErrorState {...queryErrorProps(overviewQ)} />
      </div>
    );
  }

  if (overviewQ.isLoading || !groups || !data) {
    return <DocumentsSkeleton />;
  }

  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.id} className="space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-text-sub">
            {t(`group.${group.id}`)}
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {group.items.map((item) =>
              item.kind === 'registryUnset' ? (
                <RegistryUnsetCard key="registry-unset" isStaff={canWriteCarrier} />
              ) : (
                <DocumentTypeCard
                  key={item.type.key}
                  title={t(item.type.titleKey)}
                  detail={detailOf(item.type)}
                  countLine={countLine(item.type)}
                  chip={documentTypeChip(item.type)}
                  onOpen={() => setOpenTypeKey(item.type.key)}
                />
              ),
            )}
          </div>
        </section>
      ))}

      {/* Detail Sheet — one shell for every type. */}
      <DocumentTypeSheet
        type={openType}
        title={openType ? t(openType.titleKey) : ''}
        countLine={openType ? countLine(openType) : ''}
        detail={openType ? detailOf(openType) : undefined}
        carrierId={carrierId}
        fleet={data.fleet}
        open={openType !== null}
        onClose={() => setOpenTypeKey(null)}
        ui={ui}
        fileLabels={fileLabels}
      />
    </div>
  );
}

// ─── Loading skeleton (§5R.5) ─────────────────────────────

const SKELETON_GROUPS: { id: DocumentGroupId; cards: number }[] = [
  { id: 'company', cards: 6 },
  { id: 'vehicles', cards: 2 },
  { id: 'trailers', cards: 1 },
  { id: 'drivers', cards: 1 },
];

function DocumentsSkeleton() {
  const t = useTranslations('opieka.documents');
  return (
    <div className="space-y-6">
      {SKELETON_GROUPS.map((g) => (
        <section key={g.id} className="space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-text-sub">
            {t(`group.${g.id}`)}
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: g.cards }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"
              >
                <Skeleton className="h-5 w-5 flex-none rounded" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-20" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
