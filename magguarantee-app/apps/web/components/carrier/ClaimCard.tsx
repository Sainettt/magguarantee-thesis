'use client';

// Phase 3 — list item on `/carrier/claims`. Replaces legacy `.claim-card`
// (`index.html:419-426`).
//
// docs/42 stage 3 (docs/14 §27.7.3): the km line names its numbers
// («Przebieg … km · gwarancja … km»), «Zobacz wyjazd» opens the trip card on
// «Wyjazdy» (only when the list item carries `delegationId`). A link cannot
// sit inside a link, so the card is a «stretched link»: the claim number is
// the main link whose `::after` covers the whole card (`after:absolute
// after:inset-0`, the focus ring is drawn on it — the keyboard still outlines
// the whole card), «Zobacz wyjazd» sits above it (`relative z-10`). The main
// link carries the list's filters (§25.12): «Wstecz» of the detail returns to
// them.
//
// Owner decision 2026-12-11 (docs/14 §27.27.3, decision d): no single amount
// («kalkulacja» / «kwota zatwierdzona») any more — a `<dl>` of the
// `claimMoneyChain` rows, the very labels and figures of the claim page's
// history and of the CSV: Wnioskowano · Po weryfikacji · Zatwierdzono · Kwota
// reklamacji · Zatwierdzono w reklamacji · Razem zatwierdzono. No dates, no
// «w toku» rows — the StatusBadge says the state. The last value is bold in
// its tone; «—» never.
//
// Layout — a CSS grid, DOM order = reading order: number + badge → amounts →
// period + «Zobacz wyjazd» → tractor + km → reklamacja chip. Phone: one
// column, the amounts full width right under the number. `sm+`: two columns,
// the amounts on the right spanning the left column's rows; the divider before
// the tractor row only in the left column.

import { AlertTriangle, ArrowRight, Route } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ClaimListItem } from '@magguarantee/shared';

import { StatusBadge } from '@/components/carrier/StatusBadge';
import { ReklamacjaResolutionChip } from '@/components/claims/ReklamacjaResolutionChip';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import {
  claimMoneyChain,
  claimMoneyValueClass,
  formatClaimMoney,
} from '@/lib/carrier/claimMoneyChain';
import { carrierClaimDetailHref } from '@/lib/carrier/listUrl';
import { delegationOpenHref } from '@/lib/delegations/openParam';
import { formatKm, formatKmWhole } from '@/lib/format/numbers';
import { cn } from '@/lib/utils';

function formatDate(iso: string): string {
  // Wire dates are ISO; trim to dd.mm.yyyy. We deliberately don't pull
  // `date-fns` for one format — `Intl.DateTimeFormat` is built-in.
  try {
    return new Intl.DateTimeFormat('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export interface ClaimCardProps {
  claim: ClaimListItem;
  /** The list's query string (`?status=…`), carried to the detail for its «Wstecz». */
  listSearch?: string;
}

export function ClaimCard({ claim, listSearch = '' }: ClaimCardProps) {
  const t = useTranslations('carrier.claims');
  const tAmounts = useTranslations('carrier.claims.amounts');

  // The list item has no `statusBeforeReklamacja`: while a reklamacja runs the
  // verdict is the `decisionVerdict` fallback (§27.27.11 O2).
  const money = claimMoneyChain(claim);
  // The left column's rows — the amounts span all of them from `sm`.
  const hasChip = claim.reklamacjaSubmitted;

  return (
    <div className="relative mb-3 grid grid-cols-1 gap-y-2 rounded-lg border border-border bg-card p-5 transition-shadow hover:shadow-card sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-6">
      <div className="flex flex-wrap items-center gap-3 sm:col-start-1">
        <Link
          href={carrierClaimDetailHref(claim.nrZgl, listSearch)}
          className="text-[15px] font-extrabold text-text font-mono focus-visible:outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-brand/40"
          aria-label={t('wniosekAria', { nrZgl: claim.nrZgl })}
        >
          {claim.nrZgl}
        </Link>
        <StatusBadge status={claim.status} />
      </div>

      {/* The money chain (§27.27.3) — the same rows as the claim page. */}
      <dl
        aria-label={tAmounts('title')}
        className={cn(
          'sm:col-start-2 sm:row-start-1 sm:min-w-56',
          hasChip ? 'sm:row-span-4' : 'sm:row-span-3',
        )}
      >
        {money.map((row) => (
          <div
            key={row.key}
            className={cn(
              'flex items-baseline justify-between gap-4',
              row.key === 'total' && 'mt-1.5 border-t border-border pt-1.5',
            )}
          >
            <dt className="text-xs text-text-sub">{tAmounts(row.key)}</dt>
            <dd
              className={cn(
                'tabular-nums whitespace-nowrap text-right',
                row.final ? 'text-base' : 'text-sm',
                claimMoneyValueClass(row),
              )}
            >
              {formatClaimMoney(row.amount)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-2 text-sm text-text-sub sm:col-start-1">
        <span>{formatDate(claim.dateStart)}</span>
        <ArrowRight size={12} aria-hidden />
        <span>{formatDate(claim.dateEnd)}</span>
        {claim.delegationId ? (
          <Link
            href={delegationOpenHref(claim.delegationId)}
            className="relative z-10 ml-auto inline-flex items-center gap-1 rounded-sm text-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <Route size={14} aria-hidden="true" />
            {t('viewTrip')}
          </Link>
        ) : null}
      </div>

      {/* The divider only in the left column (`border-t pt-3`); `mt-1` keeps
          the former 12 px above it. */}
      <div className="mt-1 grid grid-cols-1 gap-2 border-t border-border pt-3 text-xs text-text-sub sm:col-start-1 sm:grid-cols-2">
        <div>
          {t('vehicleLabel')}:{' '}
          {/* «WGM1234 · 117»: the plate first (carriers see the side number too). */}
          <VehicleLabel
            layout="inline"
            className="text-text"
            plateNumber={claim.vehiclePlate}
            sideNumber={claim.vehicleSideNumber}
          />
        </div>
        {claim.kmGuaranteed != null && claim.mileage != null && (
          <div className="tabular-nums">
            {t('kmLine', {
              mileage: formatKm(claim.mileage),
              guaranteed: formatKmWhole(claim.kmGuaranteed),
            })}
          </div>
        )}
      </div>

      {/* Reklamacja slot (UPDATE 2026-07-31) — driven by `reklamacjaResolution`,
          not by `reklamacjaSubmitted` alone. Pending keeps the warning-indicator
          recipe verbatim; a DECIDED reklamacja shows the resolution chip in the
          same slot, same size, same 12px icon. Otherwise a claim decided weeks
          ago would keep advertising a complaint that is already closed. */}
      {hasChip ? (
        <div className="mt-1 sm:col-start-1">
          {claim.reklamacjaResolution === null ? (
            <div className="inline-flex items-center gap-1.5 rounded-md bg-warning-bg text-warning-dark dark:bg-warning/15 dark:text-warning px-2 py-1 text-xs font-bold">
              <AlertTriangle size={12} aria-hidden />
              {t('reklamacjaIndicator')}
            </div>
          ) : (
            <ReklamacjaResolutionChip resolution={claim.reklamacjaResolution} className="py-1" />
          )}
        </div>
      ) : null}
    </div>
  );
}
