// docs/14 §20.11 (docs/31 stage 11, 2026-11-05) — the «Urządzenia GPS» copy on
// the REAL message bundles:
//   - the contract keys exist in both locales (registry, vehicle form, vehicle
//     details, nav, the Kontrola A2 footer, permission labels, audit target);
//   - a sample of the PL contract texts is verbatim;
//   - every api error code (shared `GPS_DEVICE_ERROR`) has its own message;
//   - the ICU parameters render ({vehicle} — «WX 11113 · 117», plate first —,
//     {number}, {n}, {status});
//   - the stage-11 removal: `vehicles.fields.gpsMobilePhone` is gone;
//   - stage 13 / 17 (the device ID «ID urządzenia», docs/14 note after
//     §20.9.4): the key table is present in both locales, PL and EN verbatim,
//     its ICU parameters render, and the replaced keys
//     (`gpsDevices.actions.editNote`, `entityDetail.gpsDeviceId`) are gone;
//   - the admin rename (2026-11-06, docs/14 «Поправка 2026-11-06» before
//     §20.10): its three keys PL and EN verbatim, the permission label, and
//     the rename's «number is an ID» text is not the vehicle form's one.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { GPS_DEVICE_ERROR } from '@magguarantee/shared';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** §20.11 — the GPS rows of the contract (plus the stage-10 hand-off keys). */
const CONTRACT_KEYS = [
  'nav.gpsDevices',
  'opieka.kontrola.tile.freeDevices',
  'vehicles.fields.gpsDevice',
  'vehicles.fields.gpsDeviceDetail',
  'vehicles.gpsDevice.freeGroup',
  'vehicles.gpsDevice.addNew',
  'vehicles.gpsDevice.statusFree',
  'vehicles.gpsDevice.statusNew',
  'vehicles.gpsDevice.statusRemoved',
  'vehicles.gpsDevice.statusReplaced',
  'vehicles.gpsDevice.errorMounted',
  'vehicles.gpsDevice.errorService',
  'vehicles.gpsDevice.unavailable',
  'vehicles.gpsDevice.showInRegistry',
  'vehicles.gpsDevice.lookupError',
  'gpsDevices.title',
  'gpsDevices.subtitle',
  'gpsDevices.add',
  'gpsDevices.status.uzywany',
  'gpsDevices.status.wolny',
  'gpsDevices.status.serwis',
  'gpsDevices.statusTooltip.uzywany',
  'gpsDevices.statusTooltip.wolny',
  'gpsDevices.statusTooltip.serwis',
  'gpsDevices.tiles.all',
  'gpsDevices.tiles.filterAria',
  'gpsDevices.filters.search',
  'gpsDevices.filters.status',
  'gpsDevices.filters.statusAll',
  'gpsDevices.filters.clear',
  'gpsDevices.col.number',
  'gpsDevices.col.status',
  'gpsDevices.col.vehicle',
  'gpsDevices.col.notes',
  'gpsDevices.col.changed',
  'gpsDevices.col.actions',
  'gpsDevices.actions.mount',
  'gpsDevices.actions.unmount',
  'gpsDevices.actions.toService',
  'gpsDevices.actions.toFree',
  'gpsDevices.actions.edit',
  'gpsDevices.actions.delete',
  'gpsDevices.form.titleCreate',
  'gpsDevices.form.titleEdit',
  'gpsDevices.form.number',
  'gpsDevices.form.notes',
  'gpsDevices.form.duplicate',
  'gpsDevices.mount.title',
  'gpsDevices.mount.vehicle',
  'gpsDevices.mount.vehiclePlaceholder',
  'gpsDevices.mount.vehicleOption',
  'gpsDevices.mount.noAgreement',
  'gpsDevices.mount.submit',
  'gpsDevices.unmount.title',
  'gpsDevices.unmount.body',
  'gpsDevices.unmount.toFree',
  'gpsDevices.unmount.toService',
  'gpsDevices.unmount.submit',
  'gpsDevices.delete.title',
  'gpsDevices.delete.body',
  'gpsDevices.toast.mounted',
  'gpsDevices.toast.unmounted',
  'gpsDevices.toast.statusChanged',
  'gpsDevices.toast.deleted',
  'gpsDevices.empty.title',
  'gpsDevices.empty.filtered',
  'permissions.labels.gps_devices.read',
  'permissions.labels.gps_devices.manage',
  'permissions.labels.gps_devices.rename',
  'audit.targetTypes.GpsDevice',
] as const;

/** Verbatim PL texts of §20.11 (a sample — the ones users read most). */
const PL_VERBATIM: Readonly<Record<string, string>> = {
  'nav.gpsDevices': 'Urządzenia GPS',
  'vehicles.fields.gpsDevice': 'Numer urządzenia GPS',
  'vehicles.fields.gpsDeviceDetail': 'Urządzenie GPS',
  'gpsDevices.status.uzywany': 'Używane',
  'gpsDevices.status.wolny': 'Wolne',
  'gpsDevices.status.serwis': 'Serwis',
  'gpsDevices.subtitle': 'Rejestr lokalizatorów myfloat — wspólny dla wszystkich opiekunów',
  'gpsDevices.form.duplicate': 'Urządzenie o tym numerze już istnieje.',
  // docs/14 §19.13.5 (docs/37 decisions 8, 9) — the device counts in Kontrola
  // anyway; the mount marks the tractor «Do uzupełnienia».
  'gpsDevices.mount.noAgreement':
    'Ciągnik nie ma zatwierdzonej umowy GPS. Po montażu dostanie oznaczenie „Do uzupełnienia” i przewoźnik nie wybierze go do wyjazdu, dopóki umowa nie zostanie dodana i zatwierdzona. Umowę dodasz w formularzu ciągnika.',
  'vehicles.gpsDevice.statusNew':
    'Nowe urządzenie — po zapisaniu trafi do rejestru jako „Używane”.',
  'vehicles.gpsDevice.errorService':
    'Urządzenie jest w serwisie. Zmień jego status w „Urządzenia GPS”.',
  'audit.targetTypes.GpsDevice': 'Urządzenie GPS',
};

/** Stage 13 — the key table of the note after §20.9.4 (GPS rows), PL / EN verbatim. */
const STAGE_13: Readonly<Record<string, { pl: string; en: string }>> = {
  'gpsDevices.filters.search': {
    // docs/32 (2026-11-05) — the side number is searchable (the api matched it already);
    // 2026-11-19 — the plate is named before it.
    pl: 'Szukaj: numer, ID, nr rej., nr boczny, przewoźnik',
    en: 'Search: number, ID, plate, side no., carrier',
  },
  'gpsDevices.col.gpsId': { pl: 'ID urządzenia', en: 'Device ID' },
  'gpsDevices.noGpsId': { pl: 'brak ID', en: 'no ID' },
  'gpsDevices.actions.edit': { pl: 'Edytuj', en: 'Edit' },
  'gpsDevices.form.gpsId': { pl: 'ID urządzenia', en: 'Device ID' },
  'gpsDevices.form.gpsIdRequired': { pl: 'Podaj ID urządzenia.', en: 'Enter the device ID.' },
  'gpsDevices.form.gpsIdTooLong': {
    pl: 'ID urządzenia — maks. {max} znaków.',
    en: 'Device ID — max {max} characters.',
  },
  'gpsDevices.form.gpsIdMissingHint': {
    pl: 'Urządzenie nie ma jeszcze ID. Uzupełnij, gdy je poznasz.',
    en: 'This device has no ID yet. Fill it in once you know it.',
  },
  'gpsDevices.errors.GPS_DEVICE_GPS_ID_TAKEN': {
    pl: 'Urządzenie o tym ID już istnieje.',
    en: 'A device with this ID already exists.',
  },
  'vehicles.gpsDevice.idLine': { pl: 'ID: {gpsId}', en: 'ID: {gpsId}' },
  'vehicles.gpsDevice.errorIsGpsId': {
    pl: '„{value}” to ID urządzenia {number}. Wybierz je z listy — w tym polu zapisuje się numer.',
    en: '“{value}” is the ID of device {number}. Pick it from the list — this field stores the number.',
  },
};

/** Removed by stage 13 (replaced, see the note). */
const STAGE_13_REMOVED = ['gpsDevices.actions.editNote', 'entityDetail.gpsDeviceId'] as const;

/** The admin rename (2026-11-06) — the key table of the «Поправка 2026-11-06», PL / EN verbatim. */
const RENAME: Readonly<Record<string, { pl: string; en: string }>> = {
  'gpsDevices.form.numberRenameHint': {
    pl: 'Rozpoczęte wyjazdy zachowają w historii dotychczasowy numer.',
    en: 'Trips already started keep the previous number in their history.',
  },
  'gpsDevices.form.numberIsGpsId': {
    pl: 'Ten tekst jest ID urządzenia w rejestrze. Numer nie może być taki sam jak żadne ID.',
    en: 'This text is a device ID in the registry. The number cannot match any device ID.',
  },
  'gpsDevices.errors.GPS_DEVICE_RENAME_FORBIDDEN': {
    pl: 'Numer urządzenia może zmienić tylko administrator.',
    en: 'Only an administrator can change the device number.',
  },
};

describe.each(['pl', 'en'] as const)('%s bundle — «Urządzenia GPS»', (locale) => {
  const messages = load(locale);
  const t = createTranslator({ locale, messages: messages as AbstractIntlMessages });

  it('has every contract key', () => {
    const missing = CONTRACT_KEYS.filter((k) => typeof lookup(messages, k) !== 'string');
    expect(missing).toEqual([]);
  });

  it('every api error code has its own registry message', () => {
    const missing = Object.values(GPS_DEVICE_ERROR).filter(
      (code) => typeof lookup(messages, `gpsDevices.errors.${code}`) !== 'string',
    );
    expect(missing).toEqual([]);
    expect(typeof lookup(messages, 'gpsDevices.errors.GPS_DEVICE_MOUNTED_ELSEWHERE_UNKNOWN')).toBe(
      'string',
    );
    expect(typeof lookup(messages, 'gpsDevices.errors.notFound')).toBe('string');
    expect(typeof lookup(messages, 'gpsDevices.errors.generic')).toBe('string');
  });

  it('renders the ICU parameters', () => {
    // The vehicle is the one-line label «WX 11113 · 117» (`formatVehicleLabel`).
    expect(t('vehicles.gpsDevice.errorMounted', { vehicle: 'WX 11113 · 117' })).toContain(
      'WX 11113 · 117',
    );
    expect(
      t('gpsDevices.errors.GPS_DEVICE_MOUNTED_ELSEWHERE', { vehicle: 'WX 11113 · 117' }),
    ).toContain('WX 11113 · 117');
    expect(t('vehicles.gpsDevice.mountedIn', { vehicle: 'WX 11113 · 117' })).toContain(
      'WX 11113 · 117',
    );
    expect(t('gpsDevices.unmount.body', { vehicle: 'WX 11113 · 117' })).toContain(
      'WX 11113 · 117',
    );
    expect(t('vehicles.gpsDevice.statusRemoved', { number: '4412 553 101' })).toContain(
      '4412 553 101',
    );
    expect(t('vehicles.gpsDevice.addNew', { number: '4412 553 120' })).toContain('4412 553 120');
    expect(t('opieka.kontrola.tile.freeDevices', { n: 6 })).toContain('6');
    expect(
      t('gpsDevices.toast.statusChanged', { number: '4412 553 117', status: 'Serwis' }),
    ).toContain('Serwis');
    expect(
      t('gpsDevices.mount.vehicleOption', { vehicle: 'WGM1234 · 7', carrier: 'Trans-Pol' }),
    ).toBe('WGM1234 · 7 · Trans-Pol');
  });

  it('docs/32 — no «bok» variant of the mount option is left', () => {
    expect(lookup(messages, 'gpsDevices.mount.vehicleOptionNoSide')).toBeUndefined();
    expect(lookup(messages, 'gpsDevices.mount.vehicleOption')).toBe('{vehicle} · {carrier}');
  });

  it('the free-text GPS field label is gone (stage 11 — web reads `gpsDevice`)', () => {
    expect(lookup(messages, 'vehicles.fields.gpsMobilePhone')).toBeUndefined();
  });

  it.each(Object.entries(STAGE_13))('stage 13 — %s is verbatim', (key, text) => {
    expect(lookup(messages, key)).toBe(text[locale]);
  });

  it.each(STAGE_13_REMOVED)('stage 13 — %s is gone', (key) => {
    expect(lookup(messages, key)).toBeUndefined();
  });

  it('stage 13 — the device-ID messages render their parameters', () => {
    expect(t('vehicles.gpsDevice.idLine', { gpsId: '86120345' })).toBe('ID: 86120345');
    const isId = t('vehicles.gpsDevice.errorIsGpsId', { value: '86120345', number: 'MOB1234101' });
    expect(isId).toContain('86120345');
    expect(isId).toContain('MOB1234101');
    expect(t('gpsDevices.form.gpsIdTooLong', { max: 64 })).toContain('64');
    // The holder-less fallback of the vehicle form (a code-only 409).
    expect(t('gpsDevices.errors.GPS_DEVICE_NUMBER_IS_GPS_ID')).not.toBe(
      'gpsDevices.errors.GPS_DEVICE_NUMBER_IS_GPS_ID',
    );
  });

  it.each(Object.entries(RENAME))('rename (2026-11-06) — %s is verbatim', (key, text) => {
    expect(lookup(messages, key)).toBe(text[locale]);
  });

  it('rename (2026-11-06) — the field text of «number is an ID» is not the vehicle form’s', () => {
    // The rename has no list to pick from; the vehicle form's `errors.*` text
    // («Wybierz… z listy») stays for the combobox.
    expect(lookup(messages, 'gpsDevices.form.numberIsGpsId')).not.toBe(
      lookup(messages, 'gpsDevices.errors.GPS_DEVICE_NUMBER_IS_GPS_ID'),
    );
    // The read-only note stays for the opiekun.
    expect(typeof lookup(messages, 'gpsDevices.form.numberReadOnly')).toBe('string');
  });

  if (locale === 'pl') {
    it.each(Object.entries(PL_VERBATIM))('%s is verbatim §20.11', (key, text) => {
      expect(lookup(messages, key)).toBe(text);
    });
  }
});
