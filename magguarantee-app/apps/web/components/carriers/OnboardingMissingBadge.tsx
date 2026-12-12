// Phase 3.2 (rewritten after `Carrier.onboardingStatus` was dropped) —
// onboarding-completeness chips of a carrier.
//
// Returns `null` when the carrier's onboarding is complete (hasVehicle &&
// hasTrailer && hasDriver) — 95%+ of rows are healthy, so absence-of-badge
// remains the implicit "all good" signal, same convention as the old single-
// status badge.
//
// When incomplete, renders one chip per missing entity (vehicle / trailer /
// driver). Each chip uses the existing `onboarding-pending` Badge variant
// introduced in Phase 3.2 — same warning-orange surface, icon + word do the
// disambiguation, not color.
//
// Two faces (docs/14 §19.9.4, §19.9.7):
//   - no `onSelect` (the carriers table, a viewer without `fleet.write`) — a
//     static status <Badge>, exactly as before;
//   - `onSelect` (the carrier card, with `fleet.write`) — each chip is a
//     <button> on the same surface with a trailing «+»: a click opens the
//     create form of THAT entity for THIS carrier. Its accessible name starts
//     with the visible text (WCAG 2.5.3): «Brak: Ciągnik — Dodaj ciągnik».
//
// Per docs/14-design-system.md § Phase 3.2 #3, updated for the derived
// `Carrier.onboarding` block (see packages/shared/src/schemas/carriers.ts).

import { Container, Plus, Truck, UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ComponentType, SVGProps } from 'react';
import type { OnboardingDto } from '@magguarantee/shared';

import { Badge, badgeSurfaceClassName } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

import { missingFleetEntities, type MissingFleetEntity } from './onboardingMissing';

interface Props {
  onboarding: OnboardingDto;
  /** Makes every chip a button opening that entity's create form (§19.9.2). */
  onSelect?: (entity: MissingFleetEntity) => void;
}

const ICONS: Record<
  MissingFleetEntity,
  ComponentType<SVGProps<SVGSVGElement> & { size?: number }>
> = {
  vehicle: Truck,
  trailer: Container,
  driver: UserRound,
};

export function OnboardingMissingBadge({ onboarding, onSelect }: Props) {
  const t = useTranslations();

  // No chips for healthy rows — absence is the signal (and, defensively, none
  // when `isComplete` is false but no single flag is).
  const missing = missingFleetEntities(onboarding);
  if (missing.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={t('onboardingMissing.groupLabel')}
      className="flex flex-wrap gap-1"
    >
      {missing.map((entity) => {
        const Icon = ICONS[entity];
        const label = t(`onboardingMissing.${entity}`);
        if (onSelect) {
          return (
            <button
              key={entity}
              type="button"
              onClick={() => onSelect(entity)}
              aria-label={`${label} — ${t(`onboardingMissing.addAction.${entity}`)}`}
              className={cn(
                // The Phase 3.2 #3 pill (uppercase, nowrap) at button size.
                'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-bold uppercase tracking-wide whitespace-nowrap',
                badgeSurfaceClassName('onboarding-pending'),
                'cursor-pointer transition-colors hover:bg-warning/20 dark:hover:bg-warning/25',
                'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/25',
                'max-sm:min-h-11',
              )}
            >
              <Icon size={12} aria-hidden="true" />
              {label}
              <Plus size={12} aria-hidden="true" />
            </button>
          );
        }
        return (
          <Badge
            key={entity}
            variant="onboarding-pending"
            // The chip is purely informational — `aria-label` carries the
            // full word so screen-reader users don't need to interpret the
            // icon. Icon is decorative.
            aria-label={label}
            // Match the spec recipe used by the old badge so visual density
            // matches the table row design (rounded-full, uppercase 11px,
            // whitespace-nowrap so the chip never breaks mid-word).
            className="rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide whitespace-nowrap gap-1"
          >
            <Icon size={11} aria-hidden="true" />
            {label}
          </Badge>
        );
      })}
    </div>
  );
}
