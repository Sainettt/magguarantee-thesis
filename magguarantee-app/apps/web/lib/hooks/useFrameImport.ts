'use client';

// TanStack Query mutations of «Importuj z Frame» (docs/34 stage 5, docs/14
// §23.6 / §23.9):
//
//   • useFrameImportPreview — POST /vehicles/daily-km/import/preview (abortable)
//   • useFrameImport        — POST /vehicles/daily-km/import
//
// Both are mutations (a file upload, not a cacheable read) and both opt out of
// the global error toast: every failure is a box INSIDE the dialog (§23.0 V9),
// mapped by `frameImportErrorView`.
//
// After a write the import touches up to ~200 cells of one day, so every view
// that reads daily km or `Vehicle.lastDroveAt` is invalidated in one go —
// `FRAME_IMPORT_INVALIDATE_KEYS` below (prefix match).

import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import type {
  FrameImportPreviewDto,
  FrameImportResultDto,
} from '@magguarantee/shared';

import { importFrameReport, previewFrameImport } from '@/lib/api/vehicles';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';

import { DYSPOZYTOR_FLEET_KEY } from './useDyspozytorFleet';
import { KONTROLA_KEY } from './useKontrola';
import { MY_FLEET_KEY } from './useMyFleet';
import { PLANISTA_FLEET_KEY } from './usePlanistaFleet';
import { CLAIMS_PREVIEW_KEY } from './useVehicleKm';
import { VEHICLES_KEY } from './useVehicles';

/**
 * What a written import makes stale:
 *  - `['vehicles']` — the km board / read-reports / «Moje ciągniki — przebieg»
 *    and the per-vehicle history (`['vehicles', 'daily-km', …]`: month modal,
 *    wyjazd km calendar) + the vehicle lists with `lastDroveAt`;
 *  - the wniosek live preview (`['claims', 'preview', …]`) — its mileage is
 *    Σ daily km, cached 60 s;
 *  - Kontrola (`['opiekun', 'kontrola', …]`) — km and shortfall per week;
 *  - the fleet panels with `lastDroveAt` (carrier, planista, dyspozytor).
 */
export const FRAME_IMPORT_INVALIDATE_KEYS: readonly QueryKey[] = [
  VEHICLES_KEY,
  CLAIMS_PREVIEW_KEY,
  KONTROLA_KEY,
  MY_FLEET_KEY,
  PLANISTA_FLEET_KEY,
  DYSPOZYTOR_FLEET_KEY,
];

/** Marks every view fed by daily km stale (active ones refetch). */
export function invalidateAfterFrameImport(qc: QueryClient): Promise<void> {
  return Promise.all(
    FRAME_IMPORT_INVALIDATE_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })),
  ).then(() => undefined);
}

interface PreviewVars {
  file: File;
  /** Aborted by «Anuluj» / closing the dialog / picking another file. */
  signal: AbortSignal;
}

/** The read-only preview of one Frame report. Nothing is cached or invalidated. */
export function useFrameImportPreview() {
  return useMutation<FrameImportPreviewDto, Error, PreviewVars>({
    mutationFn: ({ file, signal }) => previewFrameImport(file, { signal }),
    meta: SUPPRESS_GLOBAL_ERROR,
  });
}

interface ImportVars {
  file: File;
  /** The ticked conflicts («Nadpisz») — `overwriteRequestIds`. */
  overwriteVehicleIds: readonly string[];
}

/**
 * Writes the report. Invalidates on SETTLE, not only on success: a lost
 * response (network) may still have committed, and a refetch costs nothing.
 */
export function useFrameImport() {
  const qc = useQueryClient();
  return useMutation<FrameImportResultDto, Error, ImportVars>({
    mutationFn: ({ file, overwriteVehicleIds }) =>
      importFrameReport(file, overwriteVehicleIds),
    meta: SUPPRESS_GLOBAL_ERROR,
    onSettled: () => {
      void invalidateAfterFrameImport(qc);
    },
  });
}
