// Typed API wrappers for /api/v1/settings/* — admin «Ustawienia» (docs/31 §3
// п. 27, docs/14 §20.10; 2026-11-04).
//
// Admin-only on the server side (`limits.manage`, the same right as «Limity»).
//   • `GET /settings/kontrola` — the four Kontrola thresholds in force, their
//     defaults (`KONTROLA_DEFAULTS`, shown as «Domyślnie: {value}») and the
//     last change read from the audit log (`null` = never changed via the api).
//   • `PUT /settings/kontrola` — a FULL replace: all four integers within
//     `KONTROLA_RANGES` (`UpdateKontrolaSettingsSchema`, strict); answers with
//     the same DTO. Audited as `settings.updateKontrola` (`AppConfig`).
//   • `GET` / `PUT /settings/data-fill-mode` — «Tryb uzupełniania danych»
//     (docs/37 §4.2, docs/14 §20.10.1): the stored switch (`enabled`, `until`),
//     `active` today and `lastChange`. The PUT is a full replace
//     (`UpdateDataFillModeSchema`); switching off sends `until: null`; a day
//     before today (Europe/Warsaw) is 422 `DATA_FILL_MODE_UNTIL_IN_PAST`
//     (`extensions.field = 'until'`). Live topic `settings`.
//
// Not admin-only: `GET /data-fill-mode` (`DataFillModeStatusDto`) — whoever
// holds `carriers.write` or `fleet.write` (admin, opiekun) reads whether the
// mode is in force today (the banner and the four create forms, §19.12.1).

import type {
  DataFillModeSettingsDto,
  DataFillModeStatusDto,
  KontrolaSettingsDto,
  UpdateDataFillModeDto,
  UpdateKontrolaSettingsDto,
} from '@magguarantee/shared';

import { apiJson } from './client';

export function getKontrolaSettings(): Promise<KontrolaSettingsDto> {
  return apiJson<KontrolaSettingsDto>('/settings/kontrola', { method: 'GET' });
}

export function updateKontrolaSettings(
  body: UpdateKontrolaSettingsDto,
): Promise<KontrolaSettingsDto> {
  return apiJson<KontrolaSettingsDto>('/settings/kontrola', {
    method: 'PUT',
    json: body,
  });
}

export function getDataFillModeSettings(): Promise<DataFillModeSettingsDto> {
  return apiJson<DataFillModeSettingsDto>('/settings/data-fill-mode', { method: 'GET' });
}

export function updateDataFillModeSettings(
  body: UpdateDataFillModeDto,
): Promise<DataFillModeSettingsDto> {
  return apiJson<DataFillModeSettingsDto>('/settings/data-fill-mode', {
    method: 'PUT',
    json: body,
  });
}

/** `GET /data-fill-mode` — is the mode in force today (any creator, §19.12.1). */
export function getDataFillModeStatus(): Promise<DataFillModeStatusDto> {
  return apiJson<DataFillModeStatusDto>('/data-fill-mode', { method: 'GET' });
}
