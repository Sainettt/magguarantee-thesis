import type { AuditTargetType } from '@magguarantee/shared';

/**
 * Audit identity of `PUT /settings/data-fill-mode` (docs/37 §4.2; docs/13
 * «Settings»). One audit row per save, the Kontrola precedent
 * (`KONTROLA_SETTINGS_AUDIT`): `targetType = 'AppConfig'` (the model of the two
 * rows), `targetKey = 'data-fill-mode'` (the settings section), `before` /
 * `after` = `{ enabled, until }` (+ `active` / `lastChange` in `after`). The
 * «last change» of `GET /settings/data-fill-mode` is the newest row with this
 * identity (`AppConfig` has no «who» column).
 */
export const DATA_FILL_MODE_SETTINGS_AUDIT = {
  update: 'settings.updateDataFillMode',
  targetType: 'AppConfig' satisfies AuditTargetType,
  targetKey: 'data-fill-mode',
} as const;
