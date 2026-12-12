'use client';

// TanStack Query hooks of the GPS device registry «Urządzenia GPS» (docs/31 §6,
// docs/13 «GPS devices», docs/14 §20.9; 2026-11-05).
//
// Reads:
//   • `useGpsDevices(query)` — the registry list (`items` + `counts`). One
//     cache family under `GPS_DEVICES_KEY`, also used by the vehicle form's
//     device combobox (lookup of the typed number, free-device suggestions).
//     `keepPreviousData`: a new search keeps the previous rows on screen.
//   • `useMountableVehicles(q)` — the vehicles a device may be mounted in
//     (`gps_devices.manage`), for `<GpsMountDialog>`.
//
// Mutations. A transition changes more than the registry row: the vehicle
// carries `gpsDevice` (vehicle lists / details, the planista / dyspozytor /
// carrier fleet lists), Kontrola's A2 and its «Wolne urządzenia» footer read
// the device, and `GET /vehicles?gps=` filters on it. Every successful
// mutation therefore invalidates the registry, the vehicles, the fleet lists
// and the opiekun family (Kontrola, `KONTROLA_KEY` ⊂ `OPIEKUN_KEY`). Callers
// own the error UX (dialog / field errors, toasts — `lib/gps/errors.ts`), so
// the hooks take `onError` / `meta` through `opts`.

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  CreateGpsDeviceDto,
  GpsDeviceDto,
  GpsDeviceListQuery,
  GpsDeviceUnmountTarget,
  UpdateGpsDeviceDto,
} from '@magguarantee/shared';

import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  createGpsDevice,
  deleteGpsDevice,
  listGpsDevices,
  listMountableVehicles,
  mountGpsDevice,
  returnGpsDeviceAsFree,
  sendGpsDeviceToService,
  unmountGpsDevice,
  updateGpsDevice,
} from '@/lib/api/gpsDevices';

import { GPS_DEVICES_KEY } from './gpsDeviceKeys';
import { OPIEKUN_KEY } from './useOpiekunFleet';
import { VEHICLES_KEY } from './useVehicles';

export { GPS_DEVICES_KEY } from './gpsDeviceKeys';

/** Every `/fleet/*` list (`['fleet','my' | 'planista' | 'dyspozytor', …]`). */
const FLEET_KEY = ['fleet'] as const;

const MOUNTABLE_KEY = [...GPS_DEVICES_KEY, 'mountable'] as const;

/** Drops empty keys so `{ q: undefined }` and `{}` share one cache entry. */
function normalizeQuery(query: GpsDeviceListQuery): GpsDeviceListQuery {
  const out: GpsDeviceListQuery = {};
  const q = query.q?.trim();
  if (q) out.q = q;
  if (query.status) out.status = query.status;
  return out;
}

export function useGpsDevices(
  query: GpsDeviceListQuery = {},
  options: {
    enabled?: boolean;
    suppressGlobalError?: boolean;
    /** Refetch when the tab regains focus (the app default is off). */
    refetchOnWindowFocus?: boolean;
  } = {},
) {
  const normalized = normalizeQuery(query);
  return useQuery({
    queryKey: [...GPS_DEVICES_KEY, 'list', normalized],
    queryFn: () => listGpsDevices(normalized),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
    meta: options.suppressGlobalError ? SUPPRESS_GLOBAL_ERROR : undefined,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
  });
}

/** The registry lookup of a typed device number (`lib/gps/deviceInput.ts`). */
export interface GpsDeviceLookupResult {
  /** The answer belongs to the CURRENT text (not a debounce / fetch behind). */
  settled: boolean;
  devices: GpsDeviceDto[];
  isFetching: boolean;
  /**
   * The lookup of the CURRENT text failed (not a debounce behind). The list
   * stops waiting and says so; `settled` stays `false`, so no «new device» /
   * conflict verdict is guessed — the save is checked by the api anyway.
   */
  isError: boolean;
  /** When the shown answer was fetched (ms epoch; 0 = never). */
  updatedAt: number;
}

/**
 * The vehicle form's device lookup (docs/14 §20.9.3): the text, debounced, as
 * the registry `q` (any status — a used / in-service exact match is a
 * conflict; `q` also matches the device ID, stage 17 — a text that is an ID is
 * a conflict too); an empty text lists the free devices (the combobox suggestions).
 * The field's status line and the combobox list share the cache entries.
 */
export function useGpsDeviceLookup(
  text: string,
  options: { enabled?: boolean; delayMs?: number } = {},
): GpsDeviceLookupResult {
  const trimmed = text.trim();
  const debounced = useDebouncedValue(trimmed, options.delayMs ?? 250);
  const query: GpsDeviceListQuery = debounced ? { q: debounced } : { status: 'wolny' };
  // A failed lookup only hides the hint — the save is checked by the api anyway.
  // Refetch on focus: the conflict links open the registry in a new tab; after
  // «Zdejmij» there, coming back must clear the (blocking) conflict.
  const q = useGpsDevices(query, {
    enabled: options.enabled ?? true,
    suppressGlobalError: true,
    refetchOnWindowFocus: true,
  });
  return {
    settled: debounced === trimmed && q.isSuccess && !q.isPlaceholderData,
    devices: q.data?.items ?? [],
    isFetching: q.isFetching,
    isError: debounced === trimmed && q.isError,
    updatedAt: q.isPlaceholderData ? 0 : q.dataUpdatedAt,
  };
}

export function useMountableVehicles(q: string, options: { enabled?: boolean } = {}) {
  const trimmed = q.trim();
  return useQuery({
    queryKey: [...MOUNTABLE_KEY, trimmed],
    queryFn: () => listMountableVehicles({ q: trimmed || undefined, limit: 50 }),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}

/** Everything a device change can make stale (see the header). */
export function invalidateGpsDeviceViews(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: GPS_DEVICES_KEY });
  void qc.invalidateQueries({ queryKey: VEHICLES_KEY });
  void qc.invalidateQueries({ queryKey: FLEET_KEY });
  void qc.invalidateQueries({ queryKey: OPIEKUN_KEY });
}

type Opts<TVars, TData = GpsDeviceDto> = UseMutationOptions<TData, Error, TVars>;

/** Wraps `mutationFn` with the shared invalidation, keeping the caller's `onSuccess`. */
function useGpsMutation<TVars, TData = GpsDeviceDto>(
  mutationFn: (vars: TVars) => Promise<TData>,
  opts?: Opts<TVars, TData>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    ...opts,
    onSuccess: (...args) => {
      invalidateGpsDeviceViews(qc);
      return opts?.onSuccess?.(...args);
    },
  });
}

export function useCreateGpsDevice(opts?: Opts<CreateGpsDeviceDto>) {
  return useGpsMutation((body: CreateGpsDeviceDto) => createGpsDevice(body), opts);
}

/** «Edytuj» (stage 17) — the ID and / or the note; `body` holds only what changed. */
export interface UpdateGpsDeviceVars {
  id: string;
  body: UpdateGpsDeviceDto;
}

export function useUpdateGpsDevice(opts?: Opts<UpdateGpsDeviceVars>) {
  return useGpsMutation(({ id, body }: UpdateGpsDeviceVars) => updateGpsDevice(id, body), opts);
}

export interface MountGpsDeviceVars {
  id: string;
  vehicleId: string;
  notes?: string | null;
}

export function useMountGpsDevice(opts?: Opts<MountGpsDeviceVars>) {
  return useGpsMutation(
    ({ id, vehicleId, notes }: MountGpsDeviceVars) =>
      mountGpsDevice(id, notes === undefined ? { vehicleId } : { vehicleId, notes }),
    opts,
  );
}

export interface UnmountGpsDeviceVars {
  id: string;
  to: GpsDeviceUnmountTarget;
  notes?: string | null;
}

export function useUnmountGpsDevice(opts?: Opts<UnmountGpsDeviceVars>) {
  return useGpsMutation(
    ({ id, to, notes }: UnmountGpsDeviceVars) =>
      unmountGpsDevice(id, notes === undefined ? { to } : { to, notes }),
    opts,
  );
}

/** `serwis` ↔ `wolny` — the two one-click transitions of the registry menu. */
export interface GpsDeviceStatusVars {
  id: string;
  to: 'serwis' | 'wolny';
}

export function useSetGpsDeviceStatus(opts?: Opts<GpsDeviceStatusVars>) {
  return useGpsMutation(
    ({ id, to }: GpsDeviceStatusVars) =>
      to === 'serwis' ? sendGpsDeviceToService(id) : returnGpsDeviceAsFree(id),
    opts,
  );
}

export function useDeleteGpsDevice(opts?: Opts<string, void>) {
  return useGpsMutation((id: string) => deleteGpsDevice(id), opts);
}
