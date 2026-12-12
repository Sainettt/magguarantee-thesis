'use client';

// Error feedback of the registry «Urządzenia GPS» mutations (docs/14 §20.9.2;
// docs/31 stage 11). One place that turns an api error into the localised
// `gpsDevices.errors.*` text and, when the row on screen is out of date (a
// registry 409, the «not mounted» 422, a 404 — `isStaleRegistryError`),
// refetches the registry so the row shows its real state.
//
//   const feedback = useGpsErrorFeedback();
//   feedback.describe(err)  → { message, stale }   (dialogs: inline error)
//   feedback.toast(err)     → toasts it («Lista … odświeżona» when stale)

import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { toast } from 'sonner';

import { gpsErrorMessage, isStaleRegistryError } from '@/lib/gps/errors';

import { GPS_DEVICES_KEY } from './gpsDeviceKeys';

export interface GpsErrorDescription {
  message: string;
  /** The row was out of date — the registry is being refetched. */
  stale: boolean;
}

export function useGpsErrorFeedback() {
  const t = useTranslations('gpsDevices');
  const qc = useQueryClient();
  return useMemo(() => {
    const describe = (err: unknown): GpsErrorDescription => {
      const { key, values } = gpsErrorMessage(err);
      const stale = isStaleRegistryError(err);
      if (stale) void qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
      return { message: t(`errors.${key}`, values), stale };
    };
    return {
      describe,
      toast: (err: unknown): GpsErrorDescription => {
        const d = describe(err);
        toast.error(d.message, d.stale ? { description: t('toast.refreshed') } : undefined);
        return d;
      },
    };
  }, [t, qc]);
}
