'use client';

// Phase 3 — claim detail (carrier view). Read-only, with a "Złóż reklamację"
// CTA gated by the SHARED eligibility predicate (`getReklamacjaEligibility` in
// `@magguarantee/shared`, the very helper the api enforces):
//   decided ∧ !reklamacjaSubmitted ∧ maxAmount > 0 ∧ within 48h of the decision.
//
// REWORK 2026-07-31 (docs/14 §"Reklamacja sheet" + §"…outcome block"):
//   - the CTA slot holds the button OR a muted dead-end line OR nothing — never
//     a disabled button (§6.5.13);
//   - a decided reklamacja is invisible in the status (the wniosek rolls back to
//     `statusBeforeReklamacja`), so the outcome lives in <ReklamacjaOutcome>.
//
// docs/42 stage 6 (docs/14 §27.8): «Zobacz wyjazd» →
// `/carrier/delegations?open={id}` beside the period; «Jak liczymy» — a native
// `<details>`, closed: <HoursReadout>, «Podział na tygodnie» (<BreakdownTable>,
// its first / last day strip included), unchanged, only moved; no money rows
// in «Szczegóły»; nothing on the page says «wypłacono».
//
// docs/42 stage 7: the «Data decyzji» row of «Szczegóły» is gone — the history
// dates the FIRST decision (`decidedAt`). The 48 h reklamacja window keeps
// reading `statusChangedAt` (the shared predicate). `allDisabledBody` of the
// breakdown gets <ContactOpiekunLink> (§27.13).
//
// Owner decision 2026-12-11 (docs/14 §27.8 rewritten, §27.27) — the money is a
// CHAIN, no hero: «this much I asked for, this much after the check, the
// decision, the reklamacja, its decision». The header card reads top-down:
// meta (number `h1` + status, period, «Zobacz wyjazd») → «Historia wniosku»
// with the amounts by step (+ «Razem zatwierdzono» after an UZNANA reklamacja;
// `claimMoneyChain`, the very rows of the list card and the CSV) → tractor
// facts → the reklamacja slot. <ReklamacjaOutcome> carries no amount.

import { ArrowLeft, ArrowRight, Clock, Info, MessageSquareWarning, Route } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { getReklamacjaEligibility } from '@magguarantee/shared';

import { BreakdownTable } from '@/components/carrier/BreakdownTable';
import { CarrierDisclosure } from '@/components/carrier/CarrierDisclosure';
import { CarrierPage } from '@/components/carrier/CarrierPage';
import { ClaimHistoryStrip } from '@/components/carrier/ClaimHistoryStrip';
import { ContactOpiekunLink } from '@/components/carrier/ContactOpiekunLink';
import { ReklamacjaOutcome } from '@/components/carrier/ReklamacjaOutcome';
import { ReklamacjaSheet } from '@/components/carrier/ReklamacjaSheet';
import { StatusBadge } from '@/components/carrier/StatusBadge';
import { HoursReadout } from '@/components/claims/HoursReadout';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { VehicleLabel } from '@/components/vehicles/VehicleLabel';
import { carrierClaimsListHref } from '@/lib/carrier/listUrl';
import { carrierNote, decisionNote } from '@/lib/claims/claimNotes';
import { delegationOpenHref } from '@/lib/delegations/openParam';
import { formatKm } from '@/lib/format/numbers';
import { classifyApiError } from '@/lib/api/errors';
import { useClaim } from '@/lib/hooks/useClaims';
import { queryErrorProps } from '@/lib/query/queryErrorProps';
import { cn } from '@/lib/utils';

function formatDate(iso: string | null): string {
  if (!iso) return '—';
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

function formatNum(n: number | null, frac = 0): string {
  if (n == null) return '—';
  return new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: frac,
    maximumFractionDigits: frac,
  }).format(n);
}

function formatEur(n: number | null): string {
  if (n == null) return '—';
  return new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

export default function ClaimDetailPage() {
  const t = useTranslations('carrier.claims');
  const tDetail = useTranslations('carrier.claims.detail');
  const tReklamacja = useTranslations('carrier.reklamacja');
  const params = useParams<{ nrZgl: string }>();
  const nrZgl = decodeURIComponent(params.nrZgl);
  // docs/42 stage 3 (§27.7.3, the §25.12 precedent): the card links here with
  // the list's filters — «Wstecz» takes them back to «Wnioski».
  const backHref = carrierClaimsListHref(useSearchParams().toString());
  const claimQ = useClaim(nrZgl);
  const { data: claim, isLoading } = claimQ;
  const [sheetOpen, setSheetOpen] = useState(false);

  if (isLoading) {
    return (
      <CarrierPage>
        <div className="max-w-5xl">
          <Skeleton className="h-8 w-48 mb-4" />
          <Skeleton className="h-32 w-full" />
        </div>
      </CarrierPage>
    );
  }

  // A failed load (network / 5xx / 403) is NOT "not found" — only a 404 is.
  if (!claim && claimQ.isError && classifyApiError(claimQ.error) !== 'notFound') {
    return (
      <CarrierPage>
        <div className="max-w-5xl">
          <div className="bg-card rounded-lg border border-border">
            <ErrorState {...queryErrorProps(claimQ)} />
          </div>
        </div>
      </CarrierPage>
    );
  }

  if (!claim) {
    return (
      <CarrierPage>
        <div className="max-w-5xl">
          <EmptyState
            title={t('notFoundTitle')}
            message={t('notFoundMessage')}
            action={
              <Link href={backHref}>
                <Button variant="ghost" size="sm">
                  <ArrowLeft size={14} />
                  {t('backToList')}
                </Button>
              </Link>
            }
          />
        </div>
      </CarrierPage>
    );
  }

  // Reklamacja gating — THE shared predicate (never a local re-derivation; the
  // two copies that used to exist had already drifted apart).
  const eligibility = getReklamacjaEligibility(
    {
      status: claim.status,
      origPaymentEur: claim.origPaymentEur,
      paymentEur: claim.paymentEur,
      amountApproved: claim.amountApproved,
      reklamacjaSubmitted: claim.reklamacjaSubmitted,
      statusChangedAt: claim.statusChangedAt,
    },
    new Date(),
  );
  const requestedForHint = claim.origPaymentEur ?? claim.paymentEur;

  // Who wrote what (UWAGI #4): the carrier's own submit note vs myfloat's
  // decision justification — two rows, two treatments, never one «Komentarz».
  const ownNote = carrierNote(claim);
  const myfloatNote = decisionNote(claim);

  // ── The CTA slot (button | muted dead-end line | nothing) ──
  // Same slot for all states so the card's bottom edge never reflows. An
  // already-filed reklamacja renders NOTHING here — the outcome block is the
  // explanation.
  const reklamacjaSlot = eligibility.canFile ? (
    <Button type="button" size="sm" onClick={() => setSheetOpen(true)}>
      <MessageSquareWarning size={14} />
      {tDetail('submitReklamacja')}
    </Button>
  ) : eligibility.blockedReason === 'WINDOW_EXPIRED' ? (
    <p className="inline-flex items-center gap-1.5 text-xs text-text-sub">
      <Clock size={12} aria-hidden />
      {tReklamacja('deadlinePassed')}
    </p>
  ) : eligibility.blockedReason === 'NO_DELTA' ? (
    <p
      className="inline-flex items-center gap-1.5 text-xs text-text-sub"
      title={tReklamacja('noDeltaTitle', {
        requested: formatEur(requestedForHint),
        // Derived from the shared ceiling so the printed pair always explains
        // the verdict (a rejected wniosek counts as «paid 0» by definition,
        // whatever a stale `amountApproved` says).
        paid: formatEur(requestedForHint - eligibility.maxAmount),
      })}
    >
      <Info size={12} aria-hidden />
      {/* Two copies: «paid covers the whole request» reads absurdly when
          nothing was ever requested (guarantee met ⇒ origPaymentEur = 0). */}
      {requestedForHint > 0
        ? tReklamacja('noDelta')
        : tReklamacja('noDeltaZero')}
    </p>
  ) : null;

  return (
    <CarrierPage>
      <div className="max-w-5xl">
        <div className="mb-4">
          <Link
            href={backHref}
            className="inline-flex items-center gap-1 text-sm text-text-sub hover:text-text"
          >
            <ArrowLeft size={14} />
            {t('backToList')}
          </Link>
        </div>

        <div className="bg-card rounded-lg border border-border p-6 mb-6">
          {/* 1 — Meta (§27.8): the number is the page's `h1` (<CarrierPage>
              has none), the status beside it; the period and «Zobacz wyjazd»
              under it. No money here — the amounts are the history below. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-lg font-extrabold font-mono text-text">{claim.nrZgl}</h1>
            <StatusBadge status={claim.status} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-sub">
            <span className="inline-flex items-center gap-1.5">
              <span>{formatDate(claim.dateStart)}</span>
              <ArrowRight size={12} aria-hidden />
              <span>{formatDate(claim.dateEnd)}</span>
            </span>
            {/* §27.8 — the trip this claim was filed for, beside the period. */}
            {claim.delegationId ? (
              <Link
                href={delegationOpenHref(claim.delegationId)}
                className="inline-flex items-center gap-1 rounded-sm text-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <Route size={14} aria-hidden="true" />
                {t('viewTrip')}
              </Link>
            ) : null}
          </div>

          {/* 2 — «Historia wniosku» with the amounts by step (+ «Razem
              zatwierdzono»), its own visible `h2` (§27.27.2 c). */}
          <ClaimHistoryStrip claim={claim} className="mt-4 border-t border-border pt-4" />

          {/* 3 — Vehicle facts — vehicle label / mileage / km guaranteed in a
              single wrap-friendly row, label-muted + value-bold. */}
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-4 text-sm">
            <div>
              <span className="text-text-sub">{tDetail('vehiclePlate')}:</span>{' '}
              {/* «WGM1234 · 117»: the snapshot plate (the legal value) first, the
                  side number (live) beside it. */}
              <VehicleLabel
                layout="inline"
                className="text-text"
                plateNumber={claim.vehiclePlateSnapshot}
                sideNumber={claim.vehicle?.sideNumber}
              />
            </div>
            <div>
              <span className="text-text-sub">{tDetail('mileage')}:</span>{' '}
              <b className="font-semibold text-text tabular-nums">
                {/* Fractional since docs/34 (board sums): «3241,5» — §23.1. */}
                {formatKm(claim.mileage)} km
              </b>
            </div>
            <div>
              <span className="text-text-sub">{tDetail('kmGuaranteed')}:</span>{' '}
              <b className="font-semibold text-text tabular-nums">
                {formatNum(claim.kmGuaranteed)} km
              </b>
            </div>
          </div>

          {/* 4 — the reklamacja slot: the button, a dead-end line or nothing. */}
          {reklamacjaSlot && (
            <div className="mt-6 flex items-center justify-end">
              {reklamacjaSlot}
            </div>
          )}
        </div>

        <div className="bg-card rounded-lg border border-border p-6 mb-6">
          <h2 className="text-sm font-bold uppercase tracking-wider text-text-sub mb-4">
            {tDetail('details')}
          </h2>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-text-sub">{tDetail('submittedAt')}</dt>
              <dd className="mt-0.5 text-text">{formatDate(claim.createdAt)}</dd>
            </div>
            {/* No money rows here (§27.8): the amounts are the chain of the
                history above. No «Data decyzji» either (stage 7): the history
                dates the decision. */}
            {claim.orderNumber && (
              <div>
                <dt className="text-text-sub">{tDetail('orderNumber')}</dt>
                <dd className="mt-0.5 font-mono text-text">
                  {claim.orderNumber}
                </dd>
              </div>
            )}
            {claim.orderDate && (
              <div>
                <dt className="text-text-sub">{tDetail('orderDate')}</dt>
                <dd className="mt-0.5 text-text">{formatDate(claim.orderDate)}</dd>
              </div>
            )}
            {/* Row 6 — «Twój komentarz»: the carrier's OWN submit note, plain. */}
            {ownNote != null && (
              <div className="sm:col-span-2">
                <dt className="text-text-sub">{tDetail('comment')}</dt>
                <dd className="mt-0.5 text-text whitespace-pre-wrap">
                  {ownNote}
                </dd>
              </div>
            )}
            {/* Row 6b — myfloat's justification of the decision: «Uzasadnienie
                myfloat» (accepted) / «Powód odrzucenia» (rejected), by the
                pre-reklamacja verdict while a reklamacja is open. On the muted
                quoted surface so it never reads as the carrier's own text. */}
            {myfloatNote != null && (
              <div className="sm:col-span-2">
                <dt className="text-text-sub">{tDetail(myfloatNote.labelKey)}</dt>
                <dd className="mt-1 whitespace-pre-wrap rounded-md bg-input/40 p-3 text-text">
                  {myfloatNote.text}
                </dd>
              </div>
            )}
            {/* Former rows 7–8 (reklamacja text / response) REMOVED 2026-07-31 —
                they live in <ReklamacjaOutcome> below, once. */}
          </dl>
        </div>

        {/* «Jak liczymy» (§27.8) — closed by default; the content as it was,
            only moved: the counted hours, then the weekly breakdown (its first
            / last day strip included). */}
        <CarrierDisclosure
          className={cn(
            // The outcome card follows this one — keep them apart.
            claim.reklamacjaSubmitted && 'mb-6',
          )}
          summary={tDetail('howWeCount')}
        >
          <HoursReadout
            rawTotalDays={claim.breakdown?.rawTotalDays ?? null}
            totalDays={claim.breakdown?.totalDays ?? null}
          />
          {claim.breakdown ? (
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-text-sub mb-2">
                {tDetail('weeklyBreakdown')}
              </h3>
              <BreakdownTable
                breakdown={claim.breakdown}
                allDisabledAction={<ContactOpiekunLink />}
              />
            </div>
          ) : null}
        </CarrierDisclosure>

        {/* Reklamacja outcome — the ONLY place the outcome is visible (the status
            badge above says nothing about it by design). */}
        <ReklamacjaOutcome claim={claim} />

        <ReklamacjaSheet
          open={sheetOpen}
          claim={claim}
          onClose={() => setSheetOpen(false)}
        />
      </div>
    </CarrierPage>
  );
}
