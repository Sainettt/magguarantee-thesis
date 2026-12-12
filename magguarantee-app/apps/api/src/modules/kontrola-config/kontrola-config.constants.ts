import type { AuditTargetType } from '@magguarantee/shared';

/**
 * Audit identity of `PUT /settings/kontrola` (docs/31 §3 п. 27; docs/13
 * «Settings»). One audit row per save: `targetType = 'AppConfig'` (the model
 * of the four rows), `targetKey = 'kontrola'` (the settings section — the
 * four keys change together), `before` / `after` = the thresholds. The «last
 * change» of `GET /settings/kontrola` is the newest row with this identity
 * (`AppConfig` has no «who» column). `satisfies` ties the literal to the shared
 * `AUDIT_TARGET_TYPES` at compile time.
 */
export const KONTROLA_SETTINGS_AUDIT = {
  update: 'settings.updateKontrola',
  targetType: 'AppConfig' satisfies AuditTargetType,
  targetKey: 'kontrola',
} as const;
