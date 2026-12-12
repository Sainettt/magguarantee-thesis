'use client';

// «Przewoźnik» — a `<SearchSelect>` over EVERY live carrier of the caller's
// scope (docs/41 §4.3, docs/14 §26.7). Used by the fleet create forms (tractor,
// trailer, driver — docs/41 stage 4) where the carrier is picked freely; it
// replaced the native `<Select>` fed by `GET /carriers?limit=200` (carriers
// past the 200th were missing).
//
// It owns its data: `useCarrierLookups` runs only while the picker is mounted
// — the create form is open with a free carrier choice — and re-reads the list
// on each mount (one GET per open; the cached rows show meanwhile). The live
// `carrier` / `vehicle` topics refresh it in other tabs (`lib/live/topics.ts`).
//
// Options: `carrierOptions` (`lib/search/options/carrierOption.ts`) — firma,
// «login · NIP …», the static «Do uzupełnienia» badge in the open list only
// (SS9). The api's order is kept. A required field: no «—» row, the empty
// trigger reads «Wybierz…» (SS3).
//
// The host wires it to RHF through a `Controller` (docs/14 §26.9): the ref
// lands on the trigger, so `setFocus` / `onInvalidToast` focus it. Its label is
// the `<FormField htmlFor={id}>` one (`id="${id}-label"`, §26.5).
//
// docs/41 stage 5c — the «Przewoźnik» FILTERS of «Pojazdy», «Naczepy» and
// «Kierowcy» use it too (they read `/carriers?limit=200` before, which cut the
// list at 200): `allLabel` adds the pinned «Wszyscy przewoźnicy» row with
// `value=""` (SS3), `ariaLabel` names a trigger without a visible label.

import { useTranslations } from 'next-intl';
import { forwardRef, useMemo } from 'react';

import { PendingDataBadge } from '@/components/fleet/PendingDataBadge';
import { SearchSelect, type SearchSelectOption } from '@/components/ui/SearchSelect';
import { useCarrierLookups } from '@/lib/hooks/useLookups';
import { carrierOptions } from '@/lib/search/options/carrierOption';

export interface CarrierSelectProps {
  /** The trigger id — `htmlFor` of the field's label. */
  id: string;
  /** The carrier id; `''` — none picked yet. */
  value: string;
  /** On a pick only (SS2). */
  onChange: (carrierId: string) => void;
  onBlur?: () => void;
  invalid?: boolean;
  /** `aria-describedby` of the trigger — the error id first. */
  describedBy?: string;
  className?: string;
  /** Filters: the pinned «all» row with `value=""` (SS3); forms leave it out. */
  allLabel?: string;
  /** Filters: names a trigger without a visible label. */
  ariaLabel?: string;
}

export const CarrierSelect = forwardRef<HTMLButtonElement, CarrierSelectProps>(
  function CarrierSelect(
    { id, value, onChange, onBlur, invalid, describedBy, className, allLabel, ariaLabel },
    ref,
  ) {
    const t = useTranslations('searchSelect');
    const carriersQ = useCarrierLookups();
    // Memoized: the picker caches the search texts by the array's identity.
    const options = useMemo<SearchSelectOption[]>(() => {
      const carriers = carrierOptions(carriersQ.data ?? [], {
        nip: (nip) => t('nip', { nip }),
        pendingBadge: <PendingDataBadge />,
      });
      return allLabel === undefined
        ? carriers
        : [{ value: '', label: allLabel, pinned: true }, ...carriers];
    }, [carriersQ.data, t, allLabel]);
    // A failed re-read with rows in the cache keeps the rows.
    const failed = carriersQ.isError && carriersQ.data === undefined;

    return (
      <SearchSelect
        ref={ref}
        id={id}
        value={value}
        onChange={(carrierId) => onChange(carrierId)}
        onBlur={onBlur}
        options={options}
        searchPlaceholder={t('carrierSearch')}
        loading={carriersQ.isPending}
        error={failed}
        onRetry={() => void carriersQ.refetch()}
        invalid={invalid}
        describedBy={describedBy}
        ariaLabel={ariaLabel}
        className={className}
      />
    );
  },
);

export default CarrierSelect;
