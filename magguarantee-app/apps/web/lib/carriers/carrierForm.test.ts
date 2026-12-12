// docs/14 §19.12.9 W15 — «Hasło tymczasowe» of the carrier create, in BOTH
// modes: the input holds `''` until typed into, and that is «not given» (the
// api generates the password — `CreateCarrierObjectSchema.password` is
// optional); a typed value keeps the shared rule (10–128 characters). Before
// the fix the strict create refused `''` with «min. 10» although the hint
// promised a generated password.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CARRIER_REGISTRY_DETAILS_REQUIRED,
  CARRIER_REGISTRY_KINDS,
  CreateCarrierFillModeSchema,
  CreateCarrierSchema,
  UpdateCarrierSchema,
} from '@magguarantee/shared';
import type { FieldValues, Resolver } from 'react-hook-form';
import type { ZodTypeAny } from 'zod';
import { describe, expect, it } from 'vitest';

import { carrierFillModeFormSchema, fillModePreviewKeys } from '@/lib/forms/fillMode';

import {
  carrierCreateFormSchema,
  carrierEditFormSchema,
  registryDetailsFormIssues,
  registryDetailsWire,
  withRegistryDetailsCheck,
  withRegistryDetailsWire,
} from './carrierForm';

const UUID = '11111111-1111-4111-8111-111111111111';

/** A strict-valid carrier create as the form holds it (form-only keys included). */
const STRICT_FORM: Record<string, unknown> = {
  login: 'trans-pol',
  email: 'biuro@trans-pol.pl',
  name: 'Trans-Pol',
  company: '',
  password: '',
  nip: '5250001009',
  vatId: '',
  contactPerson: 'Jan Nowak',
  phone: '+48 600 000 000',
  ordersEmail: 'zlecenia@trans-pol.pl',
  accountEur: 'PL61109010140000071219812874',
  accountPln: '',
  paymentTerms: 30,
  insuranceValue: 300_000,
  registryKind: 'ceidg',
  cabotageDe: false,
  insuranceExpiresAt: '2027-03-31',
  cabotageDeExpiresAt: '',
  companyAddress: 'ul. Prosta 1, 00-001 Warszawa',
  opiekunId: UUID,
  _vatCountry: 'PL',
  _vatNumber: '',
};

/** The fill-mode minimum: login, name, opiekun. */
const FILL_FORM: Record<string, unknown> = {
  ...STRICT_FORM,
  email: '',
  nip: '',
  contactPerson: '',
  phone: '',
  ordersEmail: '',
  accountEur: '',
  insuranceValue: undefined,
  registryKind: '',
  insuranceExpiresAt: '',
  companyAddress: '',
};

function result(
  schema: ZodTypeAny,
  values: Record<string, unknown>,
): { data: Record<string, unknown>; keys: string[] } {
  const r = schema.safeParse(values);
  return r.success
    ? { data: r.data as Record<string, unknown>, keys: [] }
    : { data: {}, keys: r.error.issues.map((i) => String(i.path[0])) };
}

describe.each([
  ['strict create', carrierCreateFormSchema, STRICT_FORM],
  ['data-fill mode', carrierFillModeFormSchema, FILL_FORM],
] as const)('«Hasło tymczasowe» — %s', (_name, schema, form) => {
  it('left empty → saved, and not sent (the api generates one)', () => {
    for (const password of ['', undefined]) {
      const r = result(schema, { ...form, password });
      expect(r.keys).toEqual([]);
      expect(r.data.password).toBeUndefined();
    }
  });

  it('a typed value keeps the shared rule — at least 10, at most 128 characters', () => {
    expect(result(schema, { ...form, password: 'short' }).keys).toEqual(['password']);
    expect(result(schema, { ...form, password: 'x'.repeat(129) }).keys).toEqual(['password']);
    const ok = result(schema, { ...form, password: 'Haslo12345' });
    expect(ok.keys).toEqual([]);
    expect(ok.data.password).toBe('Haslo12345');
  });
});

describe('the api agrees: no password part is a valid create', () => {
  const body = (form: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) {
      if (['_vatCountry', '_vatNumber'].includes(k)) continue;
      if (v === '' || v === undefined || v === null) continue;
      out[k] = v;
    }
    return out;
  };

  it('strict and relaxed create schemas take the body without `password`', () => {
    expect(CreateCarrierSchema.safeParse(body(STRICT_FORM)).success).toBe(true);
    expect(CreateCarrierFillModeSchema.safeParse(body(FILL_FORM)).success).toBe(true);
  });

  it('the password is no mark and never in the footer count', () => {
    expect(fillModePreviewKeys('carrier', FILL_FORM)).not.toContain('password');
    expect(fillModePreviewKeys('carrier', { ...FILL_FORM, password: 'Haslo12345' })).toEqual(
      fillModePreviewKeys('carrier', FILL_FORM),
    );
  });
});

describe('the field', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../../app/(employee)/employee/carriers/CarrierFormDialog.tsx', import.meta.url)),
    'utf8',
  );

  it('no `*` (optional in both modes), the hint from next-intl — no hard-coded English', () => {
    expect(src).toMatch(
      /<FormField\s+label=\{t\('fields\.password'\)\}\s+description=\{t\('fields\.passwordHint'\)\}\s+error=\{errMsg\('password'\)\}/,
    );
    expect(src).not.toContain('Leave empty to auto-generate');
  });

  it('the hint exists in both bundles and promises only what is checked', () => {
    for (const locale of ['pl', 'en'] as const) {
      const messages = JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
      ) as { carriers: { fields: Record<string, string> } };
      const hint = messages.carriers.fields.passwordHint;
      expect(hint).toContain('10');
      expect(hint).not.toMatch(/litera|cyfra|letter|digit/);
    }
  });
});

// ─── «Rejestr zagraniczny» (docs/40, docs/14 §19.18.2) ───────────────────────

const DE = { registryCountry: 'DE', registryDetails: 'HRB 19445, Amtsgericht Frankfurt (Oder)' };

/** The body the dialog sends: `cleanForm` (blank / form-only keys out) + the wire rule. */
function submitBody(values: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (['_vatCountry', '_vatNumber'].includes(k)) continue;
    if (v === '' || v === undefined || v === null) continue;
    cleaned[k] = v;
  }
  return withRegistryDetailsWire(cleaned);
}

describe('the foreign register — what the form sends', () => {
  it('the country and the line go ONLY with «Zagraniczny» (kept in the form otherwise)', () => {
    for (const kind of CARRIER_REGISTRY_KINDS) {
      const body = submitBody({ ...STRICT_FORM, registryKind: kind, ...DE });
      if (kind === 'foreign') {
        expect(body).toMatchObject(DE);
      } else {
        expect(body, kind).not.toHaveProperty('registryCountry');
        expect(body, kind).not.toHaveProperty('registryDetails');
      }
      expect(body.registryKind).toBe(kind);
    }
    // No kind (data-fill mode / an old carrier) — neither.
    const none = submitBody({ ...FILL_FORM, ...DE });
    expect(none).not.toHaveProperty('registryCountry');
    expect(none).not.toHaveProperty('registryDetails');
  });

  it('the line is trimmed; blanks are not sent', () => {
    expect(registryDetailsWire({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: '  HRB 1  ' }))
      .toEqual({ registryCountry: 'DE', registryDetails: 'HRB 1' });
    expect(registryDetailsWire({ registryKind: 'foreign', registryCountry: '', registryDetails: '   ' })).toEqual({});
    expect(registryDetailsWire({ registryKind: 'krs', ...DE })).toEqual({});
  });

  it('the api agrees: every kind\'s body passes the strict create (no NOT_ALLOWED)', () => {
    for (const kind of CARRIER_REGISTRY_KINDS) {
      const body = submitBody({ ...STRICT_FORM, registryKind: kind, ...DE });
      expect(CreateCarrierSchema.safeParse(body).success, kind).toBe(true);
    }
  });

  it('the api agrees in the data-fill mode and on PATCH', () => {
    expect(CreateCarrierFillModeSchema.safeParse(submitBody({ ...FILL_FORM, registryKind: 'foreign', ...DE })).success).toBe(true);
    expect(CreateCarrierFillModeSchema.safeParse(submitBody({ ...FILL_FORM, ...DE })).success).toBe(true);
    // Leaving foreign on edit: no key — the api clears the columns.
    const patch = submitBody({ name: 'X', registryKind: 'ceidg', ...DE });
    expect(UpdateCarrierSchema.safeParse(patch).success).toBe(true);
    expect(patch).toEqual({ name: 'X', registryKind: 'ceidg' });
  });
});

describe('the foreign register — the form check (strict, data-fill mode, edit)', () => {
  const pathsOf = (schema: ZodTypeAny, values: Record<string, unknown>) => {
    const r = schema.safeParse(values);
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
  };

  describe.each([
    ['strict create', carrierCreateFormSchema, STRICT_FORM],
    ['data-fill mode', carrierFillModeFormSchema, FILL_FORM],
    ['edit', carrierEditFormSchema, { name: 'Trans-Pol' }],
  ] as const)('%s', (_name, schema, form) => {
    it('«Zagraniczny» without the country and the line → both fields, as REQUIRED', () => {
      const r = schema.safeParse({ ...form, registryKind: 'foreign', registryCountry: '', registryDetails: '  ' });
      expect(r.success).toBe(false);
      const issues = r.success ? [] : r.error.issues.filter((i) => String(i.path[0]).startsWith('registry'));
      expect(issues.map((i) => i.path.join('.'))).toEqual(['registryCountry', 'registryDetails']);
      for (const issue of issues) {
        expect('params' in issue ? issue.params : undefined).toEqual({ code: CARRIER_REGISTRY_DETAILS_REQUIRED });
      }
    });

    it('«Zagraniczny» with both → valid', () => {
      expect(pathsOf(schema, { ...form, registryKind: 'foreign', ...DE })).toEqual([]);
    });

    it('another kind: whatever the hidden fields hold is not checked', () => {
      for (const kind of ['ceidg', 'krs'] as const) {
        expect(pathsOf(schema, { ...form, registryKind: kind, registryCountry: 'PL', registryDetails: '   ' })).toEqual([]);
      }
    });

    it('the line over 200 → too_big on the line; PL → the country', () => {
      const long = { ...form, registryKind: 'foreign', registryCountry: 'DE', registryDetails: 'x'.repeat(201) };
      const r = schema.safeParse(long);
      expect(r.success).toBe(false);
      expect(r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.code])).toContainEqual([
        'registryDetails',
        'too_big',
      ]);
      expect(pathsOf(schema, { ...form, registryKind: 'foreign', ...DE, registryCountry: 'PL' })).toEqual([
        'registryCountry',
      ]);
    });
  });

  it('the pure check names the fields and why', () => {
    expect(registryDetailsFormIssues({ registryKind: 'foreign' })).toEqual({
      registryCountry: 'required',
      registryDetails: 'required',
    });
    expect(registryDetailsFormIssues({ registryKind: 'foreign', registryCountry: 'pl', registryDetails: 'x'.repeat(201) }))
      .toEqual({ registryCountry: 'invalid', registryDetails: 'tooLong' });
    expect(registryDetailsFormIssues({ registryKind: 'krs' })).toEqual({});
    expect(registryDetailsFormIssues({ registryKind: '' })).toEqual({});
  });

  it('the resolver shows them even while Zod skips the refine (a field of the wrong type)', async () => {
    // `insuranceValue: undefined` is a type error — Zod aborts before the refine.
    const values = { ...STRICT_FORM, insuranceValue: undefined, registryKind: 'foreign', registryCountry: '', registryDetails: '' };
    expect(pathsOf(carrierCreateFormSchema, values)).not.toContain('registryCountry');

    const base: Resolver<FieldValues> = async (v) => {
      const r = carrierCreateFormSchema.safeParse(v);
      if (r.success) return { values: r.data, errors: {} };
      const errors: Record<string, { type: string }> = {};
      for (const issue of r.error.issues) errors[String(issue.path[0])] ??= { type: issue.code };
      return { values: {}, errors };
    };
    const result = await withRegistryDetailsCheck(base)(values, undefined, {
      fields: {},
      shouldUseNativeValidation: false,
    });
    expect(Object.keys(result.errors)).toEqual(
      expect.arrayContaining(['insuranceValue', 'registryCountry', 'registryDetails']),
    );
    expect(result.errors.registryDetails?.type).toBe('custom');

    // Nothing to add → the base result as it is.
    const ok = await withRegistryDetailsCheck(base)({ ...STRICT_FORM }, undefined, {
      fields: {},
      shouldUseNativeValidation: false,
    });
    expect(ok.errors).toEqual({});
  });
});
