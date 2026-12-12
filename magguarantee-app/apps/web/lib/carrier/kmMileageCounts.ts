// «Przebieg» of the carrier portal — tiles 3 and 4 (docs/14 §27.11, docs/42
// stage 6): «Z przebiegiem» / «Bez przebiegu» instead of the internal «W
// RUCHU» / «STOI» (`motionStatus`). The carrier's tiles count by the SAME rule
// as his «Tylko z przebiegiem» filter — a row with at least one day the board
// draws as «drove» (`isDrivingRow`) — so the tile figure always equals the rows
// the filter leaves (before the plate search). «Bez przebiegu» is the rest.
//
// Pure, framework-free, unit-tested (`kmMileageCounts.test.ts`).

import type { VehicleKmBoardItemDto } from '@magguarantee/shared';

import { isDrivingRow } from '@/lib/km/boardRows';

export interface KmMileageCounts {
  withKm: number;
  noKm: number;
}

export function kmMileageCounts(items: readonly Pick<VehicleKmBoardItemDto, 'cells'>[]): KmMileageCounts {
  const withKm = items.filter(isDrivingRow).length;
  return { withKm, noKm: items.length - withKm };
}
