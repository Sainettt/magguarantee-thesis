// docs/37 §4.2, §4.4 — the wire side of «Tryb uzupełniania danych»: the
// relaxed create bodies (derived from the strict ones, which stay unchanged)
// and the settings / status DTOs.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CreateCarrierFillModeObjectSchema,
  CreateCarrierFillModeSchema,
  CreateCarrierSchema,
  CreateDriverFillModeObjectSchema,
  CreateDriverFillModeSchema,
  CreateDriverSchema,
  CreateTrailerFillModeObjectSchema,
  CreateTrailerFillModeSchema,
  CreateTrailerSchema,
  CreateVehicleFillModeObjectSchema,
  CreateVehicleFillModeSchema,
  CreateVehicleSchema,
  DATA_FILL_MODE_CONFIG_KEYS,
  DATA_FILL_MODE_UNTIL_IN_PAST,
  DATA_FILL_MODE_UNTIL_IN_PAST_MESSAGE,
  DataFillModeSettingsDtoSchema,
  DataFillModeStatusDtoSchema,
  FILL_MODE_OPTIONAL_KEYS,
  TRAILER_PLACEHOLDER_TYPE_NAME,
  TRAILER_STD_TYPE_MISSING,
  TRAILER_STD_TYPE_MISSING_MESSAGE,
  UpdateDataFillModeSchema,
  UpdateVehicleSchema,
  isDataFillModeActive,
  pendingKeysOnCreate,
  placeholderEmailFor,
  refineFillModeVehicle,
  stalePendingKeys,
} from '../src';

const UUID = '11111111-1111-4111-8111-111111111111';
const PLANNER = '22222222-2222-4222-8222-222222222222';
const TEAM = '33333333-3333-4333-8333-333333333333';

type Body = Record<string, unknown>;
type Parsed = { success: true; data: unknown } | { success: false; error: z.ZodError };

/** The top-level keys with issues, in issue order, each once (`login` may fail min AND regex). */
function paths(r: Parsed): string[] {
  if (r.success) return [];
  return [...new Set(r.error.issues.map((i) => String(i.path[0] ?? '')))];
}

function without(body: Body, key: string): Body {
  const { [key]: _drop, ...rest } = body;
  return rest;
}

// ─── Strict-valid fixtures (the bodies of the existing create tests) ──

const CARRIER: Body = {
  login: 'trans-pol',
  email: 'biuro@trans-pol.pl',
  name: 'Trans-Pol',
  nip: '5250001009',
  contactPerson: 'Jan Nowak',
  phone: '+48 600 000 000',
  ordersEmail: 'zlecenia@trans-pol.pl',
  accountEur: 'PL61109010140000071219812874',
  insuranceValue: 300_000,
  companyAddress: 'ul. Prosta 1, 00-001 Warszawa',
  opiekunId: UUID,
  registryKind: 'ceidg',
  insuranceExpiresAt: '2027-03-31',
};

const VEHICLE: Body = {
  carrierId: UUID,
  plateNumber: 'WX 11113',
  plannerId: PLANNER,
  dispatchTeamId: TEAM,
  certificateL: true,
  type: 'STD',
  gb: true,
  it: true,
  rateDe: 0.5,
  rateUe: 0.5,
  rateExport: 0.5,
  rateImport: 0.5,
};

const FUEL_CARD = {
  fuelCard: true,
  agreement: true,
  fuelCardNumber: '1234567890123456',
  fuelCardExpiry: '2030-01-01',
  fuelCardPin: '1234',
};

const TRAILER: Body = {
  carrierId: UUID,
  plateNumber: 'NA 0001',
  trailerTypeId: UUID,
  sideClearance: 2.7,
};

const DRIVER: Body = {
  carrierId: UUID,
  firstName: 'Jan',
  lastName: 'Kowalski',
  phone: '+48 600 000 001',
  idDocumentNumber: 'DL123456',
  licenseExpiry: '2030-06-30',
  nationality: 'PL',
  languages: ['PL', 'EN'],
};

const STRICT_FIXTURES: Array<[string, z.ZodTypeAny, z.ZodTypeAny, Body]> = [
  ['carrier — base', CreateCarrierSchema, CreateCarrierFillModeSchema, CARRIER],
  [
    'carrier — kabotaż DE with its date',
    CreateCarrierSchema,
    CreateCarrierFillModeSchema,
    { ...CARRIER, cabotageDe: true, cabotageDeExpiresAt: '2027-06-30' },
  ],
  [
    'carrier — KRS, VAT, PLN account, terms, password',
    CreateCarrierSchema,
    CreateCarrierFillModeSchema,
    {
      ...CARRIER,
      registryKind: 'krs',
      vatId: 'PL5250001009',
      accountPln: 'PL27114020040000300201355387',
      paymentTerms: 14,
      numberOfVehicle: 3,
      company: 'Trans-Pol Sp. z o.o.',
      password: 'a-long-password-1',
    },
  ],
  ['carrier — empty vatId part', CreateCarrierSchema, CreateCarrierFillModeSchema, { ...CARRIER, vatId: '' }],
  ['vehicle — base', CreateVehicleSchema, CreateVehicleFillModeSchema, VEHICLE],
  [
    'vehicle — GPS device number (trimmed)',
    CreateVehicleSchema,
    CreateVehicleFillModeSchema,
    { ...VEHICLE, gpsDeviceNumber: ' 4412 553 101 ' },
  ],
  ['vehicle — fuel card + porozumienie', CreateVehicleSchema, CreateVehicleFillModeSchema, { ...VEHICLE, ...FUEL_CARD }],
  [
    'vehicle — waste, ADR, extras',
    CreateVehicleSchema,
    CreateVehicleFillModeSchema,
    {
      ...VEHICLE,
      wasteAllowed: true,
      wasteCountries: ['DE', 'NL'],
      adr: true,
      adrClasses: ['3', '8'],
      fr: true,
      ratesPlusTolls: true,
      euro: 'VI',
      notes: 'uwagi',
      sideNumber: 'M-101',
      active: true,
    },
  ],
  [
    'vehicle — without planista and team',
    CreateVehicleSchema,
    CreateVehicleFillModeSchema,
    { ...VEHICLE, plannerId: null, dispatchTeamId: null },
  ],
  [
    'vehicle — zero rates, certificate L «Nie»',
    CreateVehicleSchema,
    CreateVehicleFillModeSchema,
    { ...VEHICLE, certificateL: false, rateDe: 0, rateUe: 0, rateExport: 0, rateImport: 0 },
  ],
  ['trailer — base', CreateTrailerSchema, CreateTrailerFillModeSchema, TRAILER],
  ['trailer — side clearance 0', CreateTrailerSchema, CreateTrailerFillModeSchema, { ...TRAILER, sideClearance: 0 }],
  [
    'trailer — securing, roofs, certificate XL, dimensions',
    CreateTrailerSchema,
    CreateTrailerFillModeSchema,
    {
      ...TRAILER,
      belts: true,
      beltsCount: 3,
      mats: true,
      matsCount: 10,
      beams: true,
      beamsCount: 4,
      slidingRoof: true,
      edscha: false,
      liftingRoof: true,
      palletBox: true,
      certXl: true,
      certXlValid: false,
      multilock: false,
      innerLength: 13.6,
      innerWidth: 2.48,
      innerHeight: 2.7,
      capacity: 24,
      notes: 'n',
    },
  ],
  [
    'trailer — flags off with null counts',
    CreateTrailerSchema,
    CreateTrailerFillModeSchema,
    { ...TRAILER, belts: false, beltsCount: null, mats: false, matsCount: null },
  ],
  ['driver — base', CreateDriverSchema, CreateDriverFillModeSchema, DRIVER],
  [
    'driver — ADR, e-mail, second phone, no carrierId (carrier caller)',
    CreateDriverSchema,
    CreateDriverFillModeSchema,
    {
      ...without(DRIVER, 'carrierId'),
      adr: true,
      adrClasses: ['2'],
      adrExpiresAt: '2028-01-01',
      email: 'jan@example.com',
      phone2: '+48 600 000 002',
      notes: 'n',
      nationality: 'OTHER',
    },
  ],
];

// ─── Strict bodies keep working ──────────────────────────

describe('every strict-valid create body passes the relaxed schema, unchanged', () => {
  it.each(STRICT_FIXTURES)('%s', (_label, strict, relaxed, body) => {
    const s = strict.safeParse(body);
    const r = relaxed.safeParse(body);
    expect(s.success).toBe(true);
    expect(r.success).toBe(true);
    if (s.success && r.success) expect(r.data).toEqual(s.data);
  });

  it('a complete parsed fixture gets no marks in pendingKeysOnCreate (files given)', () => {
    const carrier = CreateCarrierFillModeSchema.parse(CARRIER);
    expect(pendingKeysOnCreate('carrier', carrier, { fileCategories: ['insurance', 'ceidg'] }).pendingFields).toEqual([]);
    const vehicle = CreateVehicleFillModeSchema.parse({ ...VEHICLE, gpsDeviceNumber: '1' });
    expect(pendingKeysOnCreate('vehicle', vehicle, { fileCategories: ['gps'] }).pendingFields).toEqual([]);
    const trailer = CreateTrailerFillModeSchema.parse({ ...TRAILER, certXl: true, certXlValid: true });
    expect(
      pendingKeysOnCreate('trailer', trailer, { fileCategories: ['cert_xl'], stdTrailerTypeId: null })
        .pendingFields,
    ).toEqual([]);
    const driver = CreateDriverFillModeSchema.parse({ ...DRIVER, adr: true, adrClasses: ['1'] });
    expect(pendingKeysOnCreate('driver', driver, { fileCategories: ['adr'] }).pendingFields).toEqual([]);
  });
});

// ─── Identity minimum (decision 2) ───────────────────────

describe('the identity minimum stays required', () => {
  const MINIMUM = {
    carrier: { login: 'trans-pol', name: 'Trans-Pol', opiekunId: UUID },
    vehicle: { carrierId: UUID, plateNumber: 'WX 11113' },
    trailer: { carrierId: UUID, plateNumber: 'NA 0001' },
    driver: { firstName: 'Jan', lastName: 'Kowalski' },
  };
  const RELAXED = {
    carrier: CreateCarrierFillModeSchema,
    vehicle: CreateVehicleFillModeSchema,
    trailer: CreateTrailerFillModeSchema,
    driver: CreateDriverFillModeSchema,
  };

  it.each(Object.keys(MINIMUM) as Array<keyof typeof MINIMUM>)(
    '%s: the minimum alone is a valid fill-mode body',
    (entity) => {
      expect(RELAXED[entity].safeParse(MINIMUM[entity]).success).toBe(true);
    },
  );

  it.each([
    ['carrier', 'login'],
    ['carrier', 'name'],
    ['carrier', 'opiekunId'],
    ['vehicle', 'carrierId'],
    ['vehicle', 'plateNumber'],
    ['trailer', 'carrierId'],
    ['trailer', 'plateNumber'],
    ['driver', 'firstName'],
    ['driver', 'lastName'],
  ] as const)('%s: refuses a body without %s', (entity, key) => {
    const r = RELAXED[entity].safeParse(without(MINIMUM[entity], key));
    expect(paths(r)).toEqual([key]);
  });

  it.each([
    ['carrier', 'login', ''],
    ['carrier', 'name', ''],
    ['carrier', 'opiekunId', ''],
    ['vehicle', 'plateNumber', ''],
    ['trailer', 'carrierId', 'not-a-uuid'],
    ['driver', 'firstName', ''],
  ] as const)('%s: refuses an empty / invalid %s', (entity, key, value) => {
    const r = RELAXED[entity].safeParse({ ...MINIMUM[entity], [key]: value });
    expect(paths(r)).toEqual([key]);
  });

  it('driver carrierId stays as in strict: optional in Zod (the service requires it from staff), validated when given', () => {
    expect(CreateDriverFillModeSchema.safeParse(MINIMUM.driver).success).toBe(true);
    expect(paths(CreateDriverFillModeSchema.safeParse({ ...MINIMUM.driver, carrierId: 'x' }))).toEqual([
      'carrierId',
    ]);
  });

  it('defaults of the strict create still apply', () => {
    expect(CreateCarrierFillModeSchema.parse(MINIMUM.carrier)).toMatchObject({
      paymentTerms: 30,
      cabotageDe: false,
    });
    expect(CreateVehicleFillModeSchema.parse(MINIMUM.vehicle)).toMatchObject({
      euro: 'VI',
      fuelCard: false,
    });
    expect(CreateDriverFillModeSchema.parse(MINIMUM.driver)).toMatchObject({ adr: false });
  });
});

// ─── Optional keys: empty = not given ────────────────────

describe('every FILL_MODE_OPTIONAL_KEYS key may be absent or empty', () => {
  const FULL = {
    carrier: [CreateCarrierFillModeSchema, CARRIER],
    vehicle: [CreateVehicleFillModeSchema, VEHICLE],
    trailer: [CreateTrailerFillModeSchema, TRAILER],
    driver: [CreateDriverFillModeSchema, DRIVER],
  } as const;
  const cases = (Object.keys(FULL) as Array<keyof typeof FULL>).flatMap((entity) =>
    FILL_MODE_OPTIONAL_KEYS[entity].map((key) => [entity, key] as const),
  );
  const BLANKS: Array<[string, unknown]> = [
    ['absent', undefined],
    ["''", ''],
    ['whitespace', '   '],
    ['null', null],
    ['NaN', Number.NaN],
    ['[]', []],
  ];

  it.each(cases)('%s.%s', (entity, key) => {
    const [schema, body] = FULL[entity];
    for (const [label, blank] of BLANKS) {
      const input = blank === undefined ? without(body, key) : { ...body, [key]: blank };
      const r = schema.safeParse(input);
      expect({ label, ok: r.success }).toEqual({ label, ok: true });
      if (r.success) expect((r.data as Record<string, unknown>)[key]).toBeUndefined();
    }
  });

  it('the same bodies are refused by the strict schemas', () => {
    expect(CreateCarrierSchema.safeParse(without(CARRIER, 'nip')).success).toBe(false);
    expect(CreateCarrierSchema.safeParse(without(CARRIER, 'registryKind')).success).toBe(false);
    expect(CreateVehicleSchema.safeParse(without(VEHICLE, 'certificateL')).success).toBe(false);
    expect(CreateTrailerSchema.safeParse({ ...TRAILER, sideClearance: Number.NaN }).success).toBe(false);
    expect(CreateDriverSchema.safeParse({ ...DRIVER, languages: [] }).success).toBe(false);
  });

  it('false and 0 are values, not «empty»', () => {
    expect(CreateVehicleFillModeSchema.parse({ ...VEHICLE, certificateL: false }).certificateL).toBe(false);
    expect(CreateVehicleFillModeSchema.parse({ ...VEHICLE, rateDe: 0 }).rateDe).toBe(0);
    expect(CreateTrailerFillModeSchema.parse({ ...TRAILER, sideClearance: 0 }).sideClearance).toBe(0);
  });

  it('an all-empty carrier parses to the identity + defaults and gets every mark', () => {
    const dto = CreateCarrierFillModeSchema.parse({
      login: 'trans-pol',
      name: 'Trans-Pol',
      opiekunId: UUID,
      email: '',
      ordersEmail: '',
      nip: '',
      contactPerson: '',
      phone: '',
      accountEur: '',
      companyAddress: '',
      registryKind: '',
      insuranceExpiresAt: '',
    });
    const plan = pendingKeysOnCreate('carrier', dto, { fileCategories: [] });
    expect(plan.pendingFields).toEqual([...FILL_MODE_OPTIONAL_KEYS.carrier.slice(0, 8)]);
    expect({ ...dto, ...plan.placeholders }).toMatchObject({
      email: placeholderEmailFor('trans-pol'),
      ordersEmail: placeholderEmailFor('trans-pol'),
      insuranceValue: 0,
      nip: '',
    });
    expect(dto.registryKind).toBeUndefined();
  });
});

// ─── A value that IS given is validated fully ────────────

describe('the relaxed schemas still refuse an invalid supplied value', () => {
  it.each([
    ['nip', 'AB'],
    ['nip', '525-000-10-09'],
    ['insuranceValue', 249_999.99],
    ['insuranceValue', 0],
    ['insuranceValue', -1],
    ['email', 'not-an-email'],
    ['email', placeholderEmailFor('trans-pol')],
    ['ordersEmail', 'BRAK+TRANS-POL@myfloat.INVALID'],
    ['phone', 'x'.repeat(65)],
    ['accountEur', 'x'.repeat(65)],
    ['companyAddress', 'x'.repeat(501)],
    ['contactPerson', 'x'.repeat(256)],
    ['registryKind', 'regon'],
    ['insuranceExpiresAt', '2027-02-30'],
    ['insuranceExpiresAt', '31.03.2027'],
  ])('carrier %s = %j', (key, value) => {
    expect(paths(CreateCarrierFillModeSchema.safeParse({ ...CARRIER, [key]: value }))).toEqual([key]);
  });

  it.each([
    ['certificateL', 'tak'],
    ['type', 'BIG'],
    ['rateDe', -0.01],
    ['rateUe', '0.5'],
    ['rateExport', true],
    ['rateImport', -1],
  ])('vehicle %s = %j', (key, value) => {
    expect(paths(CreateVehicleFillModeSchema.safeParse({ ...VEHICLE, [key]: value }))).toEqual([key]);
  });

  it.each([
    ['trailerTypeId', 'not-a-uuid'],
    ['sideClearance', 5.01],
    ['sideClearance', -0.5],
    ['sideClearance', 2.705],
    ['sideClearance', '2.70'],
  ])('trailer %s = %j', (key, value) => {
    expect(paths(CreateTrailerFillModeSchema.safeParse({ ...TRAILER, [key]: value }))).toEqual([key]);
  });

  it.each([
    ['nationality', 'XX'],
    ['languages', ['XX']],
    ['languages', ['PL', 'RU', 'EN', 'UA', 'DE', 'OTHER', 'PL']],
    ['licenseExpiry', '2030-13-01'],
    ['phone', 'x'.repeat(33)],
    ['idDocumentNumber', 'x'.repeat(65)],
  ])('driver %s = %j', (key, value) => {
    expect(paths(CreateDriverFillModeSchema.safeParse({ ...DRIVER, [key]: value }))[0]).toBe(key);
  });
});

// ─── Cross-field rules ───────────────────────────────────

describe('«data under a checkbox» refines are kept (decision 3)', () => {
  it('vehicle: fuel card ⇒ number / expiry / PIN', () => {
    expect(paths(CreateVehicleFillModeSchema.safeParse({ ...VEHICLE, fuelCard: true, agreement: true }))).toEqual([
      'fuelCardNumber',
      'fuelCardExpiry',
      'fuelCardPin',
    ]);
  });

  it('vehicle: fuel card ⇒ porozumienie flag', () => {
    expect(
      paths(CreateVehicleFillModeSchema.safeParse({ ...VEHICLE, ...FUEL_CARD, agreement: false })),
    ).toEqual(['fuelCard']);
  });

  it('vehicle: waste ⇒ ≥ 1 country; ADR ⇒ ≥ 1 class', () => {
    expect(paths(CreateVehicleFillModeSchema.safeParse({ ...VEHICLE, wasteAllowed: true }))).toEqual([
      'wasteCountries',
    ]);
    expect(
      paths(CreateVehicleFillModeSchema.safeParse({ ...VEHICLE, adr: true, adrClasses: [] })),
    ).toEqual(['adrClasses']);
  });

  it('trailer: belts / mats / beams ⇒ count given and ≥ 1; sliding roof ⇒ edscha', () => {
    expect(
      paths(
        CreateTrailerFillModeSchema.safeParse({
          ...TRAILER,
          belts: true,
          beltsCount: 0,
          mats: true,
          beams: true,
          beamsCount: null,
          slidingRoof: true,
        }),
      ),
    ).toEqual(['beltsCount', 'matsCount', 'beamsCount', 'edscha']);
  });

  // 2026-11-23 — «Certyfikat XL» three states: the answer may stay open in the
  // mode (certXl absent → stored null), but «Jest» still needs ważny / nieważny.
  it('trailer: certXl may stay unanswered; certXl true still needs certXlValid (422 code)', () => {
    const open = CreateTrailerFillModeSchema.parse(TRAILER);
    expect(open.certXl).toBeUndefined();
    expect(open.certXlValid).toBeUndefined();
    const r = CreateTrailerFillModeSchema.safeParse({ ...TRAILER, certXl: true });
    expect(paths(r)).toEqual(['certXlValid']);
    if (!r.success) {
      expect(r.error.issues[0]?.params).toEqual({ code: 'TRAILER_CERT_XL_VALID_REQUIRED' });
    }
    expect(
      paths(CreateTrailerFillModeSchema.safeParse({ ...TRAILER, certXl: false, certXlValid: true })),
    ).toEqual(['certXlValid']);
    expect(CreateTrailerFillModeSchema.safeParse({ ...TRAILER, certXl: true, certXlValid: false }).success).toBe(true);
  });

  it('trailer: 1 or 2 belts / mats / beams save, like the strict schema (shortfall shown, not refused)', () => {
    const below = { ...TRAILER, belts: true, beltsCount: 2, mats: true, matsCount: 1, beams: true, beamsCount: 2 };
    expect(CreateTrailerFillModeSchema.safeParse(below).success).toBe(true);
    expect(CreateTrailerSchema.safeParse(below).success).toBe(true);
  });

  it('driver: ADR ⇒ ≥ 1 class', () => {
    expect(paths(CreateDriverFillModeSchema.safeParse({ ...DRIVER, adr: true }))).toEqual([
      'adrClasses',
    ]);
  });

  it('the refines run on the identity minimum too (an empty optional key does not hide them)', () => {
    expect(
      paths(
        CreateVehicleFillModeSchema.safeParse({ carrierId: UUID, plateNumber: 'WX 1', fuelCard: true }),
      ),
    ).toEqual(['fuelCardNumber', 'fuelCardExpiry', 'fuelCardPin', 'fuelCard']);
  });

  it('refineFillModeVehicle composes onto a form variant', () => {
    const form = CreateVehicleFillModeObjectSchema.passthrough().superRefine(refineFillModeVehicle);
    expect(form.safeParse({ ...VEHICLE, _ui: 1 }).success).toBe(true);
    expect(paths(form.safeParse({ ...VEHICLE, wasteAllowed: true }))).toEqual(['wasteCountries']);
  });
});

describe('dropped rules', () => {
  it.each([
    { gb: false, it: false, fr: false },
    { gb: true, it: false },
    {},
  ])('vehicle «min. 2 z 3: GB / IT / FR» is gone (%j) — it becomes the countries mark', (countries) => {
    const body = { ...without(without(VEHICLE, 'gb'), 'it'), ...countries };
    expect(CreateVehicleSchema.safeParse(body).success).toBe(false);
    const r = CreateVehicleFillModeSchema.safeParse(body);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(pendingKeysOnCreate('vehicle', r.data, { fileCategories: [] }).pendingFields).toEqual([
        'countries',
      ]);
    }
  });

  it('carrier «cabotageDe ⇒ cabotageDeExpiresAt» is gone — the date belongs to the file part (api)', () => {
    expect(CreateCarrierSchema.safeParse({ ...CARRIER, cabotageDe: true }).success).toBe(false);
    expect(CreateCarrierFillModeSchema.safeParse({ ...CARRIER, cabotageDe: true }).success).toBe(true);
    expect(
      paths(
        CreateCarrierFillModeSchema.safeParse({ ...CARRIER, cabotageDe: true, cabotageDeExpiresAt: '2027-02-30' }),
      ),
    ).toEqual(['cabotageDeExpiresAt']);
  });
});

// ─── Still strict ────────────────────────────────────────

describe('the relaxed bodies stay .strict()', () => {
  const schemas: Array<[string, z.ZodTypeAny]> = [
    ['CreateCarrierFillModeObjectSchema', CreateCarrierFillModeObjectSchema],
    ['CreateCarrierFillModeSchema', CreateCarrierFillModeSchema],
    ['CreateVehicleFillModeObjectSchema', CreateVehicleFillModeObjectSchema],
    ['CreateVehicleFillModeSchema', CreateVehicleFillModeSchema],
    ['CreateTrailerFillModeObjectSchema', CreateTrailerFillModeObjectSchema],
    ['CreateTrailerFillModeSchema', CreateTrailerFillModeSchema],
    ['CreateDriverFillModeObjectSchema', CreateDriverFillModeObjectSchema],
    ['CreateDriverFillModeSchema', CreateDriverFillModeSchema],
  ];

  it.each(schemas)('%s refuses pendingFields and the mode flag', (_name, schema) => {
    for (const extra of [{ pendingFields: [] }, { dataFillMode: true }]) {
      const r = schema.safeParse(extra);
      expect(r.success).toBe(false);
      const keys = r.success
        ? []
        : r.error.issues.flatMap((i) => (i.code === z.ZodIssueCode.unrecognized_keys ? i.keys : []));
      expect(keys).toEqual(Object.keys(extra));
    }
  });

  it('the object variants are composable ZodObjects with the strict key set', () => {
    for (const [strictObj, relaxedObj] of [
      [CreateCarrierSchema, CreateCarrierFillModeObjectSchema],
      [CreateVehicleSchema.innerType(), CreateVehicleFillModeObjectSchema],
      [CreateTrailerSchema.innerType(), CreateTrailerFillModeObjectSchema],
      [CreateDriverSchema.innerType(), CreateDriverFillModeObjectSchema],
    ] as const) {
      expect(relaxedObj).toBeInstanceOf(z.ZodObject);
      const strictShape = strictObj instanceof z.ZodObject ? strictObj.shape : strictObj.innerType().shape;
      expect(Object.keys(relaxedObj.shape).sort()).toEqual(Object.keys(strictShape).sort());
    }
  });
});

// ─── Settings / status ───────────────────────────────────

describe('UpdateDataFillModeSchema', () => {
  it.each([
    [{ enabled: true, until: '2026-12-31' }, { enabled: true, until: '2026-12-31' }],
    [{ enabled: true, until: null }, { enabled: true, until: null }],
    [{ enabled: true, until: '' }, { enabled: true, until: null }],
    [{ enabled: false, until: null }, { enabled: false, until: null }],
    [{ enabled: false, until: '' }, { enabled: false, until: null }],
  ])('accepts %j', (body, out) => {
    expect(UpdateDataFillModeSchema.parse(body)).toEqual(out);
  });

  it('a past date passes the schema — the api refuses it (it knows «today»)', () => {
    expect(UpdateDataFillModeSchema.safeParse({ enabled: true, until: '2020-01-01' }).success).toBe(true);
  });

  it('refuses an end date with the mode off — a plain 400 issue (no params.code)', () => {
    const r = UpdateDataFillModeSchema.safeParse({ enabled: false, until: '2026-12-31' });
    expect(paths(r)).toEqual(['until']);
    if (!r.success) {
      const issue = r.error.issues[0] as z.ZodIssue & { params?: Record<string, unknown> };
      expect(issue.code).toBe('custom');
      expect(issue.params?.code).toBeUndefined();
    }
  });

  it.each([
    [{ until: null }, 'enabled'],
    [{ enabled: true }, 'until'],
    [{ enabled: 'true', until: null }, 'enabled'],
    [{ enabled: true, until: '31.12.2026' }, 'until'],
    [{ enabled: true, until: '2026-02-30' }, 'until'],
  ])('refuses %j at %s', (body, at) => {
    expect(paths(UpdateDataFillModeSchema.safeParse(body))).toEqual([at]);
  });

  it('is strict', () => {
    const r = UpdateDataFillModeSchema.safeParse({ enabled: true, until: null, active: true });
    expect(r.success).toBe(false);
  });

  it('the 422 code for a past date is exported with a Polish fallback', () => {
    expect(DATA_FILL_MODE_UNTIL_IN_PAST).toBe('DATA_FILL_MODE_UNTIL_IN_PAST');
    expect(DATA_FILL_MODE_UNTIL_IN_PAST_MESSAGE).toMatch(/przeszłości/);
  });
});

describe('DataFillModeSettingsDto / DataFillModeStatusDto', () => {
  it('settings: enabled, until, active, lastChange', () => {
    const dto = {
      enabled: true,
      until: '2026-12-31',
      active: true,
      lastChange: {
        at: '2026-11-19T10:00:00.000Z',
        by: { id: UUID, login: 'admin', name: null },
      },
    };
    expect(DataFillModeSettingsDtoSchema.parse(dto)).toEqual(dto);
    expect(
      DataFillModeSettingsDtoSchema.safeParse({ enabled: false, until: null, active: false, lastChange: null })
        .success,
    ).toBe(true);
    expect(DataFillModeSettingsDtoSchema.safeParse({ enabled: true, until: null }).success).toBe(false);
  });

  it('status: active + until', () => {
    expect(DataFillModeStatusDtoSchema.parse({ active: true, until: null })).toEqual({
      active: true,
      until: null,
    });
    expect(DataFillModeStatusDtoSchema.safeParse({ active: true }).success).toBe(false);
  });
});

// ─── Root barrel ─────────────────────────────────────────

describe('the package root exports the contract', () => {
  it('constants, domain and schemas are reachable from @magguarantee/shared', () => {
    expect(DATA_FILL_MODE_CONFIG_KEYS.enabled).toBe('data_fill_mode_enabled');
    expect(typeof isDataFillModeActive).toBe('function');
    expect(typeof stalePendingKeys).toBe('function');
    expect(typeof pendingKeysOnCreate).toBe('function');
  });
});

// ─── Stage B (api) additions ─────────────────────────────

describe('TRAILER_STD_TYPE_MISSING', () => {
  it('is the 422 code of a fill-mode trailer without a type when STD is missing', () => {
    expect(TRAILER_STD_TYPE_MISSING).toBe('TRAILER_STD_TYPE_MISSING');
    expect(TRAILER_STD_TYPE_MISSING_MESSAGE).toMatch(/STD/);
    expect(TRAILER_PLACEHOLDER_TYPE_NAME).toBe('STD');
  });
});

describe('UpdateVehicleSchema — «min. 2 z 3: GB / IT / FR» left the PATCH body (docs/37 §4.7)', () => {
  it.each([
    { gb: false, it: false, fr: false },
    { gb: true, it: false, fr: null },
  ])('%j parses — the api checks the post-patch state, skipping it under the countries mark', (body) => {
    expect(UpdateVehicleSchema.safeParse(body).success).toBe(true);
  });

  it('the create schema keeps it', () => {
    expect(paths(CreateVehicleSchema.safeParse({ ...VEHICLE, it: false }))).toEqual(['gb']);
  });

  it('the other PATCH refines stay (fuel card ⇒ porozumienie when both are sent)', () => {
    expect(
      paths(
        UpdateVehicleSchema.safeParse({
          fuelCard: true,
          agreement: false,
          fuelCardNumber: '1234567890123456',
          fuelCardExpiry: '2030-01-01',
          fuelCardPin: '1234',
        }),
      ),
    ).toEqual(['fuelCard']);
  });
});
