// docs/37 §4.5–4.6 — the second «Do uzupełnienia» catalogue: pending keys
// WITHOUT a field (a file under a checkbox, GB / IT / FR), their union with
// PENDABLE_FIELDS, the state-based clearing rule `stalePendingKeys`; §5.2
// (2026-11-20) — the adding rule `syncPendingStateKeys` (decisions 9, 13) and
// the per-record departure gate `blocksDeparture` (decision 7).

import { describe, expect, it } from 'vitest';

import { DOCUMENT_CATEGORIES, type DocumentStatus } from '../src/domain/document-expiry';
import {
  AUTO_ADDED_PENDING_STATE_KEYS,
  PENDABLE_FIELDS,
  PENDING_ENTITIES,
  PENDING_FILE_KEY_CATEGORIES,
  PENDING_KEYS,
  PENDING_STATE_KEYS,
  clearedPendingKeys,
  heldPendingStateKeys,
  isPendableField,
  isPendingKey,
  isPendingStateKey,
  isRealPendingValue,
  blocksDeparture,
  stalePendingKeys,
  syncPendingStateKeys,
  type DriverPendingState,
  type PendingStateAttachment,
  type TrailerPendingState,
  type VehiclePendingState,
} from '../src/domain/pending-fields';

// ─── Fixtures ────────────────────────────────────────────

function file<C extends string>(
  category: C,
  status: DocumentStatus = 'approved',
  deletedAt: string | null = null,
): { category: C; status: DocumentStatus; expiresAt: string | null; deletedAt: string | null } {
  return { category, status, expiresAt: null, deletedAt };
}

const MOUNTED = { status: 'uzywany' as const };

function vehicle(overrides: Partial<VehiclePendingState> = {}): VehiclePendingState {
  return { gpsDevice: null, gb: true, it: true, fr: false, attachments: [], ...overrides };
}

function trailer(overrides: Partial<TrailerPendingState> = {}): TrailerPendingState {
  return { certXl: false, attachments: [], ...overrides };
}

function driver(overrides: Partial<DriverPendingState> = {}): DriverPendingState {
  return { adr: false, attachments: [], ...overrides };
}

// ─── Catalogues ──────────────────────────────────────────

describe('PENDING_STATE_KEYS', () => {
  it('holds exactly the docs/37 §4.5 keys per entity (names fixed)', () => {
    expect(PENDING_STATE_KEYS).toEqual({
      carrier: [],
      vehicle: ['gpsAgreementScan', 'countries'],
      trailer: ['certXlFile'],
      driver: ['adrCertificateFile'],
    });
  });

  it('shares no key with PENDABLE_FIELDS of the same entity', () => {
    for (const entity of PENDING_ENTITIES) {
      for (const key of PENDING_STATE_KEYS[entity]) {
        expect(isPendableField(entity, key)).toBe(false);
      }
    }
  });

  it('leaves PENDABLE_FIELDS (the FIELD catalogue the web types over) untouched', () => {
    expect(PENDABLE_FIELDS).toEqual({
      carrier: [
        'email',
        'ordersEmail',
        'nip',
        'contactPerson',
        'phone',
        'accountEur',
        'companyAddress',
        'insuranceValue',
      ],
      vehicle: ['certificateL', 'type', 'rateDe', 'rateUe', 'rateExport', 'rateImport'],
      trailer: ['trailerTypeId', 'sideClearance'],
      driver: ['phone', 'idDocumentNumber', 'nationality', 'languages', 'licenseExpiry'],
    });
  });

  it('isPendingStateKey accepts only the entity’s own non-field keys', () => {
    expect(isPendingStateKey('vehicle', 'gpsAgreementScan')).toBe(true);
    expect(isPendingStateKey('vehicle', 'countries')).toBe(true);
    expect(isPendingStateKey('trailer', 'certXlFile')).toBe(true);
    expect(isPendingStateKey('driver', 'adrCertificateFile')).toBe(true);
    expect(isPendingStateKey('trailer', 'countries')).toBe(false);
    expect(isPendingStateKey('carrier', 'gpsAgreementScan')).toBe(false);
    expect(isPendingStateKey('vehicle', 'certificateL')).toBe(false);
    expect(isPendingStateKey('vehicle', 'junk')).toBe(false);
  });
});

describe('PENDING_FILE_KEY_CATEGORIES', () => {
  it('maps each file mark to the real attachment category', () => {
    expect(PENDING_FILE_KEY_CATEGORIES).toEqual({
      vehicle: { gpsAgreementScan: 'gps' },
      trailer: { certXlFile: 'cert_xl' },
      driver: { adrCertificateFile: 'adr' },
    });
    expect(DOCUMENT_CATEGORIES.vehicle).toContain('gps');
    expect(DOCUMENT_CATEGORIES.trailer).toContain('cert_xl');
    expect(DOCUMENT_CATEGORIES.driver).toContain('adr');
  });
});

describe('PENDING_KEYS / isPendingKey', () => {
  it('is PENDABLE_FIELDS then PENDING_STATE_KEYS, per entity', () => {
    for (const entity of PENDING_ENTITIES) {
      expect([...PENDING_KEYS[entity]]).toEqual([
        ...PENDABLE_FIELDS[entity],
        ...PENDING_STATE_KEYS[entity],
      ]);
    }
  });

  it('accepts a field key and a non-field key, refuses junk and other entities’ keys', () => {
    expect(isPendingKey('vehicle', 'certificateL')).toBe(true);
    expect(isPendingKey('vehicle', 'countries')).toBe(true);
    expect(isPendingKey('driver', 'adrCertificateFile')).toBe(true);
    expect(isPendingKey('carrier', 'nip')).toBe(true);
    expect(isPendingKey('carrier', 'countries')).toBe(false);
    expect(isPendingKey('trailer', 'gpsAgreementScan')).toBe(false);
    expect(isPendingKey('driver', 'legacyKey')).toBe(false);
  });
});

// ─── A value never clears a non-field key ────────────────

describe('clearedPendingKeys never drops a non-field key', () => {
  it.each([
    ['vehicle', ['gpsAgreementScan', 'countries']],
    ['trailer', ['certXlFile']],
    ['driver', ['adrCertificateFile']],
  ] as const)('%s: kept whatever the DTO holds under that name', (entity, keys) => {
    const dto = {
      gpsAgreementScan: 'scan.pdf',
      countries: ['GB', 'IT', 'FR'],
      certXlFile: true,
      adrCertificateFile: { name: 'adr.pdf' },
      gb: true,
      it: true,
      fr: true,
      certXl: false,
      adr: false,
    };
    expect(clearedPendingKeys(entity, keys, dto)).toEqual([...keys]);
  });

  it('a field key next to it is still cleared by its value', () => {
    expect(
      clearedPendingKeys('vehicle', ['countries', 'certificateL'], { certificateL: false }),
    ).toEqual(['countries']);
  });

  it('isRealPendingValue is false for a non-field key, the clearing rule for a field key', () => {
    expect(isRealPendingValue('vehicle', 'countries', ['GB', 'IT'])).toBe(false);
    expect(isRealPendingValue('trailer', 'certXlFile', true)).toBe(false);
    expect(isRealPendingValue('vehicle', 'certificateL', false)).toBe(true);
    expect(isRealPendingValue('carrier', 'nip', '   ')).toBe(false);
    expect(isRealPendingValue('carrier', 'insuranceValue', 0)).toBe(false);
    expect(isRealPendingValue('vehicle', 'rateDe', 0)).toBe(true);
    expect(isRealPendingValue('driver', 'languages', [])).toBe(false);
    expect(isRealPendingValue('driver', 'licenseExpiry', null)).toBe(false);
  });
});

// ─── stalePendingKeys — vehicle gpsAgreementScan ─────────

describe('stalePendingKeys — vehicle gpsAgreementScan', () => {
  const KEY = ['gpsAgreementScan'];

  it('stays while a device is mounted and no umowa GPS exists', () => {
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: MOUNTED }))).toEqual(KEY);
  });

  it('goes when the device is taken off', () => {
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: null }))).toEqual([]);
  });

  it('goes when the linked device is not mounted (wolny / serwis)', () => {
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: { status: 'wolny' } }))).toEqual([]);
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: { status: 'serwis' } }))).toEqual([]);
  });

  it('goes when an approved, live umowa GPS exists (expired or not)', () => {
    const attachments: PendingStateAttachment<'vehicle'>[] = [
      { ...file('gps'), expiresAt: '2020-01-01' },
    ];
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: MOUNTED, attachments }))).toEqual(
      [],
    );
  });

  it.each([
    ['a pending upload (waiting for verification)', [file('gps', 'pending')]],
    ['a rejected file', [file('gps', 'rejected')]],
    ['a soft-deleted approved file', [file('gps', 'approved', '2026-11-19T10:00:00.000Z')]],
    ['an approved porozumienie (other category)', [file('agreement')]],
  ] as const)('stays with %s', (_label, attachments) => {
    expect(
      stalePendingKeys('vehicle', KEY, vehicle({ gpsDevice: MOUNTED, attachments: [...attachments] })),
    ).toEqual(KEY);
  });
});

// ─── stalePendingKeys — vehicle countries ────────────────

describe('stalePendingKeys — vehicle countries', () => {
  const KEY = ['countries'];

  it.each([
    [null, null, null],
    [false, false, false],
    [true, false, false],
    [false, null, true],
    [null, true, null],
  ])('stays with gb=%s it=%s fr=%s (fewer than 2 on)', (gb, it, fr) => {
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gb, it, fr }))).toEqual(KEY);
  });

  it.each([
    [true, true, null],
    [true, null, true],
    [null, true, true],
    [true, true, true],
  ])('goes with gb=%s it=%s fr=%s (2 of 3 on)', (gb, it, fr) => {
    expect(stalePendingKeys('vehicle', KEY, vehicle({ gb, it, fr }))).toEqual([]);
  });

  it('the two vehicle keys are independent', () => {
    const both = ['gpsAgreementScan', 'countries'];
    expect(
      stalePendingKeys('vehicle', both, vehicle({ gpsDevice: MOUNTED, gb: true, it: true })),
    ).toEqual(['gpsAgreementScan']);
    expect(
      stalePendingKeys(
        'vehicle',
        both,
        vehicle({ gpsDevice: MOUNTED, gb: true, it: false, fr: false, attachments: [file('gps')] }),
      ),
    ).toEqual(['countries']);
  });
});

// ─── stalePendingKeys — trailer certXlFile ───────────────

describe('stalePendingKeys — trailer certXlFile', () => {
  const KEY = ['certXlFile'];

  it('stays while certXl is on and no approved XL certificate exists', () => {
    expect(stalePendingKeys('trailer', KEY, trailer({ certXl: true }))).toEqual(KEY);
    expect(
      stalePendingKeys('trailer', KEY, trailer({ certXl: true, attachments: [file('cert_xl', 'pending')] })),
    ).toEqual(KEY);
  });

  it('goes when certXl is switched off (false or NULL)', () => {
    expect(stalePendingKeys('trailer', KEY, trailer({ certXl: false }))).toEqual([]);
    expect(stalePendingKeys('trailer', KEY, trailer({ certXl: null }))).toEqual([]);
  });

  it('goes when an approved, live XL certificate exists', () => {
    expect(
      stalePendingKeys('trailer', KEY, trailer({ certXl: true, attachments: [file('cert_xl')] })),
    ).toEqual([]);
  });

  it('a soft-deleted certificate does not count', () => {
    expect(
      stalePendingKeys(
        'trailer',
        KEY,
        trailer({ certXl: true, attachments: [file('cert_xl', 'approved', '2026-11-19T10:00:00Z')] }),
      ),
    ).toEqual(KEY);
  });
});

// ─── stalePendingKeys — driver adrCertificateFile ────────

describe('stalePendingKeys — driver adrCertificateFile', () => {
  const KEY = ['adrCertificateFile'];

  it('stays while adr is on and no approved świadectwo ADR exists', () => {
    expect(stalePendingKeys('driver', KEY, driver({ adr: true }))).toEqual(KEY);
    expect(
      stalePendingKeys('driver', KEY, driver({ adr: true, attachments: [file('adr', 'rejected')] })),
    ).toEqual(KEY);
  });

  it('goes when adr is switched off', () => {
    expect(stalePendingKeys('driver', KEY, driver({ adr: false }))).toEqual([]);
  });

  it('goes when an approved, live świadectwo ADR exists', () => {
    expect(
      stalePendingKeys('driver', KEY, driver({ adr: true, attachments: [file('adr')] })),
    ).toEqual([]);
  });
});

// ─── stalePendingKeys — what it never does ───────────────

describe('stalePendingKeys only removes non-field keys', () => {
  it('keeps field keys and unknown keys, order preserved, duplicates dropped', () => {
    expect(
      stalePendingKeys(
        'vehicle',
        ['rateDe', 'countries', 'legacyKey', 'certificateL', 'countries', 'rateDe'],
        vehicle({ gb: true, it: true }),
      ),
    ).toEqual(['rateDe', 'legacyKey', 'certificateL']);
  });

  it('never adds a key whose condition holds but is not in the list', () => {
    expect(
      stalePendingKeys('vehicle', ['type'], vehicle({ gpsDevice: MOUNTED, gb: null, it: null, fr: null })),
    ).toEqual(['type']);
    expect(stalePendingKeys('trailer', [], trailer({ certXl: true }))).toEqual([]);
  });

  it('the carrier has no non-field key — its list comes back as is', () => {
    expect(stalePendingKeys('carrier', ['nip', 'countries', 'nip'], {})).toEqual(['nip', 'countries']);
  });

  it('chains with clearedPendingKeys (field keys by value, then non-field keys by state)', () => {
    const current = ['certificateL', 'rateDe', 'countries', 'gpsAgreementScan'];
    const afterValues = clearedPendingKeys('vehicle', current, { certificateL: true, gb: true, it: true });
    const afterState = stalePendingKeys(
      'vehicle',
      afterValues,
      vehicle({ gpsDevice: MOUNTED, gb: true, it: true }),
    );
    expect(afterValues).toEqual(['rateDe', 'countries', 'gpsAgreementScan']);
    expect(afterState).toEqual(['rateDe', 'gpsAgreementScan']);
  });

  it('does not mutate its input', () => {
    const current = ['countries'];
    stalePendingKeys('vehicle', current, vehicle());
    expect(current).toEqual(['countries']);
  });
});

describe('heldPendingStateKeys', () => {
  it('lists the non-field keys whose condition holds, in catalogue order', () => {
    expect(
      heldPendingStateKeys('vehicle', vehicle({ gpsDevice: MOUNTED, gb: null, it: null, fr: true })),
    ).toEqual(['gpsAgreementScan', 'countries']);
    expect(heldPendingStateKeys('vehicle', vehicle())).toEqual([]);
    expect(heldPendingStateKeys('trailer', trailer({ certXl: true }))).toEqual(['certXlFile']);
    expect(heldPendingStateKeys('driver', driver({ adr: true }))).toEqual(['adrCertificateFile']);
    expect(heldPendingStateKeys('carrier', {})).toEqual([]);
  });
});

// ─── syncPendingStateKeys (docs/37 §5.2 decisions 9, 13) ─

describe('AUTO_ADDED_PENDING_STATE_KEYS', () => {
  it('is the file marks only — never countries', () => {
    expect(AUTO_ADDED_PENDING_STATE_KEYS).toEqual({
      carrier: [],
      vehicle: ['gpsAgreementScan'],
      trailer: ['certXlFile'],
      driver: ['adrCertificateFile'],
    });
    for (const entity of PENDING_ENTITIES) {
      for (const key of AUTO_ADDED_PENDING_STATE_KEYS[entity]) {
        expect(isPendingStateKey(entity, key)).toBe(true);
        expect(Object.keys(PENDING_FILE_KEY_CATEGORIES[entity as keyof typeof PENDING_FILE_KEY_CATEGORIES] ?? {}))
          .toContain(key);
      }
    }
  });
});

describe('syncPendingStateKeys', () => {
  it('vehicle: a mounted device without an approved umowa GPS ADDS gpsAgreementScan (registry mount, umowa deleted)', () => {
    expect(syncPendingStateKeys('vehicle', [], vehicle({ gpsDevice: MOUNTED }))).toEqual([
      'gpsAgreementScan',
    ]);
    expect(syncPendingStateKeys('vehicle', ['rateDe'], vehicle({ gpsDevice: MOUNTED }))).toEqual([
      'rateDe',
      'gpsAgreementScan',
    ]);
  });

  it('vehicle: a pending / rejected / deleted umowa does not prevent the mark', () => {
    for (const att of [file('gps', 'pending'), file('gps', 'rejected'), file('gps', 'approved', '2026-11-20')]) {
      expect(
        syncPendingStateKeys('vehicle', [], vehicle({ gpsDevice: MOUNTED, attachments: [att] })),
      ).toEqual(['gpsAgreementScan']);
    }
  });

  it('vehicle: an approved, live umowa GPS (expired too) → no mark', () => {
    expect(
      syncPendingStateKeys('vehicle', [], vehicle({ gpsDevice: MOUNTED, attachments: [file('gps')] })),
    ).toEqual([]);
  });

  it('vehicle: no device / a free or in-service device → no mark', () => {
    expect(syncPendingStateKeys('vehicle', [], vehicle())).toEqual([]);
    expect(syncPendingStateKeys('vehicle', [], vehicle({ gpsDevice: { status: 'wolny' } }))).toEqual([]);
    expect(syncPendingStateKeys('vehicle', [], vehicle({ gpsDevice: { status: 'serwis' } }))).toEqual([]);
  });

  it('vehicle: countries is NEVER added (< 2 of GB / IT / FR), only dropped', () => {
    expect(
      syncPendingStateKeys('vehicle', ['type'], vehicle({ gb: null, it: null, fr: null })),
    ).toEqual(['type']);
    expect(
      syncPendingStateKeys('vehicle', ['countries'], vehicle({ gb: true, it: true })),
    ).toEqual([]);
  });

  it('trailer: certXl on without an approved certificate ADDS certXlFile; with one → nothing', () => {
    expect(syncPendingStateKeys('trailer', [], trailer({ certXl: true }))).toEqual(['certXlFile']);
    expect(
      syncPendingStateKeys('trailer', [], trailer({ certXl: true, attachments: [file('cert_xl')] })),
    ).toEqual([]);
    expect(syncPendingStateKeys('trailer', [], trailer({ certXl: false }))).toEqual([]);
    expect(syncPendingStateKeys('trailer', [], trailer({ certXl: null }))).toEqual([]);
  });

  it('driver: adr on without an approved świadectwo ADDS adrCertificateFile; with one → nothing', () => {
    expect(syncPendingStateKeys('driver', ['phone'], driver({ adr: true }))).toEqual([
      'phone',
      'adrCertificateFile',
    ]);
    expect(
      syncPendingStateKeys('driver', [], driver({ adr: true, attachments: [file('adr')] })),
    ).toEqual([]);
    expect(syncPendingStateKeys('driver', [], driver({ adr: false }))).toEqual([]);
  });

  it('an already standing mark is not duplicated', () => {
    expect(
      syncPendingStateKeys('vehicle', ['gpsAgreementScan', 'type'], vehicle({ gpsDevice: MOUNTED })),
    ).toEqual(['gpsAgreementScan', 'type']);
  });

  it('drops stale marks like stalePendingKeys does (device off → the mark goes)', () => {
    expect(syncPendingStateKeys('vehicle', ['gpsAgreementScan', 'rateUe'], vehicle())).toEqual([
      'rateUe',
    ]);
  });

  it('the carrier has no auto mark — its list comes back as is (duplicates dropped)', () => {
    expect(syncPendingStateKeys('carrier', ['nip', 'nip'], {})).toEqual(['nip']);
  });

  it('does not mutate its input', () => {
    const current = ['type'];
    syncPendingStateKeys('vehicle', current, vehicle({ gpsDevice: MOUNTED }));
    expect(current).toEqual(['type']);
  });
});

// ─── blocksDeparture (docs/37 §5.2 decision 7) ───────────

describe('blocksDeparture', () => {
  it.each([
    [[], false],
    [['type'], true],
    [['rateDe'], true],
    [['gpsAgreementScan'], true],
    [['countries'], true],
    [['certXlFile'], true],
    [['legacyKey'], true],
  ])('%j → %s (any key of the FULL list)', (pendingFields, expected) => {
    expect(blocksDeparture(pendingFields)).toBe(expected);
  });
});
