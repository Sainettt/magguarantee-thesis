// docs/37 §4.4–4.7, docs/14 §19.12.3–19.12.4 — the four create forms in
// «Tryb uzupełniania danych» and the mark-tolerant edits, against the REAL
// shared schemas (no web copy of a rule):
//   - mode off → the strict create refuses every empty optional key;
//   - mode on  → the identity minimum is enough, an empty value never reaches
//     the body, a given value is validated in full, «data under a checkbox»
//     stays, «min. 2 z 3» goes;
//   - the preview badges = `pendingKeysOnCreate` over what the API parses from
//     the body the form would send (the loop form → body → api → marks);
//   - edit: tolerance by the MARK (`countries`, the two file marks).
//
// Form values are the shapes the dialogs hold (empty strings, `null` for an
// unanswered «Certyfikat L», `undefined` numbers, `[]` lists, the carrier's
// form-only keys).

import {
  CreateCarrierFillModeSchema,
  CreateDriverFillModeSchema,
  CreateDriverSchema,
  CreateTrailerFillModeSchema,
  CreateTrailerSchema,
  CreateVehicleFillModeSchema,
  CreateVehicleSchema,
  FILL_MODE_OPTIONAL_KEYS,
  PENDABLE_FIELDS,
  VehicleEditFormSchema,
  pendingKeysOnCreate,
  type PendingEntity,
} from '@magguarantee/shared';
import type { ZodTypeAny } from 'zod';
import { describe, expect, it } from 'vitest';

import { carrierCreateFormSchema } from '@/lib/carriers/carrierForm';
import { cleanVehicleFormValues } from '@/lib/vehicles/vehicleFormBody';

import {
  MIN_COUNTRIES,
  carrierFillModeFormSchema,
  countriesTicked,
  createFieldRequired,
  driverFillModeFormSchema,
  fileSlotTolerated,
  fillModeCreateInput,
  fillModePreviewKeys,
  fillModeRelaxedKeys,
  trailerFillModeFormSchema,
  vehicleEditCountriesMarkedSchema,
  vehicleEditFormSchemaFor,
  vehicleFillModeFormSchema,
} from './fillMode';

const UUID = '11111111-1111-4111-8111-111111111111';
const TYPE = '44444444-4444-4444-8444-444444444444';

type Values = Record<string, unknown>;

/** Top-level keys with issues, each once. */
function errorKeys(schema: ZodTypeAny, values: Values): string[] {
  const r = schema.safeParse(values);
  if (r.success) return [];
  return [...new Set(r.error.issues.map((i) => String(i.path[0] ?? '')))];
}

function parse(schema: ZodTypeAny, values: Values): Values {
  const r = schema.safeParse(values);
  if (!r.success) throw new Error(`refused: ${JSON.stringify(r.error.issues)}`);
  return r.data as Values;
}

/** What the trailer / driver / carrier dialogs do to the resolver output: blanks out. */
function dropBlank(values: Values, drop: readonly string[] = []): Values {
  const out: Values = {};
  for (const [k, v] of Object.entries(values)) {
    if (drop.includes(k)) continue;
    if (v === '' || v === undefined || v === null) continue;
    out[k] = v;
  }
  return out;
}

// ─── The forms' values at submit ─────────────────────────

/** `CarrierFormDialog` create seed (`getDefaults`) with the identity minimum typed in. */
const CARRIER_FORM: Values = {
  login: 'trans-pol',
  email: '',
  name: 'Trans-Pol',
  company: '',
  password: undefined,
  nip: '',
  vatId: '',
  contactPerson: '',
  phone: '',
  ordersEmail: '',
  accountEur: '',
  accountPln: '',
  paymentTerms: 30,
  insuranceValue: undefined,
  registryKind: '',
  cabotageDe: false,
  insuranceExpiresAt: '',
  cabotageDeExpiresAt: '',
  numberOfVehicle: undefined,
  companyAddress: '',
  opiekunId: UUID,
  active: true,
  _vatCountry: 'PL',
  _vatNumber: '',
};
/** The carrier dialog's body: no form-only keys, no `active`, the dates ride their files. */
const CARRIER_DROP = ['active', '_vatCountry', '_vatNumber', 'insuranceExpiresAt', 'cabotageDeExpiresAt'];

/** `VehicleFormDialog` create seed in the mode (`getDefaults(true)`), «Bez planisty / zespołu». */
const VEHICLE_FORM: Values = {
  carrierId: UUID,
  plateNumber: 'WX 11113',
  active: true,
  plannerId: null,
  dispatchTeamId: null,
  notes: '',
  certificateL: null,
  euro: 'VI',
  fuelCard: false,
  fuelCardNumber: '',
  fuelCardExpiry: '',
  fuelCardPin: '',
  type: '',
  gb: false,
  it: false,
  fr: false,
  agreement: false,
  rateDe: undefined,
  rateUe: undefined,
  rateExport: undefined,
  rateImport: undefined,
  ratesPlusTolls: false,
  wasteAllowed: false,
  wasteCountries: [],
  adr: false,
  adrClasses: [],
  gpsDeviceNumber: '',
  sideNumber: '',
};

/** `TrailerFormDialog` create seed. */
const TRAILER_FORM: Values = {
  carrierId: UUID,
  plateNumber: 'NA 0001',
  active: true,
  trailerTypeId: '',
  sideClearance: undefined,
  belts: false,
  beltsCount: undefined,
  mats: false,
  matsCount: undefined,
  beams: false,
  beamsCount: undefined,
  innerLength: undefined,
  innerWidth: undefined,
  innerHeight: undefined,
  capacity: undefined,
  liftingRoof: false,
  slidingRoof: false,
  edscha: false,
  palletBox: false,
  // «Brak» (§19.15.1) — the strict seed; the mode seeds no option (`null`).
  certXl: false,
  certXlValid: null,
  multilock: false,
  notes: '',
};

/** `DriverFormDialog` create seed (`EMPTY_DEFAULTS`). */
const DRIVER_FORM: Values = {
  carrierId: UUID,
  firstName: 'Jan',
  lastName: 'Kowalski',
  phone: '',
  phone2: '',
  email: '',
  idDocumentNumber: '',
  licenseExpiry: '',
  notes: '',
  active: true,
  nationality: '',
  languages: [],
  adr: false,
  adrClasses: [],
};

const FORMS = {
  carrier: { form: CARRIER_FORM, strict: carrierCreateFormSchema, fill: carrierFillModeFormSchema, api: CreateCarrierFillModeSchema },
  vehicle: { form: VEHICLE_FORM, strict: CreateVehicleSchema, fill: vehicleFillModeFormSchema, api: CreateVehicleFillModeSchema },
  trailer: { form: TRAILER_FORM, strict: CreateTrailerSchema, fill: trailerFillModeFormSchema, api: CreateTrailerFillModeSchema },
  driver: { form: DRIVER_FORM, strict: CreateDriverSchema, fill: driverFillModeFormSchema, api: CreateDriverFillModeSchema },
} as const satisfies Record<PendingEntity, { form: Values; strict: ZodTypeAny; fill: ZodTypeAny; api: ZodTypeAny }>;

const ENTITIES = ['carrier', 'vehicle', 'trailer', 'driver'] as const satisfies readonly PendingEntity[];

/** The body each dialog sends from its resolver output. */
function bodyOf(entity: PendingEntity, parsed: Values): Values {
  if (entity === 'vehicle') return cleanVehicleFormValues(parsed);
  return dropBlank(parsed, entity === 'carrier' ? CARRIER_DROP : []);
}

/** form values → resolver → body → api parse → the marks the api writes. */
function apiMarks(entity: PendingEntity, values: Values, fileCategories: readonly string[] = []): string[] {
  const parsed = parse(FORMS[entity].fill, values);
  const server = parse(FORMS[entity].api, bodyOf(entity, parsed));
  return pendingKeysOnCreate(
    entity,
    server as never,
    { fileCategories, stdTrailerTypeId: TYPE } as never,
  ).pendingFields;
}

// ─── Resolvers ───────────────────────────────────────────

describe('the resolver follows the mode', () => {
  for (const entity of ENTITIES) {
    const { form, strict, fill } = FORMS[entity];

    it(`${entity}: mode OFF — the strict create refuses every empty optional key`, () => {
      const errors = errorKeys(strict, form);
      for (const key of FILL_MODE_OPTIONAL_KEYS[entity]) {
        if (!(key in form)) continue;
        expect(errors, key).toContain(key);
      }
    });

    it(`${entity}: mode ON — the identity minimum is enough`, () => {
      expect(errorKeys(fill, form)).toEqual([]);
    });

    it(`${entity}: mode ON — an empty optional key never reaches the body`, () => {
      const body = bodyOf(entity, parse(fill, form));
      for (const key of FILL_MODE_OPTIONAL_KEYS[entity]) {
        expect(body, key).not.toHaveProperty(key);
      }
    });
  }

  it('vehicle: the strict create starts on «Nie»; in the mode «Certyfikat L» is unanswered', () => {
    // An unanswered group is `null` (a value, so RHF never falls back to the
    // mount default) — strict refuses it, the mode leaves it for the mark.
    expect(errorKeys(CreateVehicleSchema, VEHICLE_FORM)).toContain('certificateL');
    expect(parse(vehicleFillModeFormSchema, VEHICLE_FORM).certificateL).toBeUndefined();
  });
});

describe('mode ON — the identity minimum stays required (decision 2)', () => {
  it.each([
    ['carrier', 'login', ''],
    ['carrier', 'name', ''],
    ['carrier', 'opiekunId', ''],
    ['vehicle', 'carrierId', ''],
    ['vehicle', 'plateNumber', ''],
    ['trailer', 'carrierId', undefined],
    ['trailer', 'plateNumber', ''],
    ['driver', 'firstName', ''],
    ['driver', 'lastName', ''],
  ] as const)('%s: %s empty → refused', (entity, key, empty) => {
    expect(errorKeys(FORMS[entity].fill, { ...FORMS[entity].form, [key]: empty })).toContain(key);
  });
});

describe('mode ON — a value that IS given is validated in full (§4.4)', () => {
  it.each([
    ['carrier', { nip: '12' }, 'nip'],
    ['carrier', { insuranceValue: 1_000 }, 'insuranceValue'],
    ['carrier', { email: 'not-an-email' }, 'email'],
    ['carrier', { ordersEmail: 'brak+trans-pol@myfloat.invalid' }, 'ordersEmail'],
    ['vehicle', { rateDe: -1 }, 'rateDe'],
    ['vehicle', { type: 'TIR' }, 'type'],
    ['trailer', { sideClearance: 9 }, 'sideClearance'],
    ['trailer', { trailerTypeId: 'not-a-uuid' }, 'trailerTypeId'],
    ['driver', { phone: '1'.repeat(33) }, 'phone'],
    ['driver', { nationality: 'XX' }, 'nationality'],
    ['driver', { licenseExpiry: '30.06.2030' }, 'licenseExpiry'],
  ] as const)('%s %j → refused on %s', (entity, patch, key) => {
    expect(errorKeys(FORMS[entity].fill, { ...FORMS[entity].form, ...patch })).toContain(key);
  });
});

describe('mode ON — data under a checkbox stays required (decision 3)', () => {
  it.each([
    ['vehicle', { fuelCard: true, agreement: true }, 'fuelCardNumber'],
    ['vehicle', { fuelCard: true, agreement: false, fuelCardNumber: '1234567890123456', fuelCardExpiry: '2030-01-01', fuelCardPin: '1234' }, 'fuelCard'],
    ['vehicle', { wasteAllowed: true }, 'wasteCountries'],
    ['vehicle', { adr: true }, 'adrClasses'],
    ['trailer', { belts: true }, 'beltsCount'],
    ['trailer', { mats: true, matsCount: 0 }, 'matsCount'],
    ['driver', { adr: true }, 'adrClasses'],
  ] as const)('%s %j → refused on %s', (entity, patch, key) => {
    expect(errorKeys(FORMS[entity].fill, { ...FORMS[entity].form, ...patch })).toContain(key);
  });

  it('«min. 2 z 3: GB / IT / FR» is the one rule the mode drops (a mark instead)', () => {
    expect(errorKeys(CreateVehicleSchema, { ...VEHICLE_FORM, certificateL: false, type: 'STD', rateDe: 0, rateUe: 0, rateExport: 0, rateImport: 0 })).toEqual(['gb']);
    expect(errorKeys(vehicleFillModeFormSchema, { ...VEHICLE_FORM, gb: true })).toEqual([]);
  });
});

// ─── Preview badges = the api's marks ────────────────────

describe('fillModePreviewKeys — exactly what the api will write', () => {
  const CASES: Array<[PendingEntity, string, Values, string[]]> = [
    ['carrier', 'nothing filled', {}, []],
    ['carrier', 'e-mail + NIP', { email: 'biuro@trans-pol.pl', nip: '5250001009' }, []],
    ['carrier', 'everything', {
      email: 'biuro@trans-pol.pl', ordersEmail: 'z@trans-pol.pl', nip: '5250001009', contactPerson: 'Jan',
      phone: '+48 600 000 000', accountEur: 'PL61109010140000071219812874', companyAddress: 'ul. Prosta 1',
      insuranceValue: 300_000,
    }, []],
    ['vehicle', 'nothing filled', {}, []],
    ['vehicle', '«Nie» answered, a device without its umowa, GB only', { certificateL: false, gpsDeviceNumber: 'GPS-7', gb: true }, []],
    ['vehicle', 'the umowa attached, GB + IT, a rate of 0', { gpsDeviceNumber: 'GPS-7', gb: true, it: true, rateDe: 0 }, ['gps']],
    ['trailer', 'nothing filled', {}, []],
    // «Jest, ważny» / «Jest, nieważny» (2026-11-23) — `certXl` true needs its answer.
    ['trailer', 'XL «Jest, nieważny», no certificate', { certXl: true, certXlValid: false }, []],
    ['trailer', 'XL «Jest, ważny» with the certificate, a type and 0 m', { certXl: true, certXlValid: true, trailerTypeId: TYPE, sideClearance: 0 }, ['cert_xl']],
    ['driver', 'nothing filled', {}, []],
    ['driver', 'ADR with classes, no świadectwo', { adr: true, adrClasses: ['3'] }, []],
    ['driver', 'ADR with its świadectwo, OTHER, one language', { adr: true, adrClasses: ['3'], nationality: 'OTHER', languages: ['PL'] }, ['adr']],
  ];

  it.each(CASES)('%s — %s', (entity, _name, patch, files) => {
    const values = { ...FORMS[entity].form, ...patch };
    expect(fillModePreviewKeys(entity, values, files as never)).toEqual(apiMarks(entity, values, files));
  });

  it('nothing filled → every value key of the entity, then its non-field keys', () => {
    expect(fillModePreviewKeys('carrier', CARRIER_FORM)).toEqual([...PENDABLE_FIELDS.carrier]);
    expect(fillModePreviewKeys('vehicle', VEHICLE_FORM)).toEqual([
      ...PENDABLE_FIELDS.vehicle,
      'countries',
    ]);
    expect(fillModePreviewKeys('trailer', TRAILER_FORM)).toEqual([...PENDABLE_FIELDS.trailer]);
    expect(fillModePreviewKeys('driver', DRIVER_FORM)).toEqual([...PENDABLE_FIELDS.driver]);
  });

  it('the file marks follow the checkbox / the device and the attached file', () => {
    const vehicle = { ...VEHICLE_FORM, gpsDeviceNumber: 'GPS-7' };
    expect(fillModePreviewKeys('vehicle', vehicle)).toContain('gpsAgreementScan');
    expect(fillModePreviewKeys('vehicle', vehicle, ['gps'])).not.toContain('gpsAgreementScan');
    expect(fillModePreviewKeys('vehicle', { ...vehicle, gpsDeviceNumber: '   ' })).not.toContain('gpsAgreementScan');
    expect(fillModePreviewKeys('trailer', { ...TRAILER_FORM, certXl: true })).toContain('certXlFile');
    expect(fillModePreviewKeys('trailer', { ...TRAILER_FORM, certXl: true }, ['cert_xl'])).not.toContain('certXlFile');
    expect(fillModePreviewKeys('driver', { ...DRIVER_FORM, adr: true })).toContain('adrCertificateFile');
    expect(fillModePreviewKeys('driver', { ...DRIVER_FORM, adr: true }, ['adr'])).not.toContain('adrCertificateFile');
  });

  it('a badge goes out as soon as the field holds an answer — `false`, `0` and OTHER are answers', () => {
    const keys = fillModePreviewKeys('vehicle', { ...VEHICLE_FORM, certificateL: false, rateDe: 0 });
    expect(keys).not.toContain('certificateL');
    expect(keys).not.toContain('rateDe');
    expect(fillModePreviewKeys('driver', { ...DRIVER_FORM, nationality: 'OTHER' })).not.toContain('nationality');
    // A cleared number input (`NaN`) and whitespace are no answer.
    expect(fillModePreviewKeys('vehicle', { ...VEHICLE_FORM, rateDe: Number.NaN })).toContain('rateDe');
    expect(fillModePreviewKeys('driver', { ...DRIVER_FORM, phone: '   ' })).toContain('phone');
  });

  it('the carrier preview never needs a login to be typed first', () => {
    expect(() => fillModePreviewKeys('carrier', { ...CARRIER_FORM, login: '' })).not.toThrow();
    expect(() => fillModePreviewKeys('carrier', { ...CARRIER_FORM, login: undefined })).not.toThrow();
  });

  it('fillModeCreateInput: blank → «not given», answers kept', () => {
    expect(
      fillModeCreateInput({ a: '', b: '  ', c: null, d: Number.NaN, e: [], f: false, g: 0, h: 'x', i: ['PL'] }),
    ).toEqual({ a: undefined, b: undefined, c: undefined, d: undefined, e: undefined, f: false, g: 0, h: 'x', i: ['PL'] });
  });
});

// ─── The `*` of a field ──────────────────────────────────

describe('createFieldRequired — the `*`', () => {
  it('strict (mode off, or an edit): every field keeps it', () => {
    for (const entity of ENTITIES) {
      for (const key of FILL_MODE_OPTIONAL_KEYS[entity]) {
        expect(createFieldRequired(entity, key, false)).toBe(true);
      }
    }
  });

  it('in the mode: none on the optional keys (from shared, not repeated in the web)', () => {
    for (const entity of ENTITIES) {
      for (const key of FILL_MODE_OPTIONAL_KEYS[entity]) {
        expect(createFieldRequired(entity, key, true), `${entity}.${key}`).toBe(false);
      }
    }
  });

  it.each([
    ['carrier', ['login', 'name', 'opiekunId']],
    ['vehicle', ['carrierId', 'plateNumber', 'fuelCardNumber', 'wasteCountries']],
    ['trailer', ['carrierId', 'plateNumber', 'beltsCount']],
    ['driver', ['carrierId', 'firstName', 'lastName', 'adrClasses']],
  ] as const)('%s: the identity minimum and the data under a checkbox keep it in the mode', (entity, keys) => {
    for (const key of keys) expect(createFieldRequired(entity, key, true), key).toBe(true);
  });

  it('the errors the mode drops when it comes on = the optional keys', () => {
    for (const entity of ENTITIES) {
      expect(fillModeRelaxedKeys(entity)).toEqual(FILL_MODE_OPTIONAL_KEYS[entity]);
    }
  });
});

// ─── Edit: tolerance by the mark (docs/37 §4.7) ──────────

describe('vehicle edit — «min. 2 z 3» by the `countries` mark', () => {
  /** A complete vehicle edit seed (as `VehicleFormDialog` resets with). */
  const EDIT: Values = {
    ...VEHICLE_FORM,
    certificateL: true,
    type: 'MEGA',
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
    gb: true,
    it: false,
    fr: false,
  };

  it('without the mark: the unchanged create rules — 1 of 3 is refused', () => {
    expect(vehicleEditFormSchemaFor([])).toBe(VehicleEditFormSchema);
    expect(vehicleEditFormSchemaFor(['type', 'rateDe'])).toBe(VehicleEditFormSchema);
    expect(errorKeys(VehicleEditFormSchema, EDIT)).toEqual(['gb']);
  });

  it('with the mark: 0 or 1 of 3 passes', () => {
    const schema = vehicleEditFormSchemaFor(['countries']);
    expect(schema).toBe(vehicleEditCountriesMarkedSchema);
    expect(errorKeys(schema, EDIT)).toEqual([]);
    expect(errorKeys(schema, { ...EDIT, gb: false })).toEqual([]);
  });

  it('with the mark: everything else is still enforced', () => {
    const schema = vehicleEditFormSchemaFor(['countries']);
    expect(errorKeys(schema, { ...EDIT, fuelCard: true, agreement: true })).toContain('fuelCardNumber');
    expect(errorKeys(schema, { ...EDIT, adr: true })).toContain('adrClasses');
    expect(errorKeys(schema, { ...EDIT, type: '' })).toContain('type');
    // `.strip()` like the edit schema: a stray form key is dropped, not a root issue.
    expect(errorKeys(schema, { ...EDIT, stray: 1 })).toEqual([]);
  });

  it('countriesTicked counts only `true`; the mark holds below MIN_COUNTRIES', () => {
    expect(countriesTicked({ gb: true, it: null, fr: undefined })).toBe(1);
    expect(countriesTicked({ gb: true, it: true, fr: false })).toBe(2);
    expect(MIN_COUNTRIES).toBe(2);
  });
});

describe('file slot under a checkbox — not required while its mark stands', () => {
  it.each([
    [['certXlFile'], 'certXlFile', true],
    [['adrCertificateFile', 'phone'], 'adrCertificateFile', true],
    [[], 'certXlFile', false],
    [['phone'], 'adrCertificateFile', false],
  ] as const)('%j / %s → %s', (pending, mark, tolerated) => {
    expect(fileSlotTolerated(pending, mark)).toBe(tolerated);
  });
});
