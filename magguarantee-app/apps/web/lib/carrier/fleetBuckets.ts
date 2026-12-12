// «Flota» of the carrier portal — the four tiles and the «Długo stojące» list
// (docs/14 §27.10, docs/42 stage 6, owner decisions §6.1 п. 6 and P7).
//
// The carrier sees FOUR tiles instead of the internal five: Ciągniki · Z
// wyjazdem · Stojące · Długo stojące. «Długo stojące» counts and filters
// `nieaktywna ∪ do_usuniecia` — a tractor idle 29+ days is a long-idle one too,
// with no tile of its own and no «Do usunięcia» anywhere (that threshold is
// the admins' «wycofać» signal, not the carrier's business). The yellow list
// under the tiles holds the same merged set, longest idle first.
//
// «Ciągniki» = the ENABLED fleet: the three tile buckets plus `bez_wyjazdu`
// (no completed trip yet — counted, deliberately without a tile, 2026-11-12);
// `wylaczona` is left out, as before.
//
// Pure, framework-free, unit-tested (`fleetBuckets.test.ts`).

import type { VehicleLifecycleStatus } from '@magguarantee/shared';

/** The three status tiles of the carrier (the fourth, «Ciągniki», is the reset). */
export const CARRIER_FLEET_BUCKETS = ['aktywna', 'stojaca', 'longIdle'] as const;
export type CarrierFleetBucket = (typeof CARRIER_FLEET_BUCKETS)[number];

/** The lifecycle statuses each tile counts and filters. */
export const CARRIER_FLEET_BUCKET_STATUSES: Record<
  CarrierFleetBucket,
  readonly VehicleLifecycleStatus[]
> = {
  aktywna: ['aktywna'],
  stojaca: ['stojaca'],
  longIdle: ['nieaktywna', 'do_usuniecia'],
};

/** The tile a status falls into; `bez_wyjazdu` and `wylaczona` have none. */
export function carrierFleetBucketOf(status: VehicleLifecycleStatus): CarrierFleetBucket | null {
  for (const bucket of CARRIER_FLEET_BUCKETS) {
    if (CARRIER_FLEET_BUCKET_STATUSES[bucket].includes(status)) return bucket;
  }
  return null;
}

/** The parts of a tractor the tiles and the list read. */
export interface CarrierFleetVehicle {
  plateNumber: string;
  sideNumber: string | null;
  lifecycleStatus: VehicleLifecycleStatus;
  daysSinceReturn: number | null;
}

export interface CarrierFleetCounts {
  /** «Ciągniki» — every status but `wylaczona` (so `bez_wyjazdu` too). */
  total: number;
  aktywna: number;
  stojaca: number;
  /** `nieaktywna` + `do_usuniecia`. */
  longIdle: number;
}

/** The four tile figures. */
export function carrierFleetCounts(vehicles: readonly CarrierFleetVehicle[]): CarrierFleetCounts {
  const counts: CarrierFleetCounts = { total: 0, aktywna: 0, stojaca: 0, longIdle: 0 };
  for (const v of vehicles) {
    if (v.lifecycleStatus === 'wylaczona') continue;
    counts.total += 1;
    const bucket = carrierFleetBucketOf(v.lifecycleStatus);
    if (bucket) counts[bucket] += 1;
  }
  return counts;
}

/** The tractors of a tile (list order kept); `null` = no tile pressed = the whole list back. */
export function filterCarrierFleetByBucket<T extends Pick<CarrierFleetVehicle, 'lifecycleStatus'>>(
  vehicles: T[],
  bucket: CarrierFleetBucket | null,
): T[] {
  if (bucket === null) return vehicles;
  const statuses = CARRIER_FLEET_BUCKET_STATUSES[bucket];
  return vehicles.filter((v) => statuses.includes(v.lifecycleStatus));
}

export interface LongIdleEntry {
  plateNumber: string;
  sideNumber: string | null;
  days: number;
  /** `true` for 29+ days (`do_usuniecia`) — the entry carries «Stoi od 29+ dni». */
  idle29: boolean;
}

/** The yellow «Długo stojące» list: 15+ days, longest idle first (stable for ties). */
export function carrierLongIdleList(vehicles: readonly CarrierFleetVehicle[]): LongIdleEntry[] {
  return vehicles
    .filter((v) => carrierFleetBucketOf(v.lifecycleStatus) === 'longIdle')
    .map((v) => ({
      plateNumber: v.plateNumber,
      sideNumber: v.sideNumber,
      days: v.daysSinceReturn ?? 0,
      idle29: v.lifecycleStatus === 'do_usuniecia',
    }))
    .sort((a, b) => b.days - a.days);
}
