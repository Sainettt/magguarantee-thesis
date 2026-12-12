// docs/37 §4 — the pure contract of «Tryb uzupełniania danych»: the optional
// keys of a fill-mode create, its marks and placeholders (pinned to the
// docs/36 §3.1 p. 10 table the import writes), and the lazy auto-off.

import { describe, expect, it } from 'vitest';

import { DATA_FILL_MODE_CONFIG_KEYS } from '../src/constants/data-fill-mode';
import {
  FILL_MODE_OPTIONAL_KEYS,
  dataFillModeStatus,
  fillModeCreate,
  isDataFillModeActive,
  isFillModeOptionalKey,
  pendingKeysOnCreate,
} from '../src/domain/data-fill-mode';
import {
  PENDABLE_FIELDS,
  PENDING_ENTITIES,
  isPendingKey,
  stalePendingKeys,
} from '../src/domain/pending-fields';

const UUID = '11111111-1111-4111-8111-111111111111';
const STD_TYPE = '22222222-2222-4222-8222-222222222222';

const NO_FILES = { fileCategories: [] } as const;

// ─── FILL_MODE_OPTIONAL_KEYS ─────────────────────────────

describe('FILL_MODE_OPTIONAL_KEYS', () => {
  it('is every value-pendable key + carrier registryKind / insuranceExpiresAt', () => {
    expect(FILL_MODE_OPTIONAL_KEYS).toEqual({
      carrier: [...PENDABLE_FIELDS.carrier, 'registryKind', 'insuranceExpiresAt'],
      vehicle: [...PENDABLE_FIELDS.vehicle],
      trailer: [...PENDABLE_FIELDS.trailer],
      driver: [...PENDABLE_FIELDS.driver],
    });
  });

  it('never holds an identity-minimum key (docs/37 decision 2)', () => {
    const identity = {
      carrier: ['login', 'name', 'opiekunId'],
      vehicle: ['carrierId', 'plateNumber'],
      trailer: ['carrierId', 'plateNumber'],
      driver: ['carrierId', 'firstName', 'lastName'],
    } as const;
    for (const entity of PENDING_ENTITIES) {
      for (const key of identity[entity]) expect(isFillModeOptionalKey(entity, key)).toBe(false);
    }
  });

  it('isFillModeOptionalKey', () => {
    expect(isFillModeOptionalKey('carrier', 'registryKind')).toBe(true);
    expect(isFillModeOptionalKey('carrier', 'nip')).toBe(true);
    expect(isFillModeOptionalKey('vehicle', 'registryKind')).toBe(false);
    expect(isFillModeOptionalKey('vehicle', 'gb')).toBe(false);
    expect(isFillModeOptionalKey('driver', 'licenseExpiry')).toBe(true);
  });
});

// ─── Placeholders — pinned to docs/36 §3.1 p. 10 ─────────

describe('pendingKeysOnCreate — an all-empty create gets the docs/36 §3.1 p. 10 placeholders', () => {
  it('carrier: texts \'\', per-login e-mail for email AND ordersEmail, insuranceValue 0', () => {
    const plan = pendingKeysOnCreate('carrier', { login: 'Trans-Pol' }, NO_FILES);
    expect(plan.pendingFields).toEqual([...PENDABLE_FIELDS.carrier]);
    expect(plan.placeholders).toEqual({
      email: 'brak+trans-pol@myfloat.invalid',
      ordersEmail: 'brak+trans-pol@myfloat.invalid',
      nip: '',
      contactPerson: '',
      phone: '',
      accountEur: '',
      companyAddress: '',
      insuranceValue: 0,
    });
  });

  it('vehicle: certificateL false, type STD, the four rates NULL', () => {
    const plan = pendingKeysOnCreate('vehicle', { gb: true, it: true }, NO_FILES);
    expect(plan.pendingFields).toEqual([...PENDABLE_FIELDS.vehicle]);
    expect(plan.placeholders).toEqual({
      certificateL: false,
      type: 'STD',
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
    });
  });

  it('trailer: the STD type id the caller passes, sideClearance 0', () => {
    const plan = pendingKeysOnCreate('trailer', {}, { fileCategories: [], stdTrailerTypeId: STD_TYPE });
    expect(plan.pendingFields).toEqual(['trailerTypeId', 'sideClearance']);
    expect(plan.placeholders).toEqual({ trailerTypeId: STD_TYPE, sideClearance: 0 });
  });

  it('trailer: no STD type → the placeholder is null (the api answers 422)', () => {
    const plan = pendingKeysOnCreate('trailer', {}, { fileCategories: [], stdTrailerTypeId: null });
    expect(plan.pendingFields).toContain('trailerTypeId');
    expect(plan.placeholders.trailerTypeId).toBeNull();
  });

  it('driver: texts \'\', nationality OTHER, languages [], licenseExpiry NULL', () => {
    const plan = pendingKeysOnCreate('driver', {}, NO_FILES);
    expect(plan.pendingFields).toEqual([...PENDABLE_FIELDS.driver]);
    expect(plan.placeholders).toEqual({
      phone: '',
      idDocumentNumber: '',
      nationality: 'OTHER',
      languages: [],
      licenseExpiry: null,
    });
  });

  // The same values the carrier import writes (tools/carrier-import/lib/records.js,
  // carrierRecord / vehicleRecord / trailerRecord / driverRecord — `orPending(key,
  // value, placeholder)` and `?? (pending.add(key), placeholder)`): one table, two
  // writers. The tool is not imported here (own deps, outside the workspace).
  it('the carrier placeholder e-mail is the import one — lower-cased login, .invalid', () => {
    const plan = pendingKeysOnCreate('carrier', { login: 'A.B_c-1' }, NO_FILES);
    expect(plan.placeholders.email).toBe('brak+a.b_c-1@myfloat.invalid');
    expect(plan.placeholders.ordersEmail).toBe(plan.placeholders.email);
  });
});

// ─── Marks of value keys ─────────────────────────────────

describe('pendingKeysOnCreate — value keys', () => {
  const FULL_CARRIER = {
    login: 'trans-pol',
    email: 'biuro@trans-pol.pl',
    ordersEmail: 'zlecenia@trans-pol.pl',
    nip: '5250001009',
    contactPerson: 'Jan Nowak',
    phone: '+48 600 000 000',
    accountEur: 'PL61109010140000071219812874',
    companyAddress: 'ul. Prosta 1',
    insuranceValue: 300_000,
  };

  it('a complete carrier gets no mark and no placeholder', () => {
    expect(pendingKeysOnCreate('carrier', FULL_CARRIER, NO_FILES)).toEqual({
      pendingFields: [],
      placeholders: {},
    });
  });

  it('marks only what is empty — partial fill', () => {
    const { nip: _n, accountEur: _a, ...rest } = FULL_CARRIER;
    const plan = pendingKeysOnCreate('carrier', rest, NO_FILES);
    expect(plan.pendingFields).toEqual(['nip', 'accountEur']);
    expect(plan.placeholders).toEqual({ nip: '', accountEur: '' });
  });

  it('a blank text is empty (the clearing rule) and its placeholder overwrites it', () => {
    const plan = pendingKeysOnCreate('carrier', { ...FULL_CARRIER, contactPerson: '   ' }, NO_FILES);
    expect(plan.pendingFields).toEqual(['contactPerson']);
    expect({ ...FULL_CARRIER, contactPerson: '   ', ...plan.placeholders }.contactPerson).toBe('');
  });

  it('values equal to a placeholder are ANSWERS where the column has no «empty»', () => {
    expect(
      pendingKeysOnCreate(
        'vehicle',
        { certificateL: false, type: 'STD', rateDe: 0, rateUe: 0, rateExport: 0, rateImport: 0, gb: true, it: true },
        NO_FILES,
      ).pendingFields,
    ).toEqual([]);
    expect(
      pendingKeysOnCreate(
        'trailer',
        { trailerTypeId: UUID, sideClearance: 0 },
        { fileCategories: [], stdTrailerTypeId: null },
      ).pendingFields,
    ).toEqual([]);
    expect(
      pendingKeysOnCreate(
        'driver',
        { phone: '+48 1', idDocumentNumber: 'AB1', nationality: 'OTHER', languages: ['PL'], licenseExpiry: '2030-01-01' },
        NO_FILES,
      ).pendingFields,
    ).toEqual([]);
  });

  it('driver: an empty languages list is marked', () => {
    const plan = pendingKeysOnCreate(
      'driver',
      { phone: '+48 1', idDocumentNumber: 'AB1', nationality: 'PL', languages: [], licenseExpiry: '2030-01-01' },
      NO_FILES,
    );
    expect(plan.pendingFields).toEqual(['languages']);
    expect(plan.placeholders).toEqual({ languages: [] });
  });

  it('every mark it writes is a catalogued key', () => {
    const plans = [
      pendingKeysOnCreate('carrier', { login: 'x' }, NO_FILES).pendingFields,
      pendingKeysOnCreate('vehicle', { gpsDeviceNumber: '1' }, NO_FILES).pendingFields,
      pendingKeysOnCreate('trailer', { certXl: true }, { fileCategories: [], stdTrailerTypeId: null }).pendingFields,
      pendingKeysOnCreate('driver', { adr: true }, NO_FILES).pendingFields,
    ];
    const entities = ['carrier', 'vehicle', 'trailer', 'driver'] as const;
    plans.forEach((keys, i) => {
      for (const key of keys) expect(isPendingKey(entities[i]!, key)).toBe(true);
    });
  });
});

// ─── Marks of non-field keys ─────────────────────────────

describe('pendingKeysOnCreate — non-field keys', () => {
  const VEHICLE = {
    certificateL: true,
    type: 'MEGA',
    rateDe: 1,
    rateUe: 1,
    rateExport: 1,
    rateImport: 1,
    gb: true,
    it: true,
    fr: false,
  };

  it('vehicle gpsAgreementScan: a device number without a gps file part', () => {
    expect(
      pendingKeysOnCreate('vehicle', { ...VEHICLE, gpsDeviceNumber: '4412 553 101' }, NO_FILES)
        .pendingFields,
    ).toEqual(['gpsAgreementScan']);
  });

  it('vehicle gpsAgreementScan: not with the gps file part, not without a device', () => {
    expect(
      pendingKeysOnCreate(
        'vehicle',
        { ...VEHICLE, gpsDeviceNumber: '4412 553 101' },
        { fileCategories: ['gps'] },
      ).pendingFields,
    ).toEqual([]);
    expect(pendingKeysOnCreate('vehicle', VEHICLE, NO_FILES).pendingFields).toEqual([]);
    expect(
      pendingKeysOnCreate('vehicle', { ...VEHICLE, gpsDeviceNumber: null }, NO_FILES).pendingFields,
    ).toEqual([]);
  });

  it('vehicle gpsAgreementScan: a porozumienie file part does not stand in for the umowa', () => {
    expect(
      pendingKeysOnCreate(
        'vehicle',
        { ...VEHICLE, gpsDeviceNumber: '1' },
        { fileCategories: ['agreement'] },
      ).pendingFields,
    ).toEqual(['gpsAgreementScan']);
  });

  it.each([
    [{ gb: true, it: false, fr: false }, ['countries']],
    [{ gb: undefined, it: undefined, fr: undefined }, ['countries']],
    [{ gb: null, it: true, fr: null }, ['countries']],
    [{ gb: true, it: true, fr: false }, []],
    [{ gb: false, it: true, fr: true }, []],
  ])('vehicle countries: %j → %j', (countries, expected) => {
    expect(pendingKeysOnCreate('vehicle', { ...VEHICLE, ...countries }, NO_FILES).pendingFields).toEqual(
      expected,
    );
  });

  it('trailer certXlFile: certXl without the cert_xl file part', () => {
    const ctx = { fileCategories: [], stdTrailerTypeId: null };
    const base = { trailerTypeId: UUID, sideClearance: 2.5 };
    expect(pendingKeysOnCreate('trailer', { ...base, certXl: true }, ctx).pendingFields).toEqual([
      'certXlFile',
    ]);
    expect(
      pendingKeysOnCreate('trailer', { ...base, certXl: true }, { ...ctx, fileCategories: ['cert_xl'] })
        .pendingFields,
    ).toEqual([]);
    expect(pendingKeysOnCreate('trailer', { ...base, certXl: false }, ctx).pendingFields).toEqual([]);
    expect(pendingKeysOnCreate('trailer', base, ctx).pendingFields).toEqual([]);
  });

  it('driver adrCertificateFile: adr without the adr file part', () => {
    const base = {
      phone: '+48 1',
      idDocumentNumber: 'AB1',
      nationality: 'PL',
      languages: ['PL'],
      licenseExpiry: '2030-01-01',
    };
    expect(pendingKeysOnCreate('driver', { ...base, adr: true }, NO_FILES).pendingFields).toEqual([
      'adrCertificateFile',
    ]);
    expect(
      pendingKeysOnCreate('driver', { ...base, adr: true }, { fileCategories: ['adr'] }).pendingFields,
    ).toEqual([]);
    expect(pendingKeysOnCreate('driver', { ...base, adr: false }, NO_FILES).pendingFields).toEqual([]);
  });

  it('value keys first, then non-field keys; non-field keys have no placeholder', () => {
    const plan = pendingKeysOnCreate('vehicle', { gpsDeviceNumber: '1', gb: true }, NO_FILES);
    expect(plan.pendingFields).toEqual([
      ...PENDABLE_FIELDS.vehicle,
      'gpsAgreementScan',
      'countries',
    ]);
    expect(Object.keys(plan.placeholders)).toEqual([...PENDABLE_FIELDS.vehicle]);
  });

  it('a fresh non-field mark is not stale for the record as created', () => {
    const plan = pendingKeysOnCreate('vehicle', { ...VEHICLE, gpsDeviceNumber: '1', it: false }, NO_FILES);
    expect(
      stalePendingKeys('vehicle', plan.pendingFields, {
        gpsDevice: { status: 'uzywany' },
        gb: true,
        it: false,
        fr: false,
        attachments: [],
      }),
    ).toEqual(plan.pendingFields);
  });
});

// ─── The switch ──────────────────────────────────────────

describe('DATA_FILL_MODE_CONFIG_KEYS', () => {
  it('names the two app_config rows of docs/37 §4.1', () => {
    expect(DATA_FILL_MODE_CONFIG_KEYS).toEqual({
      enabled: 'data_fill_mode_enabled',
      until: 'data_fill_mode_until',
    });
  });
});

describe('isDataFillModeActive', () => {
  const TODAY = '2026-11-19';

  it('until = today → active (the end day is inclusive)', () => {
    expect(isDataFillModeActive({ enabled: true, until: TODAY }, TODAY)).toBe(true);
  });

  it('until = yesterday → inactive (lazy auto-off)', () => {
    expect(isDataFillModeActive({ enabled: true, until: '2026-11-18' }, TODAY)).toBe(false);
  });

  it('until in the future → active; across a year boundary too', () => {
    expect(isDataFillModeActive({ enabled: true, until: '2026-11-20' }, TODAY)).toBe(true);
    expect(isDataFillModeActive({ enabled: true, until: '2027-01-01' }, '2026-12-31')).toBe(true);
    expect(isDataFillModeActive({ enabled: true, until: '2026-12-31' }, '2027-01-01')).toBe(false);
  });

  it('no end date → active while enabled', () => {
    expect(isDataFillModeActive({ enabled: true, until: null }, TODAY)).toBe(true);
  });

  it('disabled → inactive, whatever the date', () => {
    expect(isDataFillModeActive({ enabled: false, until: null }, TODAY)).toBe(false);
    expect(isDataFillModeActive({ enabled: false, until: '2099-01-01' }, TODAY)).toBe(false);
  });

  it('fails closed on a malformed date', () => {
    expect(isDataFillModeActive({ enabled: true, until: '2026-02-30' }, TODAY)).toBe(false);
    expect(isDataFillModeActive({ enabled: true, until: 'soon' }, TODAY)).toBe(false);
    expect(isDataFillModeActive({ enabled: true, until: '2027-01-01' }, '19.11.2026')).toBe(false);
  });
});

describe('dataFillModeStatus', () => {
  it('active with its end day, or inactive with null', () => {
    expect(dataFillModeStatus({ enabled: true, until: '2026-11-30' }, '2026-11-19')).toEqual({
      active: true,
      until: '2026-11-30',
    });
    expect(dataFillModeStatus({ enabled: true, until: null }, '2026-11-19')).toEqual({
      active: true,
      until: null,
    });
    expect(dataFillModeStatus({ enabled: true, until: '2026-11-18' }, '2026-11-19')).toEqual({
      active: false,
      until: null,
    });
    expect(dataFillModeStatus({ enabled: false, until: null }, '2026-11-19')).toEqual({
      active: false,
      until: null,
    });
  });
});

// ─── fillModeCreate — the merge the api writes (stage B) ─

describe('fillModeCreate', () => {
  it('values = the DTO with its placeholders over it; pendingFields = the plan', () => {
    const dto = { login: 'trans-pol', name: 'Trans-Pol', nip: '5250001009', contactPerson: '  ' };
    const { values, pendingFields } = fillModeCreate('carrier', dto, NO_FILES);
    expect(values).toMatchObject({
      login: 'trans-pol',
      name: 'Trans-Pol',
      nip: '5250001009',
      contactPerson: '',
      email: 'brak+trans-pol@myfloat.invalid',
      ordersEmail: 'brak+trans-pol@myfloat.invalid',
      insuranceValue: 0,
    });
    expect(pendingFields).toEqual(pendingKeysOnCreate('carrier', dto, NO_FILES).pendingFields);
  });

  it('every pendable key is defined afterwards (rates / licenseExpiry as null)', () => {
    const vehicle = fillModeCreate('vehicle', {}, NO_FILES).values;
    for (const key of PENDABLE_FIELDS.vehicle) expect(vehicle[key]).not.toBeUndefined();
    const driver = fillModeCreate('driver', {}, NO_FILES).values;
    for (const key of PENDABLE_FIELDS.driver) expect(driver[key]).not.toBeUndefined();
    expect(driver.licenseExpiry).toBeNull();
  });

  it('keeps non-pendable keys of the DTO untouched and does not mutate it', () => {
    const dto = { certXl: true, notes: 'n', trailerTypeId: UUID };
    const { values, pendingFields } = fillModeCreate('trailer', dto, {
      fileCategories: [],
      stdTrailerTypeId: STD_TYPE,
    });
    expect(values).toMatchObject({ certXl: true, notes: 'n', trailerTypeId: UUID, sideClearance: 0 });
    expect(pendingFields).toEqual(['sideClearance', 'certXlFile']);
    expect(dto).toEqual({ certXl: true, notes: 'n', trailerTypeId: UUID });
  });
});
