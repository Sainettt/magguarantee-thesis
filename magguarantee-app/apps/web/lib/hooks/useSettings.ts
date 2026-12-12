'use client';

// TanStack Query hooks of the admin «Ustawienia» (docs/31 §3 п. 27, docs/14
// §20.10; 2026-11-04) — `GET` / `PUT /settings/kontrola` and (docs/37, docs/14
// §20.10.1) `GET` / `PUT /settings/data-fill-mode`.
//
// A save changes what several screens print and classify: the Kontrola
// thresholds (strip, tab dot, `/employee/opieka/kontrola`) and the km boards'
// «poniżej progu» marks (`kmLowThreshold`). `onSuccess` therefore puts the
// server's answer into the settings cache and invalidates the Kontrola family
// and the km boards, so they refetch with the new values (no release needed,
// docs/14 §20.6).

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query';
import type {
  DataFillModeSettingsDto,
  KontrolaSettingsDto,
  UpdateDataFillModeDto,
  UpdateKontrolaSettingsDto,
} from '@magguarantee/shared';

import {
  getDataFillModeSettings,
  getKontrolaSettings,
  updateDataFillModeSettings,
  updateKontrolaSettings,
} from '@/lib/api/settings';

import { AUDIT_KEY } from './useAudit';
import { DATA_FILL_MODE_KEY } from './useDataFillMode';
import { KONTROLA_KEY } from './useKontrola';
import { VEHICLE_KM_KEY } from './useVehicleKm';

export const SETTINGS_KEY = ['settings'] as const;
export const KONTROLA_SETTINGS_KEY = [...SETTINGS_KEY, 'kontrola'] as const;
export const DATA_FILL_MODE_SETTINGS_KEY = [...SETTINGS_KEY, 'dataFillMode'] as const;

export function useKontrolaSettings() {
  return useQuery({
    queryKey: KONTROLA_SETTINGS_KEY,
    queryFn: getKontrolaSettings,
  });
}

export function useUpdateKontrolaSettings(
  opts?: UseMutationOptions<KontrolaSettingsDto, Error, UpdateKontrolaSettingsDto>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: updateKontrolaSettings,
    ...opts,
    onSuccess: (...args) => {
      const [saved] = args;
      qc.setQueryData(KONTROLA_SETTINGS_KEY, saved);
      qc.invalidateQueries({ queryKey: KONTROLA_KEY });
      qc.invalidateQueries({ queryKey: VEHICLE_KM_KEY });
      qc.invalidateQueries({ queryKey: AUDIT_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}

// ─── «Tryb uzupełniania danych» (docs/14 §20.10.1) ───────

export function useDataFillModeSettings() {
  return useQuery({
    queryKey: DATA_FILL_MODE_SETTINGS_KEY,
    queryFn: getDataFillModeSettings,
  });
}

/**
 * A save puts the answer into the section's cache and re-reads the mode every
 * consumer of THIS tab acts on (`DATA_FILL_MODE_KEY` — the banner, an open
 * create form) and the audit journal. Other tabs and users follow through the
 * live topic `settings` (this tab skips its own echo, docs/35 п. 13).
 */
export function useUpdateDataFillModeSettings(
  opts?: UseMutationOptions<DataFillModeSettingsDto, Error, UpdateDataFillModeDto>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: updateDataFillModeSettings,
    ...opts,
    onSuccess: (...args) => {
      const [saved] = args;
      qc.setQueryData(DATA_FILL_MODE_SETTINGS_KEY, saved);
      qc.invalidateQueries({ queryKey: DATA_FILL_MODE_KEY });
      qc.invalidateQueries({ queryKey: AUDIT_KEY });
      opts?.onSuccess?.(...args);
    },
  });
}
