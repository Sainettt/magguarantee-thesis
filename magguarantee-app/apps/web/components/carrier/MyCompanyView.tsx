'use client';

// «Moja firma» — the body of `/carrier/company` (docs/14 §27.12, docs/42 §6.1
// п. 10, stage 7): the carrier's own company as myfloat keeps it, read-only.
// Mounted only for a carrier with an own company (`canReadMyCarrier`); the
// page shows the admin preview instead, so `GET /carriers/me` never fires for
// him.
//
// What goes where is `myCompanySections` (lib/carrier/myCompanySections.ts):
// Firma · Kontakt · Finanse · Twój opiekun · Flota, drawn by the shared
// <EntityDetailSections> (the §6.4 «EntityDetail» recipe, `h2` under the
// page's `h1`) with the `entity-detail-values` helpers. A field waiting for
// myfloat shows the static «Do uzupełnienia» instead of its value; with any
// such field the warning block «Część danych czeka…» + <ContactOpiekunLink>
// stands above the sections.
//
// States (§27.12, §27.15.3): skeleton — every section with four `h-5` rows;
// a failed read — <ErrorState> with retry; a failed refetch over data on
// screen — the «stale» banner above it.

import {
  Banknote,
  Building2,
  ChevronRight,
  Headset,
  PencilLine,
  Truck,
  User,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { OpiekunContact } from '@/components/carrier/OpiekunContactCard';
import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import {
  EntityDetailSections,
  type EntityDetailRow,
  type EntityDetailSection,
} from '@/components/ui/EntityDetailModal';
import { emptyValue, monoValue, textValue } from '@/components/ui/entity-detail-values';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  myCompanySections,
  type MyCompanyRegistry,
  type MyCompanyRow,
  type MyCompanySectionKey,
  type MyCompanyValue,
} from '@/lib/carrier/myCompanySections';
import { formatRegistryForeign } from '@/lib/carriers/registryCountries';
import { formatEur } from '@/lib/format/numbers';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

const SECTION_ICON: Record<MyCompanySectionKey, LucideIcon> = {
  company: Building2,
  contact: User,
  finance: Banknote,
  opiekun: Headset,
  fleet: Truck,
};

/** The skeleton: the five sections, four rows each (§27.12). */
function MyCompanySkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="rounded-xl border border-border/60 bg-card p-5">
          <Skeleton className="mb-4 h-3 w-24" />
          <div className="space-y-3">
            {[0, 1, 2, 3].map((j) => (
              <Skeleton key={j} className="h-5 w-full" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** «CEIDG» / «KRS» / «Rejestr zagraniczny — Niemcy» + the details line. */
function RegistryValue({ registry }: { registry: MyCompanyRegistry | null }) {
  const t = useTranslations();
  const locale = useLocale();
  if (registry === null) return emptyValue();
  if (registry.kind !== 'foreign') {
    return <span>{t(`carriers.documents.${registry.labelKey}`)}</span>;
  }
  // The country in the UI language; the details as typed (trimmed).
  const country = formatRegistryForeign(registry.country, null, locale);
  const details = formatRegistryForeign(null, registry.details, locale);
  return (
    <span className="block">
      <span className="block">
        {country
          ? t('carrier.company.registryForeign', { country })
          : t('carriers.documents.registryForeign')}
      </span>
      {details ? <span className="block break-words text-text-sub">{details}</span> : null}
    </span>
  );
}

/** A fleet row — the whole line links to its «Flota» tab. */
function FleetRowLink({
  label,
  count,
  href,
  pending,
}: {
  label: string;
  count: number;
  href: string;
  pending: number;
}) {
  return (
    <Link
      href={href}
      className="-mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 hover:bg-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="truncate text-sm font-medium text-text-sub">{label}</span>
        <span className="text-sm font-semibold tabular-nums text-text">{count}</span>
      </span>
      {pending > 0 ? <PendingDataBadge /> : null}
      <ChevronRight size={16} className="shrink-0 text-text-sub" aria-hidden />
    </Link>
  );
}

export function MyCompanyView() {
  const t = useTranslations();
  const carrierQ = useMyCarrier();
  const carrier = carrierQ.data;

  if (carrierQ.isLoading) {
    return (
      <div className="mt-6" aria-busy="true">
        <MyCompanySkeleton />
      </div>
    );
  }

  if (!carrier) {
    return (
      <div className="mt-6 rounded-lg border border-border bg-card">
        <ErrorState {...queryErrorProps(carrierQ)} />
      </div>
    );
  }

  const model = myCompanySections(carrier);

  const plainValue = (value: MyCompanyValue): ReactNode => {
    switch (value.kind) {
      case 'text':
        return textValue(value.text);
      case 'mono':
        return monoValue(value.text);
      case 'phone':
        return value.text && value.href ? (
          <a
            href={value.href}
            className="rounded-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          >
            {value.text}
          </a>
        ) : (
          textValue(value.text)
        );
      case 'eur':
        return <span className="tabular-nums">{formatEur(value.amount)}</span>;
      case 'registry':
        return <RegistryValue registry={value.registry} />;
      case 'pending':
        return <PendingDataBadge />;
      case 'opiekun':
      case 'fleet':
        // Whole rows of their own (below).
        return emptyValue();
    }
  };

  const toRow = (row: MyCompanyRow, sectionTitle: string): EntityDetailRow => {
    const { value } = row;
    if (value.kind === 'opiekun') {
      return value.opiekun
        ? {
            label: sectionTitle,
            value: (
              <OpiekunContact
                name={value.opiekun.name}
                email={value.opiekun.email}
                company={value.company}
              />
            ),
            fullWidth: true,
          }
        : // No opiekun (decision Y6): «—», no fallback address.
          { label: t(row.labelKey), value: emptyValue() };
    }
    if (value.kind === 'fleet') {
      return {
        label: t(row.labelKey),
        value: (
          <FleetRowLink
            label={t(row.labelKey)}
            count={value.count}
            href={value.href}
            pending={value.pending}
          />
        ),
        fullWidth: true,
      };
    }
    return { label: t(row.labelKey), value: plainValue(value) };
  };

  const sections: EntityDetailSection[] = model.sections.map((section) => {
    const title = t(section.titleKey);
    return {
      title,
      icon: SECTION_ICON[section.key],
      rows: section.rows.map((row) => toRow(row, title)),
    };
  });

  return (
    <div className="mt-6 space-y-4">
      {carrierQ.isError ? (
        <ErrorState variant="banner" {...queryErrorProps(carrierQ)} />
      ) : null}
      {model.pendingNotice ? (
        <div
          role="status"
          className="flex gap-3 rounded-lg border border-warning/40 bg-warning-bg/30 p-4 dark:bg-warning/10"
        >
          <PencilLine
            size={16}
            className="mt-0.5 shrink-0 text-warning-dark dark:text-warning"
            aria-hidden
          />
          <div className="min-w-0">
            <p className="text-sm text-text">{t('carrier.company.pendingNotice')}</p>
            <ContactOpiekunLink className="mt-1" />
          </div>
        </div>
      ) : null}
      <EntityDetailSections sections={sections} headingLevel={2} />
    </div>
  );
}
