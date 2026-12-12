'use client';

// <GpsDeviceStatusBadge> — the status of a GPS device from the registry
// «Urządzenia GPS» (docs/14 §20.9.2; docs/31 §3 п. 17, stage 11).
//
// A thin wrapper over <Badge> on the §6.3.6 recipes (`bg-*/15 text-*
// border-*/30`, icon 12 px, `title` tooltip) — zero new tones:
//   uzywany «Używane»  green  Link2        «Zamontowane w pojeździe»
//   wolny   «Wolne»    muted  PackageOpen  «Sprawne, gotowe do montażu»
//   serwis  «Serwis»   amber  Wrench       «W naprawie — nie do montażu»
// Labels are neuter (they agree with «urządzenie»). Meaning never rides on hue
// alone: icon + text, and the accessible name carries the tooltip too.

import { Link2, PackageOpen, Wrench, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GpsDeviceStatus } from '@magguarantee/shared';

import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

const META: Record<GpsDeviceStatus, { icon: LucideIcon; className: string }> = {
  uzywany: { icon: Link2, className: 'bg-success/15 text-success border-success/30' },
  wolny: { icon: PackageOpen, className: 'bg-input text-text-sub border-border' },
  serwis: { icon: Wrench, className: 'bg-warning/15 text-warning border-warning/30' },
};

export interface GpsDeviceStatusBadgeProps {
  status: GpsDeviceStatus;
  className?: string;
}

export function GpsDeviceStatusBadge({ status, className }: GpsDeviceStatusBadgeProps) {
  const t = useTranslations('gpsDevices');
  const { icon: Icon, className: tone } = META[status];
  const label = t(`status.${status}`);
  const tooltip = t(`statusTooltip.${status}`);
  return (
    <Badge
      variant="muted"
      title={tooltip}
      className={cn('gap-1.5 border font-medium whitespace-nowrap', tone, className)}
    >
      <Icon size={12} aria-hidden />
      {label}
      <span className="sr-only">{` — ${tooltip}`}</span>
    </Badge>
  );
}
