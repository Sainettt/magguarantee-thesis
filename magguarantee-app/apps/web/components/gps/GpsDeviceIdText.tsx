'use client';

// «ID: {gpsId}» of a GPS device (docs/14 stage-13 note after §20.9.4;
// `vehicles.gpsDevice.idLine`) — inline text, the value `font-mono`. The
// caller owns the line's size / colour: the combobox's second line (with the
// note), the vehicle details under the number. Render only when the device
// HAS an ID — there is no «ID: —».

import { useTranslations } from 'next-intl';

import { GPS_ID_VALUE_MARKER, splitAroundValue } from '@/lib/gps/idLine';

export function GpsDeviceIdText({ gpsId }: { gpsId: string }) {
  const t = useTranslations('vehicles.gpsDevice');
  const { before, after } = splitAroundValue(t('idLine', { gpsId: GPS_ID_VALUE_MARKER }));
  return (
    <>
      {before}
      <span className="font-mono">{gpsId}</span>
      {after}
    </>
  );
}
