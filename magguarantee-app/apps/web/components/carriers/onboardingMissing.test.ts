// Phase 3.2 #3 + docs/14 §19.9.2 / §19.9.5 / §19.9.6 — which «Brak:» chips a
// carrier gets, when a chip is a button, and that every chip has its PL / EN
// strings (the button's accessible name is «{status} — {action}»).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { OnboardingDto } from '@magguarantee/shared';

import {
  fleetChipAction,
  missingFleetEntities,
  type MissingFleetEntity,
} from './onboardingMissing';

const onboarding = (flags: Partial<OnboardingDto>): OnboardingDto => {
  const base = { hasVehicle: true, hasTrailer: true, hasDriver: true, ...flags };
  return { ...base, isComplete: base.hasVehicle && base.hasTrailer && base.hasDriver };
};

describe('missingFleetEntities', () => {
  it('nothing for a complete carrier', () => {
    expect(missingFleetEntities(onboarding({}))).toEqual([]);
  });

  it('the missing ones in the fixed order ciągnik → naczepa → kierowca', () => {
    expect(
      missingFleetEntities(onboarding({ hasVehicle: false, hasTrailer: false, hasDriver: false })),
    ).toEqual(['vehicle', 'trailer', 'driver']);
    expect(missingFleetEntities(onboarding({ hasDriver: false }))).toEqual(['driver']);
    expect(missingFleetEntities(onboarding({ hasVehicle: false, hasDriver: false }))).toEqual([
      'vehicle',
      'driver',
    ]);
  });

  it('defensively nothing when isComplete is false but no flag is', () => {
    expect(
      missingFleetEntities({ hasVehicle: true, hasTrailer: true, hasDriver: true, isComplete: false }),
    ).toEqual([]);
  });
});

describe('fleetChipAction — when the chip is a button', () => {
  const open = (entity: MissingFleetEntity) => void entity;

  it('a button only with fleet.write AND a handler', () => {
    expect(fleetChipAction(true, open)).toBe(open);
    expect(fleetChipAction(false, open)).toBeUndefined();
  });

  it('no handler (the carriers table) → static, whatever the rights', () => {
    expect(fleetChipAction(true, undefined)).toBeUndefined();
    expect(fleetChipAction(false, undefined)).toBeUndefined();
  });
});

describe.each(['pl', 'en'] as const)('onboardingMissing strings — %s', (locale) => {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  const messages = JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
  const t = createTranslator({
    locale,
    messages,
    onError: (error) => {
      throw error;
    },
  });

  it.each(['vehicle', 'trailer', 'driver'] as const)('%s: status, action, form title', (entity) => {
    expect(t(`onboardingMissing.${entity}`)).not.toBe('');
    expect(t(`onboardingMissing.addAction.${entity}`)).not.toBe('');
  });

  it('the single-create titles name the carrier', () => {
    expect(t('vehicles.newVehicleForCarrier', { carrier: 'trans-pol' })).toContain('trans-pol');
    expect(t('trailers.newTrailerForCarrier', { carrier: 'trans-pol' })).toContain('trans-pol');
    expect(t('drivers.newDriverForCarrier', { carrier: 'trans-pol' })).toContain('trans-pol');
  });
});
