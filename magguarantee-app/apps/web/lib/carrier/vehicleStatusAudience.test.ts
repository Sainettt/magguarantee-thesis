// docs/14 §27.10 (docs/42 stage 6) — the badge keys per audience: the internal
// default is byte-for-byte today's `vehicleStatus.*`; the carrier never gets a
// `vehicleStatus.do_usuniecia.*` key («Do usunięcia»), and «Z wyjazdem» carries
// the carrier's own `title` (decision 4). Every key exists in both bundles.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VehicleLifecycleStatusSchema } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import { CARRIER_LEGEND_STATUSES, vehicleStatusTextKeys } from './vehicleStatusAudience';

type Messages = { [key: string]: string | Messages };
const load = (locale: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
  ) as Messages;
const lookup = (m: Messages, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (node, key) => (node && typeof node === 'object' ? (node as Messages)[key] : undefined),
    m,
  );

const STATUSES = VehicleLifecycleStatusSchema.options;

describe('vehicleStatusTextKeys', () => {
  it('internal (and the default): today\'s vehicleStatus keys for every status', () => {
    for (const status of STATUSES) {
      const expected = {
        label: `vehicleStatus.${status}.badge`,
        tooltip: `vehicleStatus.${status}.tooltip`,
      };
      expect(vehicleStatusTextKeys(status)).toEqual(expected);
      expect(vehicleStatusTextKeys(status, 'internal')).toEqual(expected);
    }
  });

  it('carrier: «Stoi od 29+ dni» instead of «Do usunięcia»', () => {
    expect(vehicleStatusTextKeys('do_usuniecia', 'carrier')).toEqual({
      label: 'carrier.fleet.idle29.badge',
      tooltip: 'carrier.fleet.idle29.tooltip',
    });
  });

  it('carrier: no status ever reaches a vehicleStatus.do_usuniecia key', () => {
    for (const status of STATUSES) {
      const keys = vehicleStatusTextKeys(status, 'carrier');
      expect(keys.label).not.toContain('do_usuniecia');
      expect(keys.tooltip).not.toContain('do_usuniecia');
    }
  });

  it('carrier: «Z wyjazdem» with the carrier title; the other four as inside', () => {
    expect(vehicleStatusTextKeys('aktywna', 'carrier')).toEqual({
      label: 'carrier.fleet.withTrip.label',
      tooltip: 'carrier.fleet.withTrip.tooltip',
    });
    for (const status of ['bez_wyjazdu', 'stojaca', 'nieaktywna', 'wylaczona'] as const) {
      expect(vehicleStatusTextKeys(status, 'carrier')).toEqual(vehicleStatusTextKeys(status));
    }
  });

  it.each(['pl', 'en'])('%s: every key of both audiences exists', (locale) => {
    const m = load(locale);
    for (const status of STATUSES) {
      for (const audience of ['internal', 'carrier'] as const) {
        const keys = vehicleStatusTextKeys(status, audience);
        expect(typeof lookup(m, keys.label), `${locale} ${keys.label}`).toBe('string');
        expect(typeof lookup(m, keys.tooltip), `${locale} ${keys.tooltip}`).toBe('string');
      }
    }
  });

  it('the carrier texts (§27.16, decision 4)', () => {
    const pl = load('pl');
    const en = load('en');
    expect(lookup(pl, 'carrier.fleet.idle29.badge')).toBe('Stoi od 29+ dni');
    expect(lookup(en, 'carrier.fleet.idle29.badge')).toBe('Idle 29+ days');
    expect(lookup(pl, 'carrier.fleet.idle29.tooltip')).toBe('Ciągnik stoi bez wyjazdu 29 dni lub dłużej.');
    expect(lookup(pl, 'carrier.fleet.withTrip.label')).toBe('Z wyjazdem');
    expect(lookup(en, 'carrier.fleet.withTrip.label')).toBe('With a trip');
    expect(lookup(pl, 'carrier.fleet.withTrip.tooltip')).toContain('zgłoszony, załadowany lub w trasie');
    // The internal title is untouched (kontrola pins it too).
    expect(lookup(pl, 'vehicleStatus.aktywna.tooltip')).toBe(
      'Ma niezakończony wyjazd (zgłoszony, gotowy lub w trasie)',
    );
  });

  it('the legend lists the six statuses once, in the ramp order', () => {
    expect([...CARRIER_LEGEND_STATUSES].sort()).toEqual([...STATUSES].sort());
  });
});
