// docs/30 §3 rows 5–7 + docs/40 — the pure planning of the carrier form's
// company documents: the registry-kind switch (every other kind's files go),
// and the foreign register's `registryCountry` / `registryDetails`, judged by
// the FINAL kind on PATCH.

import { UnprocessableEntityException } from '@nestjs/common';

import type { CarrierRegistryKind, UpdateCarrierDto } from '@magguarantee/shared';

import {
  planCarrierDocumentsOnCreate,
  planCarrierDocumentsOnUpdate,
  type CarrierDocumentsBefore,
} from './carrier-document-rules';
import { pdfFile } from './testing/carrier-form.fixtures';

const HRB = 'HRB 19445, Amtsgericht Frankfurt (Oder)';
const REGISTRY = { registry: pdfFile('registry.pdf', 'registry') };

function before(
  registryKind: CarrierRegistryKind | null,
  over: Partial<CarrierDocumentsBefore> = {},
): CarrierDocumentsBefore {
  const foreign = registryKind === 'foreign';
  return {
    registryKind,
    registryCountry: foreign ? 'DE' : null,
    registryDetails: foreign ? HRB : null,
    cabotageDe: false,
    approvedDocuments: [],
    ...over,
  };
}

/** The 422's `extensions`, or a failure when `fn` did not throw one. */
function extensionsOf(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    const body = (err as UnprocessableEntityException).getResponse() as {
      extensions?: Record<string, unknown>;
    };
    return body.extensions ?? {};
  }
  throw new Error('expected a 422');
}

const update = (dto: Partial<UpdateCarrierDto>) => dto as UpdateCarrierDto;

describe('planCarrierDocumentsOnUpdate — registry-kind switch', () => {
  it('CEIDG → foreign soft-deletes the CEIDG AND the KRS files, stores the foreign file, writes the details', () => {
    const plan = planCarrierDocumentsOnUpdate(
      before('ceidg'),
      update({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB }),
      REGISTRY,
    );
    expect(plan.softDeleteCategories).toEqual(['ceidg', 'krs']);
    expect(plan.files.map((f) => [f.category, f.expiresAt])).toEqual([['foreign', null]]);
    expect(plan.registryDetails).toEqual({ registryCountry: 'DE', registryDetails: HRB });
  });

  it('foreign → KRS nulls both columns and soft-deletes the CEIDG and foreign files', () => {
    const plan = planCarrierDocumentsOnUpdate(before('foreign'), update({ registryKind: 'krs' }), REGISTRY);
    expect(plan.registryDetails).toEqual({ registryCountry: null, registryDetails: null });
    expect(plan.softDeleteCategories).toEqual(['ceidg', 'foreign']);
    expect(plan.files.map((f) => f.category)).toEqual(['krs']);
  });

  it('KRS → CEIDG (the old two-kind switch) now also removes foreign files', () => {
    const plan = planCarrierDocumentsOnUpdate(before('krs'), update({ registryKind: 'ceidg' }), REGISTRY);
    expect(plan.softDeleteCategories).toEqual(['krs', 'foreign']);
    expect(plan.registryDetails).toEqual({});
  });

  it('null → foreign needs both details and the file', () => {
    expect(
      extensionsOf(() =>
        planCarrierDocumentsOnUpdate(before(null), update({ registryKind: 'foreign' }), REGISTRY),
      ),
    ).toEqual({
      code: 'CARRIER_REGISTRY_DETAILS_REQUIRED',
      fields: ['registryCountry', 'registryDetails'],
    });
    expect(
      extensionsOf(() =>
        planCarrierDocumentsOnUpdate(
          before(null),
          update({ registryKind: 'foreign', registryCountry: 'AT', registryDetails: 'FN 123456a' }),
          {},
        ),
      ),
    ).toEqual({ code: 'CARRIER_DOCUMENT_REQUIRED', categories: ['foreign'] });
    const ok = planCarrierDocumentsOnUpdate(
      before(null),
      update({ registryKind: 'foreign', registryCountry: 'AT', registryDetails: 'FN 123456a' }),
      REGISTRY,
    );
    expect(ok.softDeleteCategories).toEqual(['ceidg', 'krs']);
  });

  it('switching to foreign with only one detail field → REQUIRED names the other (the details come before the file)', () => {
    expect(
      extensionsOf(() =>
        planCarrierDocumentsOnUpdate(before('krs'), update({ registryKind: 'foreign', registryDetails: HRB }), {}),
      ),
    ).toEqual({ code: 'CARRIER_REGISTRY_DETAILS_REQUIRED', fields: ['registryCountry'] });
  });
});

describe('planCarrierDocumentsOnUpdate — staying foreign (docs/40 §5 p. 4)', () => {
  it('only new details: no file needed, nothing removed, only that column written', () => {
    const plan = planCarrierDocumentsOnUpdate(
      before('foreign'),
      update({ registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' }),
      {},
    );
    expect(plan.files).toEqual([]);
    expect(plan.softDeleteCategories).toEqual([]);
    expect(plan.registryDetails).toEqual({ registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' });
  });

  it('the kind re-sent as foreign + a new country is still «staying» (no file, partial patch)', () => {
    const plan = planCarrierDocumentsOnUpdate(
      before('foreign'),
      update({ registryKind: 'foreign', registryCountry: 'AT' }),
      {},
    );
    expect(plan.softDeleteCategories).toEqual([]);
    expect(plan.registryDetails).toEqual({ registryCountry: 'AT' });
  });

  it('an unrelated PATCH leaves both columns untouched', () => {
    const plan = planCarrierDocumentsOnUpdate(before('foreign'), update({ phone: '+49 1' }), {});
    expect(plan.registryDetails).toEqual({});
  });

  it('a stored gap (foreign without details) must be filled by the request', () => {
    const gap = before('foreign', { registryDetails: null });
    expect(
      extensionsOf(() => planCarrierDocumentsOnUpdate(gap, update({ registryCountry: 'DE' }), {})),
    ).toEqual({ code: 'CARRIER_REGISTRY_DETAILS_REQUIRED', fields: ['registryDetails'] });
    expect(
      planCarrierDocumentsOnUpdate(gap, update({ registryDetails: HRB }), {}).registryDetails,
    ).toEqual({ registryDetails: HRB });
  });

  it('a foreign file alone (another document of the same register) is stored', () => {
    const plan = planCarrierDocumentsOnUpdate(before('foreign'), update({}), REGISTRY);
    expect(plan.files.map((f) => f.category)).toEqual(['foreign']);
    expect(plan.softDeleteCategories).toEqual([]);
  });
});

describe('planCarrierDocumentsOnUpdate — details with a non-foreign final kind', () => {
  it.each([
    ['staying CEIDG', before('ceidg'), update({ registryCountry: 'DE' }), ['registryCountry']],
    ['staying KRS', before('krs'), update({ registryDetails: HRB }), ['registryDetails']],
    ['no kind at all', before(null), update({ registryCountry: 'DE', registryDetails: HRB }), ['registryCountry', 'registryDetails']],
    ['leaving foreign for CEIDG', before('foreign'), update({ registryKind: 'ceidg', registryCountry: 'DE' }), ['registryCountry']],
  ] as const)('%s → 422 CARRIER_REGISTRY_DETAILS_NOT_ALLOWED', (_label, state, dto, fields) => {
    expect(extensionsOf(() => planCarrierDocumentsOnUpdate(state, dto, REGISTRY))).toEqual({
      code: 'CARRIER_REGISTRY_DETAILS_NOT_ALLOWED',
      fields,
    });
  });

  it('stray stored details on a non-foreign carrier are cleared on its next save', () => {
    const stray = before('krs', { registryCountry: 'DE' });
    expect(planCarrierDocumentsOnUpdate(stray, update({ phone: '+48 1' }), {}).registryDetails).toEqual({
      registryCountry: null,
      registryDetails: null,
    });
  });
});

describe('planCarrierDocumentsOnCreate — foreign', () => {
  const create = { registryKind: 'foreign' as const, cabotageDe: false, insuranceExpiresAt: '2027-03-31' };

  it('needs the OCP and the foreign file; files get their categories', () => {
    expect(extensionsOf(() => planCarrierDocumentsOnCreate(create, {}))).toEqual({
      code: 'CARRIER_DOCUMENT_REQUIRED',
      categories: ['insurance', 'foreign'],
    });
    const plan = planCarrierDocumentsOnCreate(create, {
      insurance: pdfFile('ocp.pdf', 'insurance'),
      ...REGISTRY,
    });
    expect(plan.files.map((f) => f.category)).toEqual(['insurance', 'foreign']);
    expect(plan.softDeleteCategories).toEqual([]);
  });

  it('data-fill mode: a registry file without a kind → 422 CARRIER_REGISTRY_KIND_MISMATCH', () => {
    expect(
      extensionsOf(() =>
        planCarrierDocumentsOnCreate({ cabotageDe: false }, REGISTRY, { requireFiles: false }),
      ),
    ).toMatchObject({ code: 'CARRIER_REGISTRY_KIND_MISMATCH' });
  });
});
