// Optimistic patches of a cached weekly km-board envelope (docs/14 §7.7.4) —
// the save / clear / explain mutations in `lib/hooks/useVehicleKm.ts` write
// through these before the refetch reconciles. Framework-free so the sums are
// unit-tested in node (`boardPatch.test.ts`).

import {
  isLowKmDay,
  type SetVehicleDailyKmDto,
  type VehicleKmBoardDto,
  type VehicleKmCellDto,
} from '@magguarantee/shared';

import { sumDroveKm } from './dailyKm';

/**
 * Replaces the (vehicle, date) cell with `update(cell)` and recomputes the row
 * Σ km — `drove` cells only, rounded to 0,1 (docs/34 decision 10; a past Sunday
 * without a row is `state = null` and adds nothing). Motion status is left to
 * the server reconcile (`onSettled` refetch) — an optimistic guess could
 * diverge from the latest-by-date rule.
 */
export function patchBoardCell(
  board: VehicleKmBoardDto,
  id: string,
  date: string,
  update: (cell: VehicleKmCellDto) => VehicleKmCellDto,
): VehicleKmBoardDto {
  return {
    ...board,
    items: board.items.map((item) => {
      if (item.id !== id) return item;
      const cells = item.cells.map((cell) =>
        cell.date === date ? update(cell) : cell,
      );
      return { ...item, cells, kmSum: sumDroveKm(cells) };
    }),
  };
}

/**
 * The optimistic cell of a `PUT /vehicles/:id/daily-km`. Keeps the
 * classification: `guaranteeDay` is a property of the date, the planista's
 * explanation survives a km / state edit (docs/31 §5.3), `lowKm` is re-derived
 * with the shared rule the api uses. The write is always `manual` (§23.9); the
 * author is unknown until the refetch (`notedBy: null` → «Źródło: wpisane
 * ręcznie · {kiedy}» for that moment).
 */
export function savedCell(
  cell: VehicleKmCellDto,
  body: SetVehicleDailyKmDto,
  threshold: number | null,
  nowIso: string,
): VehicleKmCellDto {
  const km = body.state === 'drove' ? (body.km ?? 0) : null;
  return {
    ...cell,
    state: body.state,
    km,
    notes: body.notes ?? null,
    lowKm:
      threshold != null &&
      isLowKmDay({
        state: body.state,
        km,
        guaranteeDay: cell.guaranteeDay === true,
        threshold,
      }),
    source: 'manual',
    notedBy: null,
    updatedAt: nowIso,
  };
}

/** The optimistic cell of a `DELETE` — back to «not checked», explanation gone. */
export function clearedCell(cell: VehicleKmCellDto): VehicleKmCellDto {
  return {
    ...cell,
    state: null,
    km: null,
    notes: null,
    lowKm: false,
    explanation: null,
    source: null,
    notedBy: null,
    updatedAt: null,
  };
}
