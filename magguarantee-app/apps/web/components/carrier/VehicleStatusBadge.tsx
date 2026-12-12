'use client';

// Vehicle-status rework, Step 5 — <VehicleStatusBadge>. Sibling of the
// claim/delegation <StatusBadge>, mapping the DELEGATION-driven vehicle
// lifecycle status (six values) to a <Badge> composition per
// docs/14-design-system.md §6.3.6.
//
// Meaning never rides on hue alone: every state carries an icon + text label,
// and a day-range `title` / `aria-label` tooltip (`role="img"` accessible name)
// so colour-blind + screen-reader users get the full window. The three grey
// states are separated on non-hue channels (fill · border · icon):
//   - `stojaca`     — neutral, calmly parked: SOLID soft fill, solid border,
//                     CircleParking;
//   - `bez_wyjazdu` — no completed wyjazd yet, so no idle clock (2026-11-12):
//                     TRANSPARENT fill, SOLID border, CircleDashed — calm, not
//                     an alert;
//   - `wylaczona`   — muted, manually switched off: TRANSPARENT fill, DASHED
//                     border, PowerOff.
//
// ZERO new palette tokens (§6.3.6): each treatment composes existing semantic
// tokens (or an existing token at reduced opacity), matching the claim
// status-map recipe (`bg-*/15 text-* border-*/30`). Reuses the shared <Badge>
// primitive; `cn`/twMerge resolves the base `font-bold` → the §6.3.6
// `font-medium` and swaps the muted fill for the per-status tone.
//
// docs/42 stage 6 (docs/14 §27.10) — `audience`: `'internal'` (default, every
// internal screen — today's output) | `'carrier'` (passed explicitly by the
// carrier portal only, never inferred). The carrier reads `do_usuniecia` as
// «Stoi od 29+ dni» — warning like «Długo stojąca», `CalendarClock` (Y1) — and
// «Z wyjazdem» with his own `title`; the keys come from
// `lib/carrier/vehicleStatusAudience.ts`.

import {
  CalendarClock,
  CircleDashed,
  CircleParking,
  PauseCircle,
  PowerOff,
  Trash2,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { VehicleLifecycleStatus } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import {
  vehicleStatusTextKeys,
  type VehicleStatusAudience,
} from '@/lib/carrier/vehicleStatusAudience';
import { cn } from '@/lib/utils';

export type { VehicleStatusAudience } from '@/lib/carrier/vehicleStatusAudience';

interface StatusMeta {
  icon: LucideIcon;
  /** §6.3.6 tone classes (semantic tokens only, some at reduced opacity). */
  className: string;
  /** Whether an idle clock runs (so `daysSinceReturn` can enrich the tooltip). */
  hasClock: boolean;
}

const META: Record<VehicleLifecycleStatus, StatusMeta> = {
  aktywna: {
    icon: Truck,
    className: 'bg-success/15 text-success border-success/30',
    hasClock: false,
  },
  bez_wyjazdu: {
    // Calm — the truck simply has not completed its first wyjazd, so the idle
    // clock has not started (2026-11-12). A hollow chip with a SOLID border:
    // no fill (vs the filled `stojaca`), solid border (vs the dashed
    // `wylaczona`).
    icon: CircleDashed,
    className: 'bg-transparent text-text-sub border-border',
    hasClock: false,
  },
  stojaca: {
    // Neutral / calm — a SOLID soft chip with a solid border (§6.3.6). Never
    // amber (that meaning migrated to «Długo stojąca» / `nieaktywna`).
    icon: CircleParking,
    className: 'bg-input text-text-sub border-border',
    hasClock: true,
  },
  nieaktywna: {
    icon: PauseCircle,
    className: 'bg-warning/15 text-warning border-warning/30',
    hasClock: true,
  },
  do_usuniecia: {
    icon: Trash2,
    className: 'bg-danger/15 text-danger border-danger/30',
    hasClock: true,
  },
  wylaczona: {
    // Muted / off — a TRANSPARENT hollow chip with a DASHED border (§6.3.6),
    // reading unmistakably as manual deactivation, distinct from the solid
    // "parked-and-resting" `stojaca` chip.
    icon: PowerOff,
    className: 'bg-transparent text-text-sub border-dashed border-border',
    hasClock: false,
  },
};

/**
 * The carrier's «Stoi od 29+ dni» (§27.10, Y1): the warning tone of «Długo
 * stojąca» — no alarm — and its own `CalendarClock`, so 29+ still differs from
 * 15–28 (`PauseCircle`) without the colour.
 */
const CARRIER_IDLE29_META: StatusMeta = {
  icon: CalendarClock,
  className: META.nieaktywna.className,
  hasClock: true,
};

function statusMeta(status: VehicleLifecycleStatus, audience: VehicleStatusAudience): StatusMeta {
  return audience === 'carrier' && status === 'do_usuniecia' ? CARRIER_IDLE29_META : META[status];
}

export interface VehicleStatusBadgeProps {
  status: VehicleLifecycleStatus;
  /**
   * Calendar days since the idle anchor. When present on a clock-running state
   * it is appended to the tooltip so the exact count is spelled out; ignored
   * (and always `null`) for `aktywna` / `bez_wyjazdu` / `wylaczona`.
   */
  daysSinceReturn?: number | null;
  /**
   * Whose words (docs/14 §27.10). Default `'internal'` — today's badge on every
   * internal screen. Only the carrier portal passes `'carrier'`, explicitly.
   */
  audience?: VehicleStatusAudience;
  className?: string;
}

export function VehicleStatusBadge({
  status,
  daysSinceReturn,
  audience = 'internal',
  className,
}: VehicleStatusBadgeProps) {
  const t = useTranslations();
  const meta = statusMeta(status, audience);
  const Icon = meta.icon;
  const keys = vehicleStatusTextKeys(status, audience);

  const label = t(keys.label);
  let tooltip = t(keys.tooltip);
  if (meta.hasClock && typeof daysSinceReturn === 'number') {
    tooltip = `${tooltip} · ${t('vehicleStatus.daysCount', { days: daysSinceReturn })}`;
  }

  return (
    <Badge
      variant="muted"
      role="img"
      aria-label={tooltip}
      title={tooltip}
      className={cn(
        'gap-1.5 border font-medium whitespace-nowrap',
        meta.className,
        className,
      )}
    >
      <Icon size={12} aria-hidden />
      {label}
    </Badge>
  );
}
