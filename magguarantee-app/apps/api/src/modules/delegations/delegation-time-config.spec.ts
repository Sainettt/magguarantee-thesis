// docs/33 §4.9 — AppConfig thresholds: missing row or unusable value → the
// shared default; unusable values are reported for logging.

import {
  DELEGATION_TIME_RULES_CONFIG_KEYS as KEYS,
  DELEGATION_TIME_RULES_DEFAULTS,
} from '@magguarantee/shared';

import {
  DELEGATION_TIME_RULES_KEYS,
  parseDelegationTimeRulesConfig,
} from './delegation-time-config';

describe('parseDelegationTimeRulesConfig', () => {
  it('reads both keys', () => {
    expect([...DELEGATION_TIME_RULES_KEYS].sort()).toEqual(
      [KEYS.minNoticeHours, KEYS.staleGraceWorkingDays].sort(),
    );
  });

  it('no rows → shared defaults (48 h, 1 day), nothing invalid', () => {
    expect(parseDelegationTimeRulesConfig(new Map())).toEqual({
      config: { ...DELEGATION_TIME_RULES_DEFAULTS },
      invalidKeys: [],
    });
  });

  it.each([
    ['72', 72],
    [' 24 ', 24],
    ['0', 0],
  ])('value %j → %d', (raw, expected) => {
    const out = parseDelegationTimeRulesConfig(new Map([[KEYS.minNoticeHours, raw]]));
    expect(out.config.minNoticeHours).toBe(expected);
    expect(out.invalidKeys).toEqual([]);
  });

  it.each(['abc', '-1', '1.5', '', '   '])('unusable value %j → default + reported', (raw) => {
    const out = parseDelegationTimeRulesConfig(
      new Map([
        [KEYS.minNoticeHours, raw],
        [KEYS.staleGraceWorkingDays, '2'],
      ]),
    );
    expect(out.config).toEqual({ minNoticeHours: 48, staleGraceWorkingDays: 2 });
    expect(out.invalidKeys).toEqual([KEYS.minNoticeHours]);
  });
});
