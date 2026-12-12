'use client';

// The «Flota» strip of the carrier card (docs/14 §19.11.2): Ciągniki · Naczepy
// · Kierowcy as outline buttons, each with its count (rows of the per-carrier
// list, «100+» past the page) and its «✎ n» marker (`pendingFleet`). A click
// opens the fleet dialog on that tab — the host's `onOpen`.
//
// Lives in the card header's `headerExtra` slot (`EntityDetailModal`, §6.3) —
// pinned, never in the footer (one primary action there, §6.6). The data comes
// from the host's `useCarrierFleet(carrier.id, { enabled: open })`, which the
// fleet dialog shares. A type without `<type>.read` has no button; with none
// readable the strip renders nothing (`carrierFleetStripVisible`).
//
// The decisions (order, rights, count states, names) live in
// `carrierFleetStripModel.ts`.

import { Container, Truck, UserRound, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import type { CarrierDto } from '@magguarantee/shared';

import { PendingCount } from '@/components/fleet/PendingCount';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import type { CarrierFleet, CarrierFleetType } from '@/lib/hooks/useCarrierFleet';

import { carrierFleetStripEntries } from './carrierFleetStripModel';

/** The same icons as the fleet chips (`OnboardingMissingBadge`). */
const FLEET_ICON: Record<CarrierFleetType, LucideIcon> = {
  vehicles: Truck,
  trailers: Container,
  drivers: UserRound,
};

export interface CarrierFleetStripProps {
  /** The carrier whose fleet it is — for the `pendingFleet` markers. */
  carrier: Pick<CarrierDto, 'pendingFleet'>;
  /** `useCarrierFleet(carrier.id, { enabled: open })` of the host. */
  fleet: CarrierFleet;
  /** Opens the fleet dialog on this tab. */
  onOpen: (tab: CarrierFleetType) => void;
}

export function CarrierFleetStrip({ carrier, fleet, onOpen }: CarrierFleetStripProps) {
  const t = useTranslations();
  const labelId = useId();
  const entries = carrierFleetStripEntries(t, fleet, carrier.pendingFleet);
  if (entries.length === 0) return null;

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-wrap items-center gap-2">
      <span
        id={labelId}
        className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-sub"
      >
        {t('carrierFleet.strip')}
      </span>
      {entries.map(({ type, label, count, pending, ariaLabel }) => {
        const Icon = FLEET_ICON[type];
        return (
          <Button
            key={type}
            type="button"
            variant="outline"
            size="sm"
            className="max-sm:min-h-11"
            aria-label={ariaLabel}
            onClick={() => onOpen(type)}
          >
            <Icon size={14} aria-hidden />
            {/* One run, so the count's `ml-1` and the marker's `ml-1.5` space
                them as on a tab — not the button's `gap-2`. */}
            <span className="inline-flex items-center">
              {label}
              {count.kind === 'shown' ? (
                <span className="ml-1 tabular-nums text-text-sub">{count.text}</span>
              ) : count.kind === 'loading' ? (
                <Skeleton aria-hidden className="ml-1 inline-block h-3.5 w-4" />
              ) : null}
              <PendingCount count={pending} />
            </span>
          </Button>
        );
      })}
    </div>
  );
}
