'use client';

// `?vehicle={id}` on the carrier's «Flota» (docs/14 §27.10, docs/42 §6.1
// п. 16): the tractor card lives in the address. Opening the card writes the
// parameter, closing removes it (`history.replaceState` — no history entry,
// no scroll, no server round trip before the card opens); a direct link opens
// the card over «Flota» once the fleet is loaded; a malformed id or one the
// fleet does not hold is dropped silently.
//
// The card is the list's CURRENT row (a live refetch shows fresh data). A
// sibling of `useOpenDelegationParam`, not a generalisation of it — the
// delegation hook (eksport / weryfikator boards, the Web Push target) keeps
// its behaviour and its single read. The decisions are `resolveVehicleParam`
// (`lib/carrier/fleetUrl.ts`).

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect } from 'react';

import { FLEET_VEHICLE_PARAM, resolveVehicleParam } from '@/lib/carrier/fleetUrl';
import { replaceUrlParams } from '@/lib/url/urlParams';

export interface UseOpenVehicleParamResult<T> {
  /** The tractor whose card is open, or `null`. */
  target: T | null;
  /** Opens a tractor's card (writes `?vehicle=`). */
  open: (vehicle: T) => void;
  /** Closes the card (removes `?vehicle=`). */
  close: () => void;
}

export function useOpenVehicleParam<T extends { id: string }>(
  /** The loaded fleet; `undefined` until it answered. */
  items: readonly T[] | undefined,
): UseOpenVehicleParamResult<T> {
  const searchParams = useSearchParams();
  const resolution = resolveVehicleParam({
    raw: searchParams.get(FLEET_VEHICLE_PARAM),
    items,
  });
  const drop = resolution.kind === 'drop';

  useEffect(() => {
    if (drop) replaceUrlParams({ [FLEET_VEHICLE_PARAM]: null });
  }, [drop]);

  const open = useCallback((vehicle: T) => {
    replaceUrlParams({ [FLEET_VEHICLE_PARAM]: vehicle.id });
  }, []);
  const close = useCallback(() => {
    replaceUrlParams({ [FLEET_VEHICLE_PARAM]: null });
  }, []);

  return { target: resolution.kind === 'open' ? resolution.target : null, open, close };
}
