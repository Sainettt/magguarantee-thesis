'use client';

// The «Urządzenie GPS» value of the vehicle details (docs/14 §20.9.4 + the
// stage-13 note after it): shared by <VehicleDetailModal> (employee, also
// opened by the planista and the carrier) and <FleetVehicleDetailModal>
// (planista / dyspozytor).
//
//   • the number `font-mono`;
//   • `withRegistry` (`gps_devices.read`: admin, opiekun) — its status badge +
//     «Pokaż w rejestrze» (`/employee/gps?q={number}`, same tab);
//   • under it «ID: {gpsId}» `text-xs text-text-sub` when the device has an ID
//     (stage 13 — everyone who sees the number sees the ID);
//   • no device → «—».

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { GpsDeviceRef } from '@magguarantee/shared';

import { GpsDeviceIdText } from '@/components/gps/GpsDeviceIdText';
import { GpsDeviceStatusBadge } from '@/components/gps/GpsDeviceStatusBadge';
import { monoValue } from '@/components/ui/entity-detail-values';
import { gpsRegistryHref } from '@/lib/gps/url';

export interface GpsDeviceDetailValueProps {
  device: GpsDeviceRef | null | undefined;
  /** Status badge + «Pokaż w rejestrze» (the registry's staff only). */
  withRegistry: boolean;
}

export function GpsDeviceDetailValue({ device, withRegistry }: GpsDeviceDetailValueProps) {
  const t = useTranslations('vehicles.gpsDevice');
  if (!device) return monoValue(null);
  if (!withRegistry && !device.gpsId) return monoValue(device.number);
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-mono">{device.number}</span>
        {withRegistry ? (
          <>
            <GpsDeviceStatusBadge status={device.status} />
            <Link
              href={gpsRegistryHref({ q: device.number })}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-sm text-xs font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 sm:min-h-0"
            >
              {t('showInRegistry')}
              <ArrowRight size={12} aria-hidden />
            </Link>
          </>
        ) : null}
      </span>
      {device.gpsId ? (
        <span className="text-xs text-text-sub">
          <GpsDeviceIdText gpsId={device.gpsId} />
        </span>
      ) : null}
    </span>
  );
}
