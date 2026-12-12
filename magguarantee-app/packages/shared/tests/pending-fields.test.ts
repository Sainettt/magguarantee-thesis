// docs/36 §3.1 — «Do uzupełnienia»: pendable-field catalogue, the clearing
// rule of `pendingFields`, placeholder e-mails of the carrier import; decision
// 15 — nullable-but-required-on-create keys (vehicle rates, licence expiry) and
// the pricing keys hidden from viewers without the rates.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  PENDABLE_FIELDS,
  PENDING_ENTITIES,
  PLACEHOLDER_EMAIL_DOMAIN,
  VEHICLE_RATE_PENDABLE_FIELDS,
  clearedPendingKeys,
  isPendableField,
  isPlaceholderEmail,
  isRatePendingKey,
  placeholderEmailFor,
  withoutRatePendingKeys,
} from '../src/domain/pending-fields';
import { UpdateCarrierSchema } from '../src/schemas/carriers';
import { UpdateDriverSchema } from '../src/schemas/drivers';
import { UpdateTrailerSchema } from '../src/schemas/trailers';
import { UpdateVehicleSchema } from '../src/schemas/vehicles';

const UUID = '11111111-1111-4111-8111-111111111111';

// ─── Catalogue ───────────────────────────────────────────

describe('PENDABLE_FIELDS', () => {
  it('lists the four entities', () => {
    expect([...PENDING_ENTITIES]).toEqual(['carrier', 'vehicle', 'trailer', 'driver']);
    expect(Object.keys(PENDABLE_FIELDS).sort()).toEqual([...PENDING_ENTITIES].sort());
  });

  it('holds exactly the docs/36 §3.1 p. 10 + decision 15 keys per entity', () => {
    expect([...PENDABLE_FIELDS.carrier]).toEqual([
      'email',
      'ordersEmail',
      'nip',
      'contactPerson',
      'phone',
      'accountEur',
      'companyAddress',
      'insuranceValue',
    ]);
    expect([...PENDABLE_FIELDS.vehicle]).toEqual([
      'certificateL',
      'type',
      'rateDe',
      'rateUe',
      'rateExport',
      'rateImport',
    ]);
    expect([...PENDABLE_FIELDS.trailer]).toEqual(['trailerTypeId', 'sideClearance']);
    expect([...PENDABLE_FIELDS.driver]).toEqual([
      'phone',
      'idDocumentNumber',
      'nationality',
      'languages',
      'licenseExpiry',
    ]);
  });

  it('decision 15: rates and licenseExpiry are pendable, other nullable columns are not', () => {
    for (const k of ['rateDe', 'rateUe', 'rateExport', 'rateImport']) {
      expect(isPendableField('vehicle', k)).toBe(true);
    }
    expect(isPendableField('driver', 'licenseExpiry')).toBe(true);
    // Nullable, not required on create — never pending.
    for (const k of ['gb', 'it', 'fr', 'ratesPlusTolls', 'sideNumber', 'agreement']) {
      expect(isPendableField('vehicle', k)).toBe(false);
    }
    for (const k of ['email', 'phone2', 'notes']) {
      expect(isPendableField('driver', k)).toBe(false);
    }
    // Keys stay per entity.
    expect(isPendableField('carrier', 'rateDe')).toBe(false);
    expect(isPendableField('vehicle', 'licenseExpiry')).toBe(false);
  });

  it('isPendableField checks the entity catalogue only', () => {
    expect(isPendableField('carrier', 'nip')).toBe(true);
    expect(isPendableField('driver', 'phone')).toBe(true);
    expect(isPendableField('vehicle', 'nip')).toBe(false);
    expect(isPendableField('carrier', 'certificateL')).toBe(false);
    expect(isPendableField('carrier', 'toString')).toBe(false);
    expect(isPendableField('trailer', '')).toBe(false);
  });
});

// ─── Placeholder e-mail ──────────────────────────────────

describe('placeholderEmailFor', () => {
  it('builds brak+<login>@myfloat.invalid', () => {
    expect(PLACEHOLDER_EMAIL_DOMAIN).toBe('myfloat.invalid');
    expect(placeholderEmailFor('transpol')).toBe('brak+transpol@myfloat.invalid');
  });

  it('lower-cases the login', () => {
    expect(placeholderEmailFor('Trans-POL_2.pl')).toBe('brak+trans-pol_2.pl@myfloat.invalid');
  });

  it.each(['transpol', 'Trans-Pol', 'a.b-c_d', 'X9', 'firma_2026'])(
    'is a valid e-mail for login %s and is recognised as a placeholder',
    (login) => {
      const email = placeholderEmailFor(login);
      expect(z.string().email().safeParse(email).success).toBe(true);
      expect(isPlaceholderEmail(email)).toBe(true);
    },
  );

  it('two logins never share a placeholder (User.email is unique)', () => {
    expect(placeholderEmailFor('alfa')).not.toBe(placeholderEmailFor('alfa2'));
  });
});

describe('isPlaceholderEmail', () => {
  it.each([
    'brak+transpol@myfloat.invalid',
    'BRAK+TRANSPOL@myfloat.INVALID',
    'Brak+x@myfloat.Invalid',
    'anything@myfloat.invalid',
    '  brak+x@myfloat.invalid  ',
  ])('true for %s', (v) => {
    expect(isPlaceholderEmail(v)).toBe(true);
  });

  it.each([
    'biuro@trans-pol.pl',
    'brak+x@example.com',
    'x@sub.myfloat.invalid',
    'x@myfloat.invalid.pl',
    'x@xmyfloat.invalid',
    'myfloat.invalid',
    '',
  ])('false for %s', (v) => {
    expect(isPlaceholderEmail(v)).toBe(false);
  });

  it('false for null / undefined', () => {
    expect(isPlaceholderEmail(null)).toBe(false);
    expect(isPlaceholderEmail(undefined)).toBe(false);
  });
});

// ─── clearedPendingKeys ──────────────────────────────────

describe('clearedPendingKeys — text fields', () => {
  it.each([
    ['carrier', 'nip'],
    ['carrier', 'contactPerson'],
    ['carrier', 'phone'],
    ['carrier', 'accountEur'],
    ['carrier', 'companyAddress'],
    ['driver', 'phone'],
    ['driver', 'idDocumentNumber'],
  ] as const)('%s.%s clears on a non-empty string', (entity, key) => {
    expect(clearedPendingKeys(entity, [key], { [key]: 'X1' })).toEqual([]);
  });

  it.each(['', '   ', '\t\n'])('an empty / blank string %j does not clear', (v) => {
    expect(clearedPendingKeys('carrier', ['nip'], { nip: v })).toEqual(['nip']);
    expect(clearedPendingKeys('driver', ['phone'], { phone: v })).toEqual(['phone']);
  });

  it('absent, undefined, null or a non-string do not clear', () => {
    expect(clearedPendingKeys('carrier', ['contactPerson'], {})).toEqual(['contactPerson']);
    expect(clearedPendingKeys('carrier', ['contactPerson'], { contactPerson: undefined })).toEqual([
      'contactPerson',
    ]);
    expect(clearedPendingKeys('carrier', ['contactPerson'], { contactPerson: null })).toEqual([
      'contactPerson',
    ]);
    expect(clearedPendingKeys('driver', ['idDocumentNumber'], { idDocumentNumber: 123 })).toEqual([
      'idDocumentNumber',
    ]);
  });
});

describe('clearedPendingKeys — e-mail fields', () => {
  it.each(['email', 'ordersEmail'] as const)('carrier.%s clears on a real address', (key) => {
    expect(clearedPendingKeys('carrier', [key], { [key]: 'biuro@trans-pol.pl' })).toEqual([]);
  });

  it.each(['email', 'ordersEmail'] as const)('carrier.%s does NOT clear on a placeholder', (key) => {
    expect(
      clearedPendingKeys('carrier', [key], { [key]: placeholderEmailFor('transpol') }),
    ).toEqual([key]);
    expect(
      clearedPendingKeys('carrier', [key], { [key]: 'BRAK+TRANSPOL@myfloat.INVALID' }),
    ).toEqual([key]);
  });

  it('an empty e-mail does not clear', () => {
    expect(clearedPendingKeys('carrier', ['ordersEmail'], { ordersEmail: '' })).toEqual([
      'ordersEmail',
    ]);
    expect(clearedPendingKeys('carrier', ['email'], { email: '  ' })).toEqual(['email']);
  });
});

describe('clearedPendingKeys — presence fields (boolean / enum / FK / number)', () => {
  it('certificateL = false clears (a valid answer that looks like the placeholder)', () => {
    expect(clearedPendingKeys('vehicle', ['certificateL'], { certificateL: false })).toEqual([]);
  });

  it('certificateL = true clears', () => {
    expect(clearedPendingKeys('vehicle', ['certificateL'], { certificateL: true })).toEqual([]);
  });

  it('type = STD clears (same value as the placeholder)', () => {
    expect(clearedPendingKeys('vehicle', ['type'], { type: 'STD' })).toEqual([]);
  });

  it('sideClearance = 0 clears', () => {
    expect(clearedPendingKeys('trailer', ['sideClearance'], { sideClearance: 0 })).toEqual([]);
  });

  it('trailerTypeId clears when present', () => {
    expect(clearedPendingKeys('trailer', ['trailerTypeId'], { trailerTypeId: UUID })).toEqual([]);
  });

  it('nationality = OTHER clears', () => {
    expect(clearedPendingKeys('driver', ['nationality'], { nationality: 'OTHER' })).toEqual([]);
  });

  it('absent, undefined or null do not clear', () => {
    expect(clearedPendingKeys('vehicle', ['certificateL', 'type'], {})).toEqual([
      'certificateL',
      'type',
    ]);
    expect(
      clearedPendingKeys('trailer', ['sideClearance'], { sideClearance: undefined }),
    ).toEqual(['sideClearance']);
    expect(clearedPendingKeys('driver', ['nationality'], { nationality: null })).toEqual([
      'nationality',
    ]);
  });
});

describe('clearedPendingKeys — insuranceValue and languages', () => {
  it('insuranceValue clears only on a number > 0', () => {
    expect(clearedPendingKeys('carrier', ['insuranceValue'], { insuranceValue: 300_000 })).toEqual(
      [],
    );
    expect(clearedPendingKeys('carrier', ['insuranceValue'], { insuranceValue: 0.01 })).toEqual([]);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '300000', null, undefined])(
    'insuranceValue %j does not clear',
    (v) => {
      expect(clearedPendingKeys('carrier', ['insuranceValue'], { insuranceValue: v })).toEqual([
        'insuranceValue',
      ]);
    },
  );

  it('languages clears only on a non-empty array', () => {
    expect(clearedPendingKeys('driver', ['languages'], { languages: ['PL'] })).toEqual([]);
    expect(clearedPendingKeys('driver', ['languages'], { languages: [] })).toEqual(['languages']);
    expect(clearedPendingKeys('driver', ['languages'], { languages: 'PL' })).toEqual(['languages']);
    expect(clearedPendingKeys('driver', ['languages'], {})).toEqual(['languages']);
  });
});

describe('clearedPendingKeys — vehicle rates (decision 15)', () => {
  const RATES = ['rateDe', 'rateUe', 'rateExport', 'rateImport'] as const;

  it.each(RATES)('vehicle.%s clears on a positive rate', (key) => {
    expect(clearedPendingKeys('vehicle', [key], { [key]: 1.25 })).toEqual([]);
  });

  it.each(RATES)('vehicle.%s clears on 0 (a valid rate)', (key) => {
    expect(clearedPendingKeys('vehicle', [key], { [key]: 0 })).toEqual([]);
  });

  it.each([null, undefined, -0.01, Number.NaN, Number.POSITIVE_INFINITY, '1.2', '', true])(
    'a rate %j does not clear',
    (v) => {
      expect(clearedPendingKeys('vehicle', ['rateDe'], { rateDe: v })).toEqual(['rateDe']);
    },
  );

  it('an absent rate does not clear', () => {
    expect(clearedPendingKeys('vehicle', [...RATES], {})).toEqual([...RATES]);
  });

  it('clears only the rates that were saved — partial save (decision 9)', () => {
    expect(
      clearedPendingKeys('vehicle', ['certificateL', ...RATES], { rateDe: 0.9, rateImport: 0 }),
    ).toEqual(['certificateL', 'rateUe', 'rateExport']);
  });

  it('a rate key on another entity is unknown and kept', () => {
    expect(clearedPendingKeys('trailer', ['rateDe'], { rateDe: 1 })).toEqual(['rateDe']);
  });
});

describe('clearedPendingKeys — driver licenseExpiry (decision 15)', () => {
  it.each(['2027-03-31', '2028-02-29', '1999-01-01'])('clears on the ISO date %s', (v) => {
    expect(clearedPendingKeys('driver', ['licenseExpiry'], { licenseExpiry: v })).toEqual([]);
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    '2027-02-30',
    '2027-13-01',
    '27-3-31',
    '2027-03-31T00:00:00Z',
    ' 2027-03-31',
    20270331,
    new Date('2027-03-31T00:00:00Z'),
  ])('%j does not clear', (v) => {
    expect(clearedPendingKeys('driver', ['licenseExpiry'], { licenseExpiry: v })).toEqual([
      'licenseExpiry',
    ]);
  });

  it('absent does not clear; other driver keys unaffected', () => {
    expect(
      clearedPendingKeys('driver', ['phone', 'licenseExpiry'], { phone: '+48 600 000 000' }),
    ).toEqual(['licenseExpiry']);
  });
});

// ─── Pricing keys ────────────────────────────────────────

describe('VEHICLE_RATE_PENDABLE_FIELDS / withoutRatePendingKeys (decision 15)', () => {
  it('are exactly the four rates, all in the vehicle catalogue', () => {
    expect([...VEHICLE_RATE_PENDABLE_FIELDS]).toEqual([
      'rateDe',
      'rateUe',
      'rateExport',
      'rateImport',
    ]);
    for (const k of VEHICLE_RATE_PENDABLE_FIELDS) {
      expect(isPendableField('vehicle', k)).toBe(true);
    }
  });

  it('isRatePendingKey', () => {
    expect(isRatePendingKey('rateDe')).toBe(true);
    expect(isRatePendingKey('rateImport')).toBe(true);
    expect(isRatePendingKey('ratesPlusTolls')).toBe(false);
    expect(isRatePendingKey('certificateL')).toBe(false);
    expect(isRatePendingKey('')).toBe(false);
  });

  it('drops the rate keys only, keeping order and unknown keys', () => {
    expect(
      withoutRatePendingKeys(['rateDe', 'certificateL', 'rateUe', 'legacy', 'type', 'rateImport']),
    ).toEqual(['certificateL', 'legacy', 'type']);
  });

  it('only rate keys → []; no rate keys → same keys', () => {
    expect(withoutRatePendingKeys(['rateDe', 'rateUe', 'rateExport', 'rateImport'])).toEqual([]);
    expect(withoutRatePendingKeys(['certificateL', 'type'])).toEqual(['certificateL', 'type']);
    expect(withoutRatePendingKeys([])).toEqual([]);
  });

  it('returns a new array and does not mutate the input', () => {
    const keys = ['type', 'rateDe'];
    const out = withoutRatePendingKeys(keys);
    expect(out).toEqual(['type']);
    expect(keys).toEqual(['type', 'rateDe']);
    const same = ['type'];
    expect(withoutRatePendingKeys(same)).not.toBe(same);
  });
});

describe('clearedPendingKeys — list handling', () => {
  it('keeps keys outside the entity catalogue, even when the DTO holds them', () => {
    expect(clearedPendingKeys('carrier', ['legacyKey'], { legacyKey: 'x' })).toEqual(['legacyKey']);
    // `certificateL` is a vehicle key — on a carrier it is unknown and kept.
    expect(clearedPendingKeys('carrier', ['certificateL'], { certificateL: true })).toEqual([
      'certificateL',
    ]);
    // `phone` of a carrier is not `phone` of a vehicle.
    expect(clearedPendingKeys('vehicle', ['phone'], { phone: '+48 600' })).toEqual(['phone']);
    expect(clearedPendingKeys('carrier', ['toString'], { toString: 'x' })).toEqual(['toString']);
  });

  it('clears only the keys with a real value, preserving order', () => {
    expect(
      clearedPendingKeys(
        'carrier',
        ['email', 'nip', 'phone', 'unknown', 'insuranceValue', 'accountEur'],
        { nip: '5250001009', phone: '', insuranceValue: 0, accountEur: 'PL61' },
      ),
    ).toEqual(['email', 'phone', 'unknown', 'insuranceValue']);
  });

  it('drops duplicates (first occurrence wins)', () => {
    expect(clearedPendingKeys('vehicle', ['type', 'x', 'type', 'x'], {})).toEqual(['type', 'x']);
    expect(clearedPendingKeys('vehicle', ['type', 'type'], { type: 'MEGA' })).toEqual([]);
  });

  it('an empty list stays empty; a DTO field that is not pending changes nothing', () => {
    expect(clearedPendingKeys('driver', [], { phone: '+48 600' })).toEqual([]);
    expect(clearedPendingKeys('driver', ['phone'], { nationality: 'PL' })).toEqual(['phone']);
  });

  it('does not mutate the input list and returns a new array', () => {
    const current = ['certificateL', 'type'];
    const out = clearedPendingKeys('vehicle', current, { certificateL: false });
    expect(out).toEqual(['type']);
    expect(current).toEqual(['certificateL', 'type']);
    const unchanged = clearedPendingKeys('vehicle', current, {});
    expect(unchanged).not.toBe(current);
  });
});

// ─── With the real parsed PATCH bodies ───────────────────

describe('clearedPendingKeys — on parsed update DTOs', () => {
  it('vehicle: certificateL=false from UpdateVehicleSchema clears', () => {
    const dto = UpdateVehicleSchema.parse({ certificateL: false });
    expect(clearedPendingKeys('vehicle', ['certificateL', 'type'], dto)).toEqual(['type']);
  });

  it('trailer: sideClearance=0 from UpdateTrailerSchema clears; an empty trailerTypeId does not', () => {
    const dto = UpdateTrailerSchema.parse({ sideClearance: 0, trailerTypeId: '' });
    expect(clearedPendingKeys('trailer', ['trailerTypeId', 'sideClearance'], dto)).toEqual([
      'trailerTypeId',
    ]);
  });

  it('carrier: an empty phone part (→ undefined) does not clear, a real nip does', () => {
    const dto = UpdateCarrierSchema.parse({ phone: '', nip: '5250001009' });
    expect(clearedPendingKeys('carrier', ['phone', 'nip'], dto)).toEqual(['phone']);
  });

  it('driver: nationality + languages from UpdateDriverSchema clear', () => {
    const dto = UpdateDriverSchema.parse({ nationality: 'OTHER', languages: ['PL'] });
    expect(
      clearedPendingKeys('driver', ['phone', 'idDocumentNumber', 'nationality', 'languages'], dto),
    ).toEqual(['phone', 'idDocumentNumber']);
  });

  it('vehicle: rateDe=0 from UpdateVehicleSchema clears; absent rates stay (decision 15)', () => {
    const dto = UpdateVehicleSchema.parse({ rateDe: 0, rateUe: 1.1 });
    expect(
      clearedPendingKeys('vehicle', ['rateDe', 'rateUe', 'rateExport', 'rateImport'], dto),
    ).toEqual(['rateExport', 'rateImport']);
  });

  it('driver: a licenseExpiry from UpdateDriverSchema clears; an empty one (→ undefined) does not', () => {
    expect(
      clearedPendingKeys(
        'driver',
        ['licenseExpiry'],
        UpdateDriverSchema.parse({ licenseExpiry: '2027-03-31' }),
      ),
    ).toEqual([]);
    expect(
      clearedPendingKeys('driver', ['licenseExpiry'], UpdateDriverSchema.parse({ licenseExpiry: '' })),
    ).toEqual(['licenseExpiry']);
  });
});
