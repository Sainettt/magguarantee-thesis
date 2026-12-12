// Typed API wrappers for /api/v1/gps-devices/* — the registry «Urządzenia GPS»
// (docs/31 §6, docs/13 «GPS devices», docs/14 §20.9; 2026-11-05).
//
//   • `GET /gps-devices?q=&status=` (`gps_devices.read`) — `items` (number ↑)
//     narrowed by `q` / `status`, `counts` per status over the WHOLE registry;
//   • `GET /gps-devices/mountable-vehicles?q=&limit=` (`gps_devices.manage`) —
//     «włączone» vehicles without a device, with the umowa GPS flag (a hint);
//   • `POST /gps-devices` — a new device, always `wolny`; `{ number, gpsId, notes? }`
//     (the ID «ID urządzenia» is required here — stage 17);
//   • `PATCH /gps-devices/:id` — `{ gpsId?, notes? }`, at least one key; a set
//     ID is never cleared (stage 17; was the note only);
//   • `POST /gps-devices/:id/{mount,unmount,serwis,wolny}` — the transitions;
//   • `DELETE /gps-devices/:id` — soft delete of a `wolny` / `serwis` device.
//
// Every mutation but DELETE answers with the fresh `GpsDeviceDto`. Errors are
// RFC 7807 with `extensions.code` from the shared `GPS_DEVICE_ERROR` (409 /
// 422), read by `lib/gps/errors.ts`. No carrier scope — devices are myfloat
// property.

import type {
  CreateGpsDeviceDto,
  GpsDeviceDto,
  GpsDeviceListQuery,
  GpsDeviceListResponse,
  GpsDeviceTransitionDto,
  MountGpsDeviceDto,
  MountableVehiclesResponse,
  UnmountGpsDeviceDto,
  UpdateGpsDeviceDto,
} from '@magguarantee/shared';

import { apiJson } from './client';
import { toQuery } from './query';

/** `GET /gps-devices/mountable-vehicles` query (the api defaults `limit` to 50). */
export interface MountableVehiclesParams {
  q?: string;
  limit?: number;
}

export function listGpsDevices(
  query: GpsDeviceListQuery = {},
): Promise<GpsDeviceListResponse> {
  return apiJson<GpsDeviceListResponse>(
    `/gps-devices${toQuery({ q: query.q, status: query.status })}`,
    { method: 'GET' },
  );
}

export function listMountableVehicles(
  params: MountableVehiclesParams = {},
): Promise<MountableVehiclesResponse> {
  return apiJson<MountableVehiclesResponse>(
    `/gps-devices/mountable-vehicles${toQuery({ q: params.q, limit: params.limit })}`,
    { method: 'GET' },
  );
}

export function createGpsDevice(body: CreateGpsDeviceDto): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>('/gps-devices', { method: 'POST', json: body });
}

/** «Edytuj» — the ID and / or the note; send only what changed (`lib/gps/deviceForm.ts`). */
export function updateGpsDevice(id: string, body: UpdateGpsDeviceDto): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>(`/gps-devices/${id}`, { method: 'PATCH', json: body });
}

export function mountGpsDevice(id: string, body: MountGpsDeviceDto): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>(`/gps-devices/${id}/mount`, { method: 'POST', json: body });
}

export function unmountGpsDevice(
  id: string,
  body: UnmountGpsDeviceDto,
): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>(`/gps-devices/${id}/unmount`, { method: 'POST', json: body });
}

/** `wolny` → `serwis` («Oddaj do serwisu»). */
export function sendGpsDeviceToService(
  id: string,
  body: GpsDeviceTransitionDto = {},
): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>(`/gps-devices/${id}/serwis`, { method: 'POST', json: body });
}

/** `serwis` → `wolny` («Przywróć jako wolne»). */
export function returnGpsDeviceAsFree(
  id: string,
  body: GpsDeviceTransitionDto = {},
): Promise<GpsDeviceDto> {
  return apiJson<GpsDeviceDto>(`/gps-devices/${id}/wolny`, { method: 'POST', json: body });
}

export function deleteGpsDevice(id: string): Promise<void> {
  return apiJson<void>(`/gps-devices/${id}`, { method: 'DELETE' });
}
