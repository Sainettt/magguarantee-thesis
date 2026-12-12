// docs/36 §3.1 p. 11–12 / decisions 9 and 15, docs/14 §19.10.2 — the edit
// forms open a pending field empty, save without it while it stays empty, and
// send it as soon as it holds an answer (even one equal to the placeholder).
// ONLY a marked key is spared: a record without marks validates like the
// create (decision 15). The stand-ins are checked against the REAL shared
// schemas the forms validate with, so a tightened schema fails here instead of
// silently blocking a form.

import {
  CreateDriverSchema,
  PENDABLE_FIELDS,
  PENDING_ENTITIES,
  PENDING_STATE_KEYS,
  UpdateCarrierSchema,
  UpdateTrailerObjectSchema,
  VEHICLE_RATE_PENDABLE_FIELDS,
  VehicleEditFormSchema,
  trailerCountsRefine,
  type CreateDriverDto,
} from '@magguarantee/shared';
import type { FieldValues, Resolver, ResolverOptions } from 'react-hook-form';
import type { ZodTypeAny } from 'zod';
import { describe, expect, it } from 'vitest';

import {
  DRIVER_EDIT_STAND_INS,
  PENDING_FORM_EMPTY,
  VEHICLE_EDIT_STAND_INS,
  carrierEditTolerated,
  emptyToleratedKeys,
  isEmptyFormValue,
  pendingBadgeShown,
  pendingFieldKeysOf,
  pendingKeysOf,
  seedPendingEmpty,
  tolerateEmptyKeys,
} from './pendingFields';

/** A resolver over `safeParse` — the shape `zodResolver` returns, without RHF's runtime. */
function zodLike<T extends FieldValues>(schema: ZodTypeAny): Resolver<T> {
  return async (values) => {
    const r = schema.safeParse(values);
    if (r.success) return { values: r.data as T, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    for (const issue of r.error.issues) {
      errors[String(issue.path[0] ?? '')] = { type: issue.code, message: issue.message };
    }
    return { values: {}, errors } as never;
  };
}

const OPTIONS: ResolverOptions<FieldValues> = {
  fields: {},
  shouldUseNativeValidation: false,
};

async function run<T extends FieldValues>(resolver: Resolver<T>, values: T) {
  return resolver(values, undefined, OPTIONS as ResolverOptions<T>);
}

const CARRIER_ID = '11111111-1111-4111-8111-111111111111';

/** A complete vehicle edit seed (the shape `VehicleFormDialog` resets with). */
function vehicleValues(over: Record<string, unknown> = {}): FieldValues {
  return {
    carrierId: CARRIER_ID,
    plateNumber: 'WX 12345',
    active: true,
    plannerId: null,
    dispatchTeamId: null,
    notes: '',
    certificateL: true,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: '',
    fuelCardExpiry: '',
    fuelCardPin: '',
    type: 'MEGA',
    gb: true,
    it: true,
    fr: false,
    agreement: false,
    rateDe: 1.1,
    rateUe: 1.2,
    rateExport: 1.3,
    rateImport: 1.4,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDeviceNumber: '',
    sideNumber: '',
    ...over,
  };
}

function driverValues(over: Partial<Record<keyof CreateDriverDto, unknown>> = {}): FieldValues {
  return {
    carrierId: CARRIER_ID,
    firstName: 'Jan',
    lastName: 'Kowalski',
    phone: '+48 600 100 200',
    phone2: '',
    email: '',
    idDocumentNumber: 'ABC123',
    licenseExpiry: '2030-01-01',
    notes: '',
    active: true,
    nationality: 'PL',
    languages: ['PL'],
    adr: false,
    adrClasses: [],
    ...over,
  };
}

describe('pendingKeysOf', () => {
  it('keeps catalogued keys only, once, in order', () => {
    expect(pendingKeysOf('vehicle', ['type', 'junk', 'certificateL', 'type'])).toEqual([
      'type',
      'certificateL',
    ]);
  });
  it('is [] for no list', () => {
    expect(pendingKeysOf('carrier', undefined)).toEqual([]);
    expect(pendingKeysOf('carrier', null)).toEqual([]);
  });
  it('does not take a key of another entity', () => {
    expect(pendingKeysOf('trailer', ['certificateL', 'sideClearance'])).toEqual(['sideClearance']);
  });
  it('takes the decision-15 keys: the four rates, the licence expiry', () => {
    expect(pendingKeysOf('vehicle', ['rateDe', 'type', 'rateImport'])).toEqual([
      'rateDe',
      'type',
      'rateImport',
    ]);
    expect(pendingKeysOf('driver', ['licenseExpiry'])).toEqual(['licenseExpiry']);
    expect(pendingKeysOf('trailer', ['licenseExpiry', 'rateDe'])).toEqual([]);
  });
  // docs/37 §4.5, docs/14 §19.12.4 — before stage 2 a record whose ONLY marks
  // were non-field keys showed nothing anywhere.
  it('takes the NON-field keys too (docs/37), in the order the record holds them', () => {
    expect(pendingKeysOf('vehicle', ['countries', 'type', 'gpsAgreementScan'])).toEqual([
      'countries',
      'type',
      'gpsAgreementScan',
    ]);
    expect(pendingKeysOf('trailer', ['certXlFile'])).toEqual(['certXlFile']);
    expect(pendingKeysOf('driver', ['adrCertificateFile', 'phone'])).toEqual(['adrCertificateFile', 'phone']);
    // …of its own entity only.
    expect(pendingKeysOf('driver', ['certXlFile', 'countries'])).toEqual([]);
    expect(pendingKeysOf('carrier', ['countries'])).toEqual([]);
  });
  it('every key of both catalogues is a mark', () => {
    for (const entity of PENDING_ENTITIES) {
      const all = [...PENDABLE_FIELDS[entity], ...PENDING_STATE_KEYS[entity]];
      expect(pendingKeysOf(entity, all)).toEqual(all);
    }
  });
});

describe('pendingFieldKeysOf — what an edit seeds / tolerates empty', () => {
  it('only the FIELD keys — a non-field mark has no value', () => {
    expect(pendingFieldKeysOf('vehicle', ['countries', 'rateDe', 'gpsAgreementScan', 'junk'])).toEqual([
      'rateDe',
    ]);
    expect(pendingFieldKeysOf('trailer', ['certXlFile'])).toEqual([]);
    expect(pendingFieldKeysOf('driver', ['adrCertificateFile', 'phone', 'phone'])).toEqual(['phone']);
    expect(pendingFieldKeysOf('carrier', null)).toEqual([]);
  });
  it('carrierEditTolerated is unchanged (the carrier has no non-field keys)', () => {
    expect(PENDING_STATE_KEYS.carrier).toEqual([]);
    expect(carrierEditTolerated({ pendingFields: ['nip', 'countries'] })).toEqual(['nip']);
  });
});

describe('PENDING_FORM_EMPTY', () => {
  it('has an empty form value for every catalogued key — and nothing else', () => {
    for (const entity of PENDING_ENTITIES) {
      expect(Object.keys(PENDING_FORM_EMPTY[entity]).sort()).toEqual(
        [...PENDABLE_FIELDS[entity]].sort(),
      );
    }
  });
  it('every empty form value reads as empty', () => {
    for (const entity of PENDING_ENTITIES) {
      for (const value of Object.values(PENDING_FORM_EMPTY[entity])) {
        expect(isEmptyFormValue(value)).toBe(true);
      }
    }
  });
});

describe('isEmptyFormValue', () => {
  it.each([undefined, null, '', '   ', Number.NaN, []])('%p is empty', (v) => {
    expect(isEmptyFormValue(v)).toBe(true);
  });
  it.each([false, 0, 'OTHER', 'STD', ['PL'], true])('%p is an answer', (v) => {
    expect(isEmptyFormValue(v)).toBe(false);
  });
});

describe('seedPendingEmpty', () => {
  it('replaces each pending key by its empty form value — never the placeholder', () => {
    const seed = { certificateL: false, type: 'STD', plateNumber: 'WX 1' };
    expect(seedPendingEmpty(seed, ['certificateL', 'type'], PENDING_FORM_EMPTY.vehicle)).toEqual({
      certificateL: null,
      type: '',
      plateNumber: 'WX 1',
    });
  });
  it('certificateL is seeded `null`, never `undefined` (the <Controller> would fall back to its mount value)', () => {
    // react-hook-form's useWatch returns the value it saw at mount when the form
    // value is `undefined` — «Nie» from the create defaults on the first open.
    const seeded = seedPendingEmpty({ certificateL: false }, ['certificateL'], PENDING_FORM_EMPTY.vehicle);
    expect(seeded.certificateL).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(seeded, 'certificateL')).toBe(true);
  });
  it('driver: nationality `OTHER` → «Wybierz…», languages `[]`, texts blank', () => {
    const seed = { phone: '', nationality: 'OTHER', languages: [] as string[], idDocumentNumber: '' };
    expect(
      seedPendingEmpty(seed, ['nationality', 'languages', 'phone'], PENDING_FORM_EMPTY.driver),
    ).toEqual({ phone: '', nationality: '', languages: [], idDocumentNumber: '' });
  });
  it('carrier: insurance 0 → blank number, placeholder e-mail → blank', () => {
    const seed = { insuranceValue: 0, email: 'brak+x@myfloat.invalid' };
    expect(seedPendingEmpty(seed, ['insuranceValue', 'email'], PENDING_FORM_EMPTY.carrier)).toEqual({
      insuranceValue: undefined,
      email: '',
    });
  });
  it('vehicle rates → blank number inputs; driver licence expiry → blank date', () => {
    const seed = { rateDe: 1.1, rateUe: 1.2, plateNumber: 'WX 1' };
    expect(seedPendingEmpty(seed, ['rateDe'], PENDING_FORM_EMPTY.vehicle)).toEqual({
      rateDe: undefined,
      rateUe: 1.2,
      plateNumber: 'WX 1',
    });
    expect(
      seedPendingEmpty({ licenseExpiry: '', phone: '+48' }, ['licenseExpiry'], PENDING_FORM_EMPTY.driver),
    ).toEqual({ licenseExpiry: '', phone: '+48' });
  });
  it('trailer: sideClearance 0 → blank (not NaN), type → «Wybierz…»', () => {
    const seed = { sideClearance: 0, trailerTypeId: 'type-std' };
    expect(
      seedPendingEmpty(seed, ['sideClearance', 'trailerTypeId'], PENDING_FORM_EMPTY.trailer),
    ).toEqual({ sideClearance: undefined, trailerTypeId: '' });
  });
  it('leaves a non-field mark alone — no field, no key added to the form values', () => {
    const seed = { gb: true, it: false, fr: false, rateDe: 1 };
    const seeded = seedPendingEmpty(seed, ['countries', 'gpsAgreementScan', 'rateDe'], PENDING_FORM_EMPTY.vehicle);
    expect(seeded).toEqual({ gb: true, it: false, fr: false, rateDe: undefined });
    expect(Object.keys(seeded)).not.toContain('countries');
    expect(Object.keys(seeded)).not.toContain('gpsAgreementScan');
  });
  it('returns the seed itself without marks', () => {
    const seed = { a: 1 };
    expect(seedPendingEmpty(seed, [], {})).toBe(seed);
  });
});

describe('pendingBadgeShown', () => {
  it('on while pending and empty, off once answered (even with the placeholder value)', () => {
    expect(pendingBadgeShown(['certificateL'], 'certificateL', undefined)).toBe(true);
    expect(pendingBadgeShown(['certificateL'], 'certificateL', null)).toBe(true);
    expect(pendingBadgeShown(['certificateL'], 'certificateL', false)).toBe(false);
    expect(pendingBadgeShown(['sideClearance'], 'sideClearance', 0)).toBe(false);
  });
  it('never for a key that is not pending', () => {
    expect(pendingBadgeShown([], 'phone', '')).toBe(false);
  });
  it('a rate: on while blank / NaN, off at 0 (a valid rate)', () => {
    expect(pendingBadgeShown(['rateDe'], 'rateDe', undefined)).toBe(true);
    expect(pendingBadgeShown(['rateDe'], 'rateDe', Number.NaN)).toBe(true);
    expect(pendingBadgeShown(['rateDe'], 'rateDe', 0)).toBe(false);
    expect(pendingBadgeShown([], 'rateDe', undefined)).toBe(false);
  });
  it('the licence expiry: on while blank, off once a date is picked', () => {
    expect(pendingBadgeShown(['licenseExpiry'], 'licenseExpiry', '')).toBe(true);
    expect(pendingBadgeShown(['licenseExpiry'], 'licenseExpiry', '2030-01-01')).toBe(false);
  });
});

describe('emptyToleratedKeys', () => {
  it('lists the still-empty tolerated keys only', () => {
    expect(
      emptyToleratedKeys({ phone: '', nationality: 'OTHER', languages: [] }, [
        'phone',
        'nationality',
        'languages',
      ]),
    ).toEqual(['phone', 'languages']);
  });
});

describe('tolerateEmptyKeys — vehicle edit (create rules, VehicleEditFormSchema)', () => {
  const base = zodLike(VehicleEditFormSchema);

  it('without tolerance an empty certificateL / type blocks the save (the old behaviour)', async () => {
    const r = await run(base, vehicleValues({ certificateL: undefined, type: '' }));
    expect(Object.keys(r.errors).sort()).toEqual(['certificateL', 'type']);
  });

  it('pending + empty → saves, and neither key reaches the body', async () => {
    const resolver = tolerateEmptyKeys(base, ['certificateL', 'type'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ certificateL: undefined, type: '' }));
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('certificateL');
    expect(r.values).not.toHaveProperty('type');
    expect(r.values).toHaveProperty('plateNumber', 'WX 12345');
  });

  it('pending + certificateL `null` (its seeded «no answer») → saves, not sent', async () => {
    const resolver = tolerateEmptyKeys(base, ['certificateL'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ certificateL: null }));
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('certificateL');
  });

  it('pending + answered with the placeholder value → SENT (false / STD clear the mark)', async () => {
    const resolver = tolerateEmptyKeys(base, ['certificateL', 'type'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ certificateL: false, type: 'STD' }));
    expect(r.errors).toEqual({});
    expect(r.values).toHaveProperty('certificateL', false);
    expect(r.values).toHaveProperty('type', 'STD');
  });

  it('only the tolerated key is spared — another empty required field still blocks', async () => {
    const resolver = tolerateEmptyKeys(base, ['certificateL'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ certificateL: undefined, type: '' }));
    expect(Object.keys(r.errors)).toEqual(['type']);
  });

  it('marked rates (decision 15) + empty → saves, and none of them is sent', async () => {
    const tolerated = pendingKeysOf('vehicle', ['rateDe', 'rateExport']);
    const resolver = tolerateEmptyKeys(base, tolerated, VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ rateDe: undefined, rateExport: Number.NaN }));
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('rateDe');
    expect(r.values).not.toHaveProperty('rateExport');
    expect(r.values).toHaveProperty('rateUe', 1.2);
  });

  it('a marked rate answered with 0 → SENT (0 is a valid rate, it clears the mark)', async () => {
    const resolver = tolerateEmptyKeys(base, ['rateDe'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ rateDe: 0 }));
    expect(r.errors).toEqual({});
    expect(r.values).toHaveProperty('rateDe', 0);
  });

  it('a marked rate does not spare another, unmarked empty rate', async () => {
    const resolver = tolerateEmptyKeys(base, ['rateDe'], VEHICLE_EDIT_STAND_INS);
    const r = await run(resolver, vehicleValues({ rateDe: undefined, rateUe: undefined }));
    expect(Object.keys(r.errors)).toEqual(['rateUe']);
  });

  it('no marks → an empty rate blocks like on create, even if the record holds NULL', async () => {
    // A vehicle created through the form (no marks) — whatever its columns
    // hold, the edit is as strict as the create (decision 15).
    const tolerated = pendingKeysOf('vehicle', []);
    expect(tolerated).toEqual([]);
    const resolver = tolerateEmptyKeys(base, tolerated, VEHICLE_EDIT_STAND_INS);
    expect(resolver).toBe(base);
    const r = await run(resolver, vehicleValues({ rateDe: undefined, rateImport: undefined }));
    expect(Object.keys(r.errors).sort()).toEqual(['rateDe', 'rateImport']);
  });

  it('with nothing tolerated the base resolver is returned as is', () => {
    expect(tolerateEmptyKeys(base, [], VEHICLE_EDIT_STAND_INS)).toBe(base);
  });

  it('every marked vehicle key has a stand-in (the edit validates with the create rules)', () => {
    for (const key of PENDABLE_FIELDS.vehicle) {
      expect(VEHICLE_EDIT_STAND_INS).toHaveProperty(key);
    }
    for (const key of VEHICLE_RATE_PENDABLE_FIELDS) {
      expect(VEHICLE_EDIT_STAND_INS[key]).toBe(0);
    }
  });

  it('every stand-in satisfies the create rules', () => {
    expect(VehicleEditFormSchema.safeParse(vehicleValues(VEHICLE_EDIT_STAND_INS)).success).toBe(
      true,
    );
  });

  it('all six keys marked and empty → saves with only the rest of the form', async () => {
    const all = [...PENDABLE_FIELDS.vehicle];
    const resolver = tolerateEmptyKeys(base, all, VEHICLE_EDIT_STAND_INS);
    const empties = seedPendingEmpty(vehicleValues(), all, PENDING_FORM_EMPTY.vehicle);
    const r = await run(resolver, empties);
    expect(r.errors).toEqual({});
    for (const key of all) expect(r.values).not.toHaveProperty(key);
  });
});

describe('tolerateEmptyKeys — driver edit (CreateDriverSchema)', () => {
  const base = zodLike(CreateDriverSchema);
  const all = ['phone', 'idDocumentNumber', 'nationality', 'languages'];

  it('all four pending and empty → saves; none of them (nor `languages: []`) is sent', async () => {
    const resolver = tolerateEmptyKeys(base, all, DRIVER_EDIT_STAND_INS);
    const r = await run(
      resolver,
      driverValues({ phone: '', idDocumentNumber: '', nationality: '', languages: [] }),
    );
    expect(r.errors).toEqual({});
    for (const key of all) expect(r.values).not.toHaveProperty(key);
  });

  it('partial: only the phone typed → the phone is sent, the rest stays out', async () => {
    const resolver = tolerateEmptyKeys(base, all, DRIVER_EDIT_STAND_INS);
    const r = await run(
      resolver,
      driverValues({ phone: '+48 500', idDocumentNumber: '', nationality: '', languages: [] }),
    );
    expect(r.values).toHaveProperty('phone', '+48 500');
    expect(r.values).not.toHaveProperty('nationality');
  });

  it('nationality OTHER picked → sent', async () => {
    const resolver = tolerateEmptyKeys(base, all, DRIVER_EDIT_STAND_INS);
    const r = await run(resolver, driverValues({ nationality: 'OTHER' }));
    expect(r.values).toHaveProperty('nationality', 'OTHER');
  });

  it('marked licence expiry (decision 15) + empty → saves, not sent', async () => {
    const resolver = tolerateEmptyKeys(
      base,
      pendingKeysOf('driver', ['phone', 'licenseExpiry']),
      DRIVER_EDIT_STAND_INS,
    );
    const r = await run(resolver, driverValues({ licenseExpiry: '' }));
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('licenseExpiry');
  });

  it('marked licence expiry picked → sent', async () => {
    const resolver = tolerateEmptyKeys(base, ['licenseExpiry'], DRIVER_EDIT_STAND_INS);
    const r = await run(resolver, driverValues({ licenseExpiry: '2031-05-01' }));
    expect(r.values).toHaveProperty('licenseExpiry', '2031-05-01');
  });

  it('no mark → an empty licence expiry blocks like on create, even if the record holds NULL', async () => {
    // Other marks do not spare it either — only its own key does.
    const resolver = tolerateEmptyKeys(base, pendingKeysOf('driver', ['phone']), DRIVER_EDIT_STAND_INS);
    const r = await run(resolver, driverValues({ licenseExpiry: '' }));
    expect(Object.keys(r.errors)).toEqual(['licenseExpiry']);
    const strict = tolerateEmptyKeys(base, pendingKeysOf('driver', []), DRIVER_EDIT_STAND_INS);
    expect(strict).toBe(base);
    expect(Object.keys((await run(strict, driverValues({ licenseExpiry: '' }))).errors)).toEqual([
      'licenseExpiry',
    ]);
  });

  it('every marked driver key has a stand-in (the edit validates with the create rules)', () => {
    for (const key of PENDABLE_FIELDS.driver) {
      expect(DRIVER_EDIT_STAND_INS).toHaveProperty(key);
    }
  });

  it('every stand-in satisfies the create rules', () => {
    expect(CreateDriverSchema.safeParse(driverValues(DRIVER_EDIT_STAND_INS)).success).toBe(true);
  });
});

describe('tolerateEmptyKeys — carrier edit (UpdateCarrierSchema.passthrough)', () => {
  const base = zodLike(UpdateCarrierSchema.passthrough());

  it('a placeholder e-mail seeded blank does not block the save and is not sent', async () => {
    const tolerated = carrierEditTolerated({
      pendingFields: ['email', 'accountEur'],
      email: 'brak+abc@myfloat.invalid',
      ordersEmail: 'brak+abc@myfloat.invalid',
    });
    expect(tolerated).toEqual(['email', 'accountEur', 'ordersEmail']);
    const resolver = tolerateEmptyKeys(base, tolerated);
    const r = await run(resolver, { email: '', ordersEmail: '', accountEur: 'PL61109010140000071219812874', name: 'X' });
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('email');
    expect(r.values).toHaveProperty('accountEur');
  });

  it('without tolerance the blank e-mail fails (why the import could not be saved before)', async () => {
    const r = await run(base, { email: '' });
    expect(Object.keys(r.errors)).toEqual(['email']);
  });

  it('a real carrier e-mail is not tolerated', () => {
    expect(carrierEditTolerated({ pendingFields: [], email: 'a@b.pl', ordersEmail: null })).toEqual([]);
  });
});

describe('tolerateEmptyKeys — trailer edit (partial update schema)', () => {
  const base = zodLike(UpdateTrailerObjectSchema.passthrough().superRefine(trailerCountsRefine));

  it('empty pending type / clearance → no stand-in needed, not sent', async () => {
    const resolver = tolerateEmptyKeys(base, ['trailerTypeId', 'sideClearance']);
    const r = await run(resolver, { trailerTypeId: '', sideClearance: undefined, plateNumber: 'WX 1' });
    expect(r.errors).toEqual({});
    expect(r.values).not.toHaveProperty('trailerTypeId');
    expect(r.values).not.toHaveProperty('sideClearance');
  });

  it('a clearance of 0 is an answer → sent', async () => {
    const resolver = tolerateEmptyKeys(base, ['sideClearance']);
    const r = await run(resolver, { sideClearance: 0 });
    expect(r.values).toHaveProperty('sideClearance', 0);
  });
});
