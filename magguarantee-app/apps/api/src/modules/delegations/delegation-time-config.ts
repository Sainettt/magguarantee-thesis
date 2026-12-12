// Parsing of the docs/33 §4.9 AppConfig thresholds (`delegation_min_notice_hours`,
// `delegation_stale_grace_working_days`). Keys and defaults live in shared
// (`constants/delegation-time-rules.ts`); this is the api-side read rule: a
// row that is missing, or whose value is not a non-negative integer, falls back
// to the shared default (the convention of the other AppConfig thresholds —
// `ClaimsService._loadSubmitConfig`). Invalid keys are returned so the caller
// can log them (no silent fallback on bad data).
//
// Pure TypeScript, no IO.

import {
  DELEGATION_TIME_RULES_CONFIG_KEYS,
  DELEGATION_TIME_RULES_DEFAULTS,
  type DelegationTimeRulesConfig,
} from '@magguarantee/shared';

/** Every key the parser reads — pass to `findAppConfigValues`. */
export const DELEGATION_TIME_RULES_KEYS: readonly string[] = Object.values(
  DELEGATION_TIME_RULES_CONFIG_KEYS,
);

/** Parsed thresholds + the keys whose stored value was unusable. */
export interface ParsedDelegationTimeRules {
  config: DelegationTimeRulesConfig;
  invalidKeys: string[];
}

/** `key → value` rows (absent = missing) → thresholds with shared defaults. */
export function parseDelegationTimeRulesConfig(
  values: ReadonlyMap<string, string>,
): ParsedDelegationTimeRules {
  const invalidKeys: string[] = [];
  const read = (field: keyof DelegationTimeRulesConfig): number => {
    const key = DELEGATION_TIME_RULES_CONFIG_KEYS[field];
    const raw = values.get(key);
    if (raw === undefined) return DELEGATION_TIME_RULES_DEFAULTS[field];
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (trimmed === '' || !Number.isInteger(parsed) || parsed < 0) {
      invalidKeys.push(key);
      return DELEGATION_TIME_RULES_DEFAULTS[field];
    }
    return parsed;
  };
  return {
    config: {
      minNoticeHours: read('minNoticeHours'),
      staleGraceWorkingDays: read('staleGraceWorkingDays'),
    },
    invalidKeys,
  };
}
