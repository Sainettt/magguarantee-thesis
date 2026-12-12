'use client';

// Phase 6.x — admin all-access "Wyjazdy" view.
//
// Admin is all-access on `GET /delegations` (no server-side scope), so this
// list is unbounded — hence a light filter bar + cursor pagination (mirrors
// the audit-log page, Phase 4.5). The presentation is the SHARED
// <DelegationsTable> (same columns + clickable row → read-only
// <DelegationDetailModal>) that planista / dyspozytor / carrier already see.
//
// Filter bar maps to existing `DelegationFilters` fields:
//   • status   — <SearchSelect> over the four DelegationStatus values + «Anulowane
//                automatycznie» (docs/33 decisions 26 / 32: `status=anulowany
//                &cancelReason=auto_stale` — the admin gets no auto-cancel
//                e-mail, this is where he finds what to restore). The status
//                lives in the URL (`?status=…[&cancelReason=auto_stale]`,
//                §15.2 `router.replace`), so that view can be linked; see
//                `lib/delegations/adminStatusFilter.ts`; «Wszystkie statusy»
//                is a pinned row with `value=""` (docs/41 stage 5c, SS3),
//   • q         — free-text substring (carrier login/name, plate, side number;
//                 no carrier autocomplete is wired in the web app yet), and
//   • from/to   — date-range pair. The API filter is typed `IsoDateTime`, so a
//                 `YYYY-MM-DD` <input type="date"> value is widened to a full
//                 ISO datetime (from → start-of-day, to → end-of-day).
//
// Default = show everything (no pre-filter). Read-only rows — a row opens
// a VIEW modal; there are no mutation controls in the list (status changes are
// a weryfikator concern, Phase 7). The one exception lives in the card footer:
// «Przywróć» for an auto-cancelled wyjazd (docs/14 §22.3, `delegations.restore`).

import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import {
  formatVehicleLabel,
  type DelegationFilters,
  type DelegationStatus,
} from '@magguarantee/shared';

import { CursorPager } from '@/components/ui/CursorPager';
import { Input } from '@/components/ui/Input';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { DelegationsTable } from '@/components/delegations/DelegationsTable';
import {
  AUTO_CANCELLED_FILTER,
  adminDelegationStatusQuery,
  parseAdminDelegationStatusFilter,
  withAdminDelegationStatusFilter,
  type AdminDelegationStatusFilter,
} from '@/lib/delegations/adminStatusFilter';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { useDelegations } from '@/lib/hooks/useDelegations';
import { queryErrorProps } from '@/lib/query/queryErrorProps';

const STATUSES: readonly DelegationStatus[] = [
  'zgloszony',
  'w_trasie',
  'zjechal',
  'anulowany',
];

/** Widen a `YYYY-MM-DD` date-input value to a full ISO datetime. The API's
 *  `from`/`to` filters are `IsoDateTime`; we anchor `from` at start-of-day and
 *  `to` at end-of-day so an inclusive single-day range still matches. */
function toIsoStart(date: string): string | undefined {
  return date ? `${date}T00:00:00.000Z` : undefined;
}
function toIsoEnd(date: string): string | undefined {
  return date ? `${date}T23:59:59.999Z` : undefined;
}

export function DelegationsView() {
  const t = useTranslations('delegations.admin');
  const tStatus = useTranslations('carrier.delegations.status');
  const tA11y = useTranslations('fleet.a11y');

  const statusOptions = useMemo<SearchSelectOption[]>(
    () => [
      { value: '', label: t('filters.allStatuses'), pinned: true },
      ...STATUSES.map((s) => ({ value: s, label: tStatus(s) })),
      // docs/33 decision 26 — status=anulowany&cancelReason=auto_stale.
      { value: AUTO_CANCELLED_FILTER, label: t('filters.autoCancelled') },
    ],
    [t, tStatus],
  );

  // URL-backed status (docs/33 decision 26 — «Anulowane automatycznie»).
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const status = parseAdminDelegationStatusFilter(searchParams);
  const setStatus = useCallback(
    (next: AdminDelegationStatusFilter) => {
      const qs = withAdminDelegationStatusFilter(
        searchParams.toString(),
        next,
      ).toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<string[]>([]);

  const debouncedQ = useDebouncedValue(q, 300);

  const filters: DelegationFilters = useMemo(
    () => ({
      limit: 50,
      ...adminDelegationStatusQuery(status),
      q: debouncedQ.trim().length >= 1 ? debouncedQ.trim() : undefined,
      from: toIsoStart(from),
      to: toIsoEnd(to),
      cursor,
    }),
    [status, debouncedQ, from, to, cursor],
  );

  const delegationsQ = useDelegations(filters);
  const { data, isLoading } = delegationsQ;

  const resetCursor = () => {
    setCursor(undefined);
    setCursorStack([]);
  };

  const hasActiveFilters = Boolean(
    status || debouncedQ.trim().length >= 1 || from || to,
  );

  const clearFilters = () => {
    setStatus('');
    setQ('');
    setFrom('');
    setTo('');
    resetCursor();
  };

  const nextPage = () => {
    if (!data?.nextCursor) return;
    setCursorStack((s) => [...s, cursor ?? '']);
    setCursor(data.nextCursor);
  };
  const prevPage = () => {
    setCursorStack((s) => {
      if (s.length === 0) return s;
      const next = [...s];
      const prev = next.pop();
      setCursor(prev || undefined);
      return next;
    });
  };

  return (
    <section className="px-4 sm:px-6 lg:px-10 xl:px-12 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-extrabold tracking-tight text-text">
          {t('title')}
        </h1>
        <p className="mt-1 text-sm text-text-sub">{t('subtitle')}</p>
      </header>

      <div className="flex flex-wrap gap-3 mb-4 p-3 border border-border bg-input rounded-lg">
        <SearchSelect
          id="admin-delegations-status-filter"
          ariaLabel={t('filters.status')}
          className="h-10 sm:max-w-[12rem] flex-1 min-w-[160px]"
          value={status}
          onChange={(next) => {
            setStatus(next as AdminDelegationStatusFilter);
            resetCursor();
          }}
          options={statusOptions}
        />
        <Input
          type="search"
          className="h-10 sm:max-w-[16rem] flex-1 min-w-[180px]"
          placeholder={t('filters.searchPlaceholder')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            resetCursor();
          }}
          aria-label={t('filters.search')}
        />
        <Input
          type="date"
          className="h-10 sm:max-w-[10rem]"
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            resetCursor();
          }}
          aria-label={t('filters.dateFrom')}
        />
        <Input
          type="date"
          className="h-10 sm:max-w-[10rem]"
          value={to}
          onChange={(e) => {
            setTo(e.target.value);
            resetCursor();
          }}
          aria-label={t('filters.dateTo')}
        />
      </div>

      <DelegationsTable
        rows={data?.items ?? []}
        isLoading={isLoading}
        {...queryErrorProps(delegationsQ)}
        namespace="delegations.admin.table"
        // docs/14 §22.1 U6 — internal role: «Po terminie przerwy» + GPS number.
        audience="internal"
        hasActiveFilters={hasActiveFilters}
        onClearFilters={clearFilters}
        rowAriaLabel={(r) =>
          tA11y('showDelegationDetails', {
            name: r.vehicle ? formatVehicleLabel(r.vehicle) : '—',
          })
        }
      />

      {(data?.nextCursor || cursorStack.length > 0) && (
        <CursorPager
          onPrev={prevPage}
          onNext={nextPage}
          canPrev={cursorStack.length > 0}
          canNext={Boolean(data?.nextCursor)}
        />
      )}
    </section>
  );
}
