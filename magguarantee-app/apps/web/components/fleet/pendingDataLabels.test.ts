// docs/14 §19.10.1 / §19.10.6 — every catalogued pending key names a field
// label that exists in BOTH bundles, and the badge copy renders with the
// parameters <PendingDataBadge> passes (`onError` throws on a missing one).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PENDABLE_FIELDS, PENDING_ENTITIES, PENDING_KEYS } from '@magguarantee/shared';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import {
  pendingFieldLabelKey,
  pendingFieldLabelKeys,
  pendingFleetTotal,
} from './pendingDataLabels';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function translator(locale: 'pl' | 'en') {
  return createTranslator({
    locale,
    messages: load(locale) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  }) as (key: string, values?: Record<string, string | number>) => string;
}

describe('pendingFieldLabelKey', () => {
  it('maps the trailer type to the form label «Typ naczepy»', () => {
    expect(pendingFieldLabelKey('trailer', 'trailerTypeId')).toBe('trailers.fields.trailerType');
    expect(pendingFieldLabelKey('vehicle', 'certificateL')).toBe('vehicles.fields.certificateL');
    expect(pendingFieldLabelKey('carrier', 'accountEur')).toBe('carriers.fields.accountEur');
    expect(pendingFieldLabelKey('driver', 'idDocumentNumber')).toBe('drivers.fields.idDocumentNumber');
  });

  it('decision 15 keys name their form labels (rates, licence expiry)', () => {
    expect(pendingFieldLabelKey('vehicle', 'rateDe')).toBe('vehicles.fields.rateDe');
    expect(pendingFieldLabelKey('vehicle', 'rateImport')).toBe('vehicles.fields.rateImport');
    expect(pendingFieldLabelKey('driver', 'licenseExpiry')).toBe('drivers.fields.licenseExpiry');
    const pl = translator('pl');
    const en = translator('en');
    expect(
      ['rateDe', 'rateUe', 'rateExport', 'rateImport'].map((k) => pl(`vehicles.fields.${k}`)),
    ).toEqual(['Stawka DE', 'Stawka UE', 'Stawka eksport', 'Stawka import']);
    expect(
      ['rateDe', 'rateUe', 'rateExport', 'rateImport'].map((k) => en(`vehicles.fields.${k}`)),
    ).toEqual(['Rate DE', 'Rate UE', 'Rate export', 'Rate import']);
    expect(pl('drivers.fields.licenseExpiry')).toBe('Ważność prawa jazdy');
    expect(en('drivers.fields.licenseExpiry')).toBe('License expiry');
  });

  it('the row title lists a rate and the licence expiry like any other mark', () => {
    const pl = translator('pl');
    const labels = pendingFieldLabelKeys('vehicle', ['type', 'rateDe', 'rateUe']).map((k) => pl(k));
    expect(pl('pendingData.badgeTitle', { list: labels.join(', ') })).toBe(
      'Do uzupełnienia: Typ, Stawka DE, Stawka UE',
    );
    expect(pendingFieldLabelKeys('driver', ['licenseExpiry', 'phone'])).toEqual([
      'drivers.fields.licenseExpiry',
      'drivers.fields.phone',
    ]);
  });

  it.each(['pl', 'en'] as const)('every catalogued key has a label in %s', (locale) => {
    const t = translator(locale);
    for (const entity of PENDING_ENTITIES) {
      for (const key of PENDABLE_FIELDS[entity]) {
        expect(t(pendingFieldLabelKey(entity, key as never))).not.toBe('');
      }
    }
  });

  // docs/37 §4.5, docs/14 §19.12.4 / §19.12.6 — the non-field keys have no
  // form field: their label is `pendingData.markLabels.<key>`.
  it('a non-field key names its own mark label', () => {
    expect(pendingFieldLabelKey('vehicle', 'gpsAgreementScan')).toBe('pendingData.markLabels.gpsAgreementScan');
    expect(pendingFieldLabelKey('vehicle', 'countries')).toBe('pendingData.markLabels.countries');
    expect(pendingFieldLabelKey('trailer', 'certXlFile')).toBe('pendingData.markLabels.certXlFile');
    expect(pendingFieldLabelKey('driver', 'adrCertificateFile')).toBe('pendingData.markLabels.adrCertificateFile');
  });

  it.each(['pl', 'en'] as const)('every key of BOTH catalogues has a label in %s', (locale) => {
    const t = translator(locale);
    for (const entity of PENDING_ENTITIES) {
      for (const key of PENDING_KEYS[entity]) {
        expect(t(pendingFieldLabelKey(entity, key as never)), `${entity}.${key}`).not.toBe('');
      }
    }
  });

  it('the mark labels verbatim (§19.12.6)', () => {
    const pl = translator('pl');
    const en = translator('en');
    const keys = ['gpsAgreementScan', 'countries', 'certXlFile', 'adrCertificateFile'];
    expect(keys.map((k) => pl(`pendingData.markLabels.${k}`))).toEqual([
      'Umowa GPS',
      'GB / IT / FR',
      'Certyfikat XL',
      'Świadectwo ADR',
    ]);
    expect(keys.map((k) => en(`pendingData.markLabels.${k}`))).toEqual([
      'GPS agreement',
      'GB / IT / FR',
      'XL certificate',
      'ADR certificate',
    ]);
  });

  it('a record whose ONLY marks are non-field keys gets a titled row badge', () => {
    const pl = translator('pl');
    const labels = pendingFieldLabelKeys('vehicle', ['gpsAgreementScan', 'countries']).map((k) => pl(k));
    expect(pl('pendingData.badgeTitle', { list: labels.join(', ') })).toBe(
      'Do uzupełnienia: Umowa GPS, GB / IT / FR',
    );
  });
});

describe('pendingFieldLabelKeys', () => {
  it('drops unknown keys and keeps the order', () => {
    expect(pendingFieldLabelKeys('driver', ['languages', 'junk', 'phone'])).toEqual([
      'drivers.fields.languages',
      'drivers.fields.phone',
    ]);
  });
});

describe('pendingFleetTotal', () => {
  it('sums the three counts; 0 without a fleet block', () => {
    expect(pendingFleetTotal({ vehicles: 2, trailers: 0, drivers: 1 })).toBe(3);
    expect(pendingFleetTotal(null)).toBe(0);
    expect(pendingFleetTotal(undefined)).toBe(0);
  });
});

describe('badge copy (§19.10.6)', () => {
  it('PL texts verbatim', () => {
    const t = translator('pl');
    expect(t('pendingData.badge')).toBe('Do uzupełnienia');
    expect(t('pendingData.badgeTitle', { list: 'NIP, Telefon' })).toBe('Do uzupełnienia: NIP, Telefon');
    expect(t('pendingData.fleetTitle', { vehicles: 2, trailers: 1, drivers: 0 })).toBe(
      'Flota: 2 ciągn., 1 nacz., 0 kier.',
    );
    expect(t('pendingData.tabCount', { count: 3 })).toBe('3 do uzupełnienia');
    expect(t('opieka.attention.reason.pendingData')).toBe('Braki danych');
  });

  it('EN renders with the same parameters', () => {
    const t = translator('en');
    expect(t('pendingData.badge')).toBe('To complete');
    expect(t('pendingData.badgeTitle', { list: 'Tax ID' })).toBe('To complete: Tax ID');
    expect(t('pendingData.fleetTitle', { vehicles: 1, trailers: 0, drivers: 2 })).toContain('1 veh.');
    expect(t('pendingData.tabCount', { count: 1 })).toBe('1 to complete');
    expect(t('opieka.attention.reason.pendingData')).toBe('Missing data');
  });
});
