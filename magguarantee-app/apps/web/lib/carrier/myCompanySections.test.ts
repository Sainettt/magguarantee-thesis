// docs/14 §27.12 (docs/42 §6.1 п. 10, P10, P12, stage 7) — «Moja firma»: the
// sections and rows in order, the existing labels, «Do uzupełnienia» in place
// of a marked value, placeholder e-mails as «—», the IBAN in groups of four,
// the register, the opiekun (or «—»), the fleet rows linking to their tabs —
// and nothing the page must not show.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { MyCarrierDto } from '@magguarantee/shared';

import { myCompanySections, type MyCompanyModel, type MyCompanyValue } from './myCompanySections';

const carrier = (over: Partial<MyCarrierDto> = {}): MyCarrierDto => ({
  company: 'Trans-Kowal Sp. z o.o.',
  name: 'Jan Kowal',
  nip: '5250001009',
  vatId: 'PL5250001009',
  companyAddress: 'ul. Długa 1, 00-001 Warszawa',
  registryKind: 'krs',
  registryCountry: null,
  registryDetails: null,
  contactPerson: 'Jan Kowal',
  phone: '+48 600 100 200',
  email: 'biuro@trans-kowal.pl',
  ordersEmail: 'zlecenia@trans-kowal.pl',
  accountEur: 'PL61109010140000071219812874',
  accountPln: '61 1090 1014 0000 0712 1981 2874',
  insuranceValue: 250000,
  fleet: { vehicles: 3, trailers: 2, drivers: 4 },
  pendingFields: [],
  pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
  opiekun: { name: 'Anna Nowak', email: 'anna.nowak@example.com' },
  ...over,
});

const section = (model: MyCompanyModel, key: string) => {
  const found = model.sections.find((s) => s.key === key);
  if (!found) throw new Error(key);
  return found;
};
const value = (model: MyCompanyModel, rowKey: string): MyCompanyValue => {
  for (const s of model.sections) {
    const row = s.rows.find((r) => r.key === rowKey);
    if (row) return row.value;
  }
  throw new Error(rowKey);
};

describe('«Moja firma» — sections and rows (§27.12)', () => {
  it('Firma · Kontakt · Finanse · Twój opiekun · Flota, rows in the §27.12 order', () => {
    const model = myCompanySections(carrier());
    expect(model.sections.map((s) => [s.key, s.titleKey])).toEqual([
      ['company', 'carrier.company.sections.company'],
      ['contact', 'carrier.company.sections.contact'],
      ['finance', 'carrier.company.sections.finance'],
      ['opiekun', 'carrier.opiekun.title'],
      ['fleet', 'carrier.company.sections.fleet'],
    ]);
    expect(model.sections.map((s) => s.rows.map((r) => r.key))).toEqual([
      ['company', 'nip', 'vatId', 'companyAddress', 'registry'],
      ['contactPerson', 'phone', 'email', 'ordersEmail'],
      ['accountEur', 'accountPln', 'insuranceValue'],
      ['opiekun'],
      ['vehicles', 'trailers', 'drivers'],
    ]);
  });

  it('the labels are the existing keys — no new field keys', () => {
    const labels = myCompanySections(carrier()).sections.flatMap((s) => s.rows.map((r) => r.labelKey));
    expect(labels).toEqual([
      'carriers.fields.company',
      'carriers.fields.nip',
      'carriers.fields.vatId',
      'carriers.fields.companyAddress',
      'carriers.documents.registry',
      'carriers.fields.contactPerson',
      'carriers.fields.phone',
      'carriers.fields.email',
      'carriers.fields.ordersEmail',
      'carriers.fields.accountEur',
      'carriers.fields.accountPln',
      'carriers.fields.insuranceValue',
      'carriers.fields.opiekun',
      'carrier.fleetTabs.vehicles',
      'carrier.fleetTabs.trailers',
      'carrier.fleetTabs.drivers',
    ]);
    type Messages = { [key: string]: string | Messages };
    const lookup = (messages: Messages, path: string): unknown =>
      path.split('.').reduce<unknown>(
        (node, key) => (node && typeof node === 'object' ? (node as Messages)[key] : undefined),
        messages,
      );
    for (const locale of ['pl', 'en']) {
      const messages = JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url)), 'utf8'),
      ) as Messages;
      for (const key of [...labels, ...myCompanySections(carrier()).sections.map((s) => s.titleKey)]) {
        expect(typeof lookup(messages, key), `${locale} ${key}`).toBe('string');
      }
    }
  });

  it('nothing the page must not show (P10, decision 7): no payment terms, login, permits, team', () => {
    const keys = myCompanySections(carrier()).sections.flatMap((s) => s.rows.map((r) => r.key));
    for (const hidden of [
      'paymentTerms',
      'login',
      'numberOfVehicle',
      'cabotageDe',
      'onboarding',
      'missingDocuments',
      'team',
      'planista',
    ]) {
      expect(keys).not.toContain(hidden);
    }
  });
});

describe('«Moja firma» — values', () => {
  it('Firma: `company ?? name`; NIP and VAT-ID mono', () => {
    expect(value(myCompanySections(carrier()), 'company')).toEqual({
      kind: 'text',
      text: 'Trans-Kowal Sp. z o.o.',
    });
    expect(value(myCompanySections(carrier({ company: null })), 'company')).toEqual({
      kind: 'text',
      text: 'Jan Kowal',
    });
    expect(value(myCompanySections(carrier({ company: null, name: null })), 'company')).toEqual({
      kind: 'text',
      text: null,
    });
    expect(value(myCompanySections(carrier()), 'nip')).toEqual({ kind: 'mono', text: '5250001009' });
    expect(value(myCompanySections(carrier({ vatId: null })), 'vatId')).toEqual({
      kind: 'mono',
      text: null,
    });
  });

  it('Konto EUR: IBAN in groups of four, mono; Konto PLN as stored', () => {
    const model = myCompanySections(carrier());
    expect(value(model, 'accountEur')).toEqual({
      kind: 'mono',
      text: 'PL61 1090 1014 0000 0712 1981 2874',
    });
    expect(value(model, 'accountPln')).toEqual({
      kind: 'mono',
      text: '61 1090 1014 0000 0712 1981 2874',
    });
    expect(value(myCompanySections(carrier({ accountEur: '' })), 'accountEur')).toEqual({
      kind: 'mono',
      text: null,
    });
  });

  it('insurance in euro; phone with a `tel:` link (only digits and the leading +)', () => {
    const model = myCompanySections(carrier());
    expect(value(model, 'insuranceValue')).toEqual({ kind: 'eur', amount: 250000 });
    expect(value(model, 'phone')).toEqual({
      kind: 'phone',
      text: '+48 600 100 200',
      href: 'tel:+48600100200',
    });
    expect(value(myCompanySections(carrier({ phone: 'brak' })), 'phone')).toEqual({
      kind: 'phone',
      text: 'brak',
      href: null,
    });
    expect(value(myCompanySections(carrier({ phone: '  ' })), 'phone')).toEqual({
      kind: 'phone',
      text: null,
      href: null,
    });
  });

  it('a placeholder e-mail without a mark is «—» (`displayEmail`)', () => {
    const model = myCompanySections(
      carrier({ email: 'brak+kowal@myfloat.invalid', ordersEmail: 'brak+kowal@myfloat.invalid' }),
    );
    expect(value(model, 'email')).toEqual({ kind: 'text', text: null });
    expect(value(model, 'ordersEmail')).toEqual({ kind: 'text', text: null });
  });

  it('the register: CEIDG / KRS by label, foreign with country and details, none → null', () => {
    expect(value(myCompanySections(carrier({ registryKind: 'ceidg' })), 'registry')).toEqual({
      kind: 'registry',
      registry: { kind: 'ceidg', labelKey: 'registryCeidg' },
    });
    expect(value(myCompanySections(carrier({ registryKind: 'krs' })), 'registry')).toEqual({
      kind: 'registry',
      registry: { kind: 'krs', labelKey: 'registryKrs' },
    });
    expect(
      value(
        myCompanySections(
          carrier({
            registryKind: 'foreign',
            registryCountry: 'DE',
            registryDetails: ' HRB 19445, Amtsgericht Frankfurt (Oder) ',
          }),
        ),
        'registry',
      ),
    ).toEqual({
      kind: 'registry',
      registry: {
        kind: 'foreign',
        country: 'DE',
        details: 'HRB 19445, Amtsgericht Frankfurt (Oder)',
      },
    });
    expect(
      value(
        myCompanySections(carrier({ registryKind: 'foreign', registryCountry: ' ', registryDetails: '' })),
        'registry',
      ),
    ).toEqual({ kind: 'registry', registry: { kind: 'foreign', country: null, details: null } });
    expect(value(myCompanySections(carrier({ registryKind: null })), 'registry')).toEqual({
      kind: 'registry',
      registry: null,
    });
  });
});

describe('«Moja firma» — «Do uzupełnienia» (the §19.10.1 exception)', () => {
  it('every pendable field in `pendingFields` shows the badge instead of its value', () => {
    const fields = [
      'email',
      'ordersEmail',
      'nip',
      'contactPerson',
      'phone',
      'accountEur',
      'companyAddress',
      'insuranceValue',
    ];
    const model = myCompanySections(
      carrier({ pendingFields: fields, email: 'brak+kowal@myfloat.invalid', insuranceValue: 0 }),
    );
    for (const key of fields) {
      expect(value(model, key), key).toEqual({ kind: 'pending' });
    }
    // The rest keep their values.
    expect(value(model, 'company')).toEqual({ kind: 'text', text: 'Trans-Kowal Sp. z o.o.' });
    expect(value(model, 'vatId')).toEqual({ kind: 'mono', text: 'PL5250001009' });
    expect(value(model, 'accountPln').kind).toBe('mono');
  });

  it('only the marked field: one mark, the neighbours untouched', () => {
    const model = myCompanySections(carrier({ pendingFields: ['phone'] }));
    expect(value(model, 'phone')).toEqual({ kind: 'pending' });
    expect(value(model, 'contactPerson')).toEqual({ kind: 'text', text: 'Jan Kowal' });
    expect(value(model, 'email')).toEqual({ kind: 'text', text: 'biuro@trans-kowal.pl' });
  });

  it('the notice above the sections — only with marks', () => {
    expect(myCompanySections(carrier()).pendingNotice).toBe(false);
    expect(myCompanySections(carrier({ pendingFields: ['nip'] })).pendingNotice).toBe(true);
    // Fleet marks alone are the rows' badges, not the company notice.
    expect(
      myCompanySections(carrier({ pendingFleet: { vehicles: 2, trailers: 0, drivers: 0 } }))
        .pendingNotice,
    ).toBe(false);
  });
});

describe('«Moja firma» — Twój opiekun and Flota', () => {
  it('the opiekun with the company of the mail subject; none → null (Y6)', () => {
    expect(value(myCompanySections(carrier()), 'opiekun')).toEqual({
      kind: 'opiekun',
      opiekun: { name: 'Anna Nowak', email: 'anna.nowak@example.com' },
      company: 'Trans-Kowal Sp. z o.o.',
    });
    expect(value(myCompanySections(carrier({ opiekun: null })), 'opiekun')).toEqual({
      kind: 'opiekun',
      opiekun: null,
      company: 'Trans-Kowal Sp. z o.o.',
    });
    expect(
      value(myCompanySections(carrier({ opiekun: { name: 'Anna', email: ' ' } })), 'opiekun'),
    ).toMatchObject({ opiekun: null });
  });

  it('fleet rows: counts, a link to each «Flota» tab, the marked records of that tab', () => {
    const model = myCompanySections(
      carrier({ pendingFleet: { vehicles: 1, trailers: 0, drivers: 2 } }),
    );
    expect(section(model, 'fleet').rows.map((r) => r.value)).toEqual([
      { kind: 'fleet', tab: 'vehicles', count: 3, href: '/carrier/fleet', pending: 1 },
      { kind: 'fleet', tab: 'trailers', count: 2, href: '/carrier/fleet?tab=trailers', pending: 0 },
      { kind: 'fleet', tab: 'drivers', count: 4, href: '/carrier/fleet?tab=drivers', pending: 2 },
    ]);
  });
});
