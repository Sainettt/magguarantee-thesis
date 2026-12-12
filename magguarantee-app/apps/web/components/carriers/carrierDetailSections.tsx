'use client';

// The read-only sections of a carrier (docs/14 §6.10): Dane konta i kontakt ·
// Dane firmy · Finanse · Dokumenty wymagane · Zezwolenia · Przypisanie — the
// body of <CarrierDetailModal>, and (§19.17.5) the «Dane firmy» tab of the
// archived carrier card, rendered there by <EntityDetailSections>. One mapping
// for both; each host decides how a «Do uzupełnienia» field looks (`marked`)
// and whether the approved company files are known (`docs`).

import {
  Banknote,
  Building2,
  FileBadge,
  FileCheck2,
  User,
  UserCog,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type {
  CarrierAttachmentCategory,
  CarrierAttachmentDto,
  CarrierDto,
  CarrierPendableField,
} from '@magguarantee/shared';

import type { EntityDetailSection } from '@/components/ui/EntityDetailModal';
import {
  boolValue,
  emptyValue,
  monoValue,
  textValue,
} from '@/components/ui/entity-detail-values';
import { currentFilesOf, registryKindLabelKey } from '@/lib/carriers/carrierFormDocuments';
import { formatRegistryForeign } from '@/lib/carriers/registryCountries';
import { displayEmail } from '@/lib/format/email';
import { formatEur, formatWallClockDate } from '@/lib/format/numbers';

type CarriersT = ReturnType<typeof useTranslations<'carriers'>>;
type CommonT = ReturnType<typeof useTranslations<'common'>>;

export interface CarrierDetailSectionsDeps {
  t: CarriersT;
  tCommon: CommonT;
  /** The approved company files («Dokumenty wymagane»); `null` — unknown, the rows show «—». */
  docs: readonly CarrierAttachmentDto[] | null;
  /** The value of a pendable field — the host's «Do uzupełnienia» rule (§19.10.1). */
  marked: (key: CarrierPendableField, value: ReactNode) => ReactNode;
}

/** The §6.10 sections of `carrier`, in the form's order. */
export function carrierDetailSections(
  carrier: CarrierDto,
  { t, tCommon, docs, marked }: CarrierDetailSectionsDeps,
): EntityDetailSection[] {
  const f = (key: string) => t(`fields.${key}`);
  const bool = (value: boolean) => boolValue(value, tCommon('yes'), tCommon('no'));

  // ── Finance — payment terms as "{n} dni" (§6.5, §6.10) ──────────────
  const paymentTermsValue: ReactNode =
    carrier.paymentTerms != null ? (
      <span className="tabular-nums">
        {t('paymentTermsValue', { n: carrier.paymentTerms })}
      </span>
    ) : (
      emptyValue()
    );

  // ── «Dokumenty wymagane» — the approved files, one line each ────────
  const filesValue = (category: CarrierAttachmentCategory, dated: boolean): ReactNode =>
    docs ? <ApprovedFiles docs={docs} category={category} dated={dated} /> : emptyValue();

  // «CEIDG» / «KRS» / «Zagraniczny» + the D4 line of a foreign register
  // (§19.18.4) + the approved files of the kind.
  const registryValue: ReactNode =
    carrier.registryKind === null ? (
      emptyValue()
    ) : (
      <span className="block">
        <span className="font-semibold">
          {t(`documents.${registryKindLabelKey(carrier.registryKind)}`)}
        </span>
        {carrier.registryKind === 'foreign' && (
          <RegistryForeignLine
            country={carrier.registryCountry}
            details={carrier.registryDetails}
          />
        )}
        {docs && <ApprovedFiles docs={docs} category={carrier.registryKind} dated={false} />}
      </span>
    );

  const cabotageValue: ReactNode = (
    <span className="block">
      {bool(carrier.cabotageDe)}
      {carrier.cabotageDe && docs && (
        <ApprovedFiles docs={docs} category="cabotage_de_insurance" dated />
      )}
    </span>
  );

  return [
    {
      title: t('sections.account'),
      icon: User,
      rows: [
        { label: f('login'), value: monoValue(carrier.login) },
        { label: f('email'), value: marked('email', textValue(displayEmail(carrier.email))) },
        { label: f('name'), value: textValue(carrier.name) },
        {
          label: f('contactPerson'),
          value: marked('contactPerson', textValue(carrier.contactPerson)),
        },
        { label: f('phone'), value: marked('phone', textValue(carrier.phone)) },
        {
          label: f('ordersEmail'),
          value: marked('ordersEmail', textValue(displayEmail(carrier.ordersEmail))),
        },
      ],
    },
    {
      title: t('sections.company'),
      icon: Building2,
      rows: [
        { label: f('nip'), value: marked('nip', monoValue(carrier.nip)) },
        { label: f('vatId'), value: monoValue(carrier.vatId) },
        { label: f('company'), value: textValue(carrier.company) },
        {
          label: f('companyAddress'),
          value: marked('companyAddress', textValue(carrier.companyAddress)),
        },
      ],
    },
    {
      title: t('sections.finance'),
      icon: Banknote,
      rows: [
        { label: f('accountEur'), value: marked('accountEur', monoValue(carrier.accountEur)) },
        { label: f('accountPln'), value: monoValue(carrier.accountPln) },
        { label: f('paymentTerms'), value: paymentTermsValue },
        {
          label: f('insuranceValue'),
          value: marked(
            'insuranceValue',
            <span className="tabular-nums">{formatEur(carrier.insuranceValue)}</span>,
          ),
        },
      ],
    },
    {
      title: t('sections.requiredDocuments'),
      icon: FileCheck2,
      span: 'full',
      rows: [
        { label: t('documents.insurance'), value: filesValue('insurance', true) },
        { label: t('documents.registry'), value: registryValue },
        { label: f('cabotageDe'), value: cabotageValue },
      ],
    },
    {
      title: t('sections.permits'),
      icon: FileBadge,
      rows: [
        {
          label: f('numberOfVehicle'),
          value:
            carrier.numberOfVehicle != null ? (
              <span className="tabular-nums">{carrier.numberOfVehicle}</span>
            ) : (
              emptyValue()
            ),
        },
      ],
    },
    {
      title: t('sections.assignment'),
      icon: UserCog,
      rows: [
        {
          label: f('opiekun'),
          value: textValue(carrier.opiekun?.name ?? carrier.opiekun?.login),
        },
      ],
    },
  ];
}

/** «Niemcy · HRB 19445, Amtsgericht Frankfurt (Oder)» — the country in the UI language. */
function RegistryForeignLine({
  country,
  details,
}: {
  country: string | null;
  details: string | null;
}) {
  const locale = useLocale();
  const line = formatRegistryForeign(country, details, locale);
  return line === '' ? null : <span className="block break-words">{line}</span>;
}

/** The approved files of a category, newest first: «plik · ważny do 01.11.2026». */
function ApprovedFiles({
  docs,
  category,
  dated,
}: {
  docs: readonly CarrierAttachmentDto[];
  category: CarrierAttachmentCategory;
  dated: boolean;
}) {
  const t = useTranslations('carriers.documents');
  const files = currentFilesOf(docs, category);
  if (files.length === 0) {
    return <span className="block text-text-sub">{t('noCurrent')}</span>;
  }
  return (
    <ul className="space-y-0.5">
      {files.map((file) => (
        <li key={file.id} className="break-words">
          {file.fileName}
          {dated && file.expiresAt && (
            <span className="text-text-sub">
              {' · '}
              {t('currentValidUntil', { date: formatWallClockDate(file.expiresAt) })}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
