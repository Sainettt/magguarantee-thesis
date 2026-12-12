'use client';

// The lines under the vehicle form's GPS device field (docs/14 §20.9.3):
//
//   • a CONFLICT (blocking «Zapisz») — `role="alert"`, danger: the number is
//     mounted in another vehicle («… w pojeździe {vehicle}. Zdejmij je najpierw w
//     „Urządzenia GPS”.») or the device is in service; followed by «Pokaż w
//     rejestrze», the registry searched for that number (new tab — the form
//     keeps its unsaved edits; the lookup refetches on return); or (stage 13)
//     the text is another device's ID — «„{value}” to ID urządzenia {number}.
//     Wybierz je z listy — w tym polu zapisuje się numer.» (`errorIsGpsId`;
//     the holder unknown → the generic `gpsDevices.errors.*` text), no
//     registry link: the fix is to pick the device in the list above;
//   • otherwise the STATUS line — a polite live region (`role="status"`, always
//     mounted so changes are announced), `text-xs`, icon 12 px:
//       free device   PackageOpen  «Wolne urządzenie z rejestru — …»
//       new number    PlusCircle   «Nowe urządzenie — … jako „Używane”.»
//       cleared       Unlink       «Urządzenie {number} zostanie zdjęte …»
//       replaced      Unlink       «Poprzednie urządzenie {number} wróci …»
//     (nothing when the number did not change);
//   • a save RACE (409 from a registry change between the plan and the write)
//     — a non-blocking error asking to save again.

import { ExternalLink, PackageOpen, PlusCircle, Unlink, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import type { GpsInputAssessment } from '@/lib/gps/deviceInput';
import { gpsRegistryHref } from '@/lib/gps/url';

export interface GpsDeviceFieldStatusProps {
  assessment: GpsInputAssessment;
  /** The trimmed number in the field (the registry search of the link). */
  number: string;
  /** Show «Pokaż w rejestrze» (`gps_devices.read`). */
  canOpenRegistry: boolean;
  /** A save race — «save again» (non-blocking). */
  race?: boolean;
  /** Ids for the input's `aria-describedby`. */
  statusId: string;
  errorId: string;
}

function Line({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-start gap-1.5">
      <Icon size={12} aria-hidden className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
}

export function GpsDeviceFieldStatus({
  assessment,
  number,
  canOpenRegistry,
  race = false,
  statusId,
  errorId,
}: GpsDeviceFieldStatusProps) {
  const t = useTranslations('vehicles.gpsDevice');
  const tErrors = useTranslations('gpsDevices.errors');
  const { conflict, line, previous } = assessment;

  const conflictText =
    conflict?.kind === 'mounted'
      ? conflict.vehicle
        ? t('errorMounted', { vehicle: conflict.vehicle })
        : t('errorMountedUnknown')
      : conflict?.kind === 'service'
        ? t('errorService')
        : conflict?.kind === 'gpsId'
          ? conflict.number
            ? t('errorIsGpsId', { value: conflict.value, number: conflict.number })
            : tErrors('GPS_DEVICE_NUMBER_IS_GPS_ID')
          : null;
  // The registry link is about a device NUMBER mounted / in service; an ID
  // typed into the number field is fixed in the list itself.
  const showRegistryLink = canOpenRegistry && number !== '' && conflict?.kind !== 'gpsId';

  return (
    <>
      {conflictText ? (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {conflictText}
          {showRegistryLink ? (
            <>
              {' '}
              <Link
                href={gpsRegistryHref({ q: number })}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm font-medium text-brand underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              >
                {t('showInRegistry')}
                <ExternalLink size={12} aria-hidden />
                <span className="sr-only">{` ${t('newTab')}`}</span>
              </Link>
            </>
          ) : null}
        </p>
      ) : race ? (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {t('errorRace')}
        </p>
      ) : null}

      <div
        id={statusId}
        role="status"
        // Always mounted (a live region must exist before its text changes);
        // when empty it cancels the parent's flex gap instead of being hidden.
        className="flex flex-col gap-1 text-xs text-text-sub empty:-mt-1.5"
      >
        {!conflictText && line === 'free' ? (
          <Line icon={PackageOpen}>{t('statusFree')}</Line>
        ) : null}
        {!conflictText && line === 'new' ? <Line icon={PlusCircle}>{t('statusNew')}</Line> : null}
        {!conflictText && line === 'removed' && previous ? (
          <Line icon={Unlink}>{t('statusRemoved', { number: previous })}</Line>
        ) : null}
        {!conflictText && (line === 'free' || line === 'new') && previous ? (
          <Line icon={Unlink}>{t('statusReplaced', { number: previous })}</Line>
        ) : null}
      </div>
    </>
  );
}
