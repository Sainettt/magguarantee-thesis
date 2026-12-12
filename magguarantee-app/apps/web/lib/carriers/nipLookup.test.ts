// NIP lookup → carrier-form autofill: which NIP is looked up, what the
// registry answer writes, and how the source line reads (docs/14 § Field
// validation badge, rules of 2026-11-09).

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ViesLookupResponse,
  WhiteListSearchResponse,
} from '@magguarantee/shared';

import {
  fieldProvenance,
  formatRegistryDate,
  LOOKUP_TIMED_OUT,
  lookupNipOf,
  nipKeyOf,
  planNipAutofill,
  todayRegistryDate,
  withTimeout,
  type NipAutofillValues,
  type NipRegistry,
  type PlanNipAutofillInput,
} from './nipLookup';

const TODAY = '09.11.2026';
const EMPTY: NipAutofillValues = { company: '', companyAddress: '', accountEur: '' };
const ACC_1 = '11114020040000300201355387';
const ACC_2 = '22224020040000300201355387';

function wl(over: Partial<WhiteListSearchResponse> = {}): WhiteListSearchResponse {
  return {
    found: true,
    nip: '5260250995',
    name: 'TRANS-POL SP. Z O.O.',
    address: 'UL. DŁUGA 1,  00-001 WARSZAWA',
    accountNumbers: [ACC_1],
    statusVat: 'Czynny',
    requestId: 'abc',
    requestDateTime: '08-11-2026 10:15:00',
    cachedAt: null,
    ...over,
  };
}

function vies(over: Partial<ViesLookupResponse> = {}): ViesLookupResponse {
  return {
    countryCode: 'PL',
    vatNumber: '5260250995',
    valid: true,
    name: 'VIES NAME',
    address: 'VIES STREET 2\n00-002 KRAKÓW',
    requestDate: '2026-11-07',
    cachedAt: null,
    ...over,
  };
}

function plan(over: Partial<PlanNipAutofillInput>) {
  return planNipAutofill({
    whitelist: null,
    vies: null,
    current: EMPTY,
    previous: {},
    mode: 'replace',
    today: TODAY,
    ...over,
  });
}

describe('lookupNipOf / nipKeyOf', () => {
  it('accepts a 10-digit NIP with spaces, hyphens or a PL prefix', () => {
    expect(lookupNipOf('526-025-09-95')).toBe('5260250995');
    expect(lookupNipOf(' 526 025 09 95 ')).toBe('5260250995');
    expect(lookupNipOf('PL5260250995')).toBe('5260250995');
    expect(lookupNipOf('pl 5260250995')).toBe('5260250995');
  });

  it('refuses incomplete, too long and foreign values', () => {
    expect(lookupNipOf('526025099')).toBeNull();
    expect(lookupNipOf('52602509951')).toBeNull();
    expect(lookupNipOf('DE123456789')).toBeNull();
    expect(lookupNipOf('')).toBeNull();
    expect(lookupNipOf(undefined)).toBeNull();
  });

  it('keys a Polish NIP by its digits and anything else by the cleaned text', () => {
    expect(nipKeyOf('PL 526-025-09-95')).toBe('5260250995');
    expect(nipKeyOf('DE 123 456 789')).toBe('DE123456789');
    expect(nipKeyOf('')).toBe('');
  });
});

describe('formatRegistryDate / todayRegistryDate', () => {
  it('reads the MF and the VIES date formats', () => {
    expect(formatRegistryDate('08-11-2026 10:15:00')).toBe('08.11.2026');
    expect(formatRegistryDate('2026-11-07')).toBe('07.11.2026');
    expect(formatRegistryDate('2026-11-07T10:00:00+01:00')).toBe('07.11.2026');
  });

  it('returns null for missing or unknown formats', () => {
    expect(formatRegistryDate(null)).toBeNull();
    expect(formatRegistryDate('wczoraj')).toBeNull();
  });

  it('formats today as dd.mm.rrrr', () => {
    expect(todayRegistryDate(new Date(2026, 0, 5))).toBe('05.01.2026');
  });
});

describe('withTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('passes a fast answer through', async () => {
    await expect(withTimeout(Promise.resolve(7), 100)).resolves.toBe(7);
  });

  it('gives up with LOOKUP_TIMED_OUT after the limit', async () => {
    vi.useFakeTimers();
    const slow = new Promise<number>(() => undefined);
    const raced = withTimeout(slow, 6_000);
    vi.advanceTimersByTime(6_000);
    await expect(raced).resolves.toBe(LOOKUP_TIMED_OUT);
  });

  it('passes a rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('x')), 100)).rejects.toThrow('x');
  });
});

describe('planNipAutofill — Biała Lista MF', () => {
  it('fills an empty form, single-lines the address, tags MF with its date', () => {
    const p = plan({ whitelist: wl() });
    expect(p.writes).toEqual({
      company: 'TRANS-POL SP. Z O.O.',
      companyAddress: 'UL. DŁUGA 1, 00-001 WARSZAWA',
      accountEur: ACC_1,
    });
    expect(p.registry.company).toEqual({
      value: 'TRANS-POL SP. Z O.O.',
      source: 'whitelist',
      asOf: '08.11.2026',
    });
    expect(p.registry.accountEur?.source).toBe('whitelist');
    expect(p.accountChoices).toEqual([]);
  });

  it('replaces hand-typed company and address on a new NIP (registry wins)', () => {
    const p = plan({
      whitelist: wl(),
      current: { company: 'Moja firma', companyAddress: 'gdzieś', accountEur: '' },
    });
    expect(p.writes.company).toBe('TRANS-POL SP. Z O.O.');
    expect(p.writes.companyAddress).toBe('UL. DŁUGA 1, 00-001 WARSZAWA');
  });

  it('never overwrites a hand-typed account that is not on the MF list', () => {
    const p = plan({
      whitelist: wl(),
      current: { ...EMPTY, accountEur: '99990000000000000000000000' },
    });
    expect(p.writes.accountEur).toBeUndefined();
    expect(p.registry.accountEur).toBeUndefined();
  });

  it('tags a hand-typed account that IS on the MF list as registry data', () => {
    const p = plan({
      whitelist: wl({ accountNumbers: [ACC_1, ACC_2] }),
      current: { ...EMPTY, accountEur: `PL ${ACC_2}` },
    });
    expect(p.writes.accountEur).toBeUndefined();
    expect(p.registry.accountEur?.value).toBe(`PL ${ACC_2}`);
    expect(p.accountChoices).toEqual([]);
  });

  it('offers the picker for two or more accounts instead of guessing', () => {
    const p = plan({ whitelist: wl({ accountNumbers: [ACC_1, ACC_2] }) });
    expect(p.writes.accountEur).toBeUndefined();
    expect(p.accountChoices).toEqual([ACC_1, ACC_2]);
    expect(p.registry.accountEur).toBeUndefined();
  });

  it('falls back to today when MF sends no date', () => {
    const p = plan({ whitelist: wl({ requestDateTime: null }) });
    expect(p.registry.company?.asOf).toBe(TODAY);
  });

  it('ignores VIES entirely when MF has the record', () => {
    const p = plan({ whitelist: wl({ address: null }), vies: vies() });
    expect(p.registry.companyAddress).toBeUndefined();
    expect(p.writes.companyAddress).toBeUndefined();
  });
});

describe('planNipAutofill — NIP A → NIP B (stale data)', () => {
  const previous: NipRegistry = {
    company: { value: 'FIRMA A', source: 'whitelist', asOf: TODAY },
    companyAddress: { value: 'ADRES A', source: 'whitelist', asOf: TODAY },
    accountEur: { value: ACC_1, source: 'whitelist', asOf: TODAY },
  };
  const filledByA: NipAutofillValues = {
    company: 'FIRMA A',
    companyAddress: 'ADRES A',
    accountEur: ACC_1,
  };

  it("replaces every field A's lookup wrote with B's data", () => {
    const p = plan({
      whitelist: wl({ name: 'FIRMA B', address: 'ADRES B', accountNumbers: [ACC_2] }),
      current: filledByA,
      previous,
    });
    expect(p.writes).toEqual({
      company: 'FIRMA B',
      companyAddress: 'ADRES B',
      accountEur: ACC_2,
    });
  });

  it("clears A's untouched data when B has no registry record", () => {
    const p = plan({
      whitelist: wl({ found: false, name: null, address: null, accountNumbers: [] }),
      current: filledByA,
      previous,
    });
    expect(p.writes).toEqual({ company: '', companyAddress: '', accountEur: '' });
    expect(p.registry).toEqual({});
  });

  it("clears A's data when both registries are down", () => {
    const p = plan({ current: filledByA, previous });
    expect(p.writes).toEqual({ company: '', companyAddress: '', accountEur: '' });
  });

  it('keeps what the user changed by hand after A when B has no record', () => {
    const p = plan({
      current: { company: 'FIRMA A (poprawiona)', companyAddress: 'ADRES A', accountEur: '1234' },
      previous,
    });
    expect(p.writes).toEqual({ companyAddress: '' });
  });

  it("drops A's account and offers B's accounts in the picker", () => {
    const p = plan({
      whitelist: wl({ name: 'FIRMA B', accountNumbers: [ACC_2, '33334020040000300201355387'] }),
      current: filledByA,
      previous,
    });
    expect(p.writes.accountEur).toBe('');
    expect(p.accountChoices).toHaveLength(2);
  });

  it('recognises A data despite whitespace differences', () => {
    const p = plan({
      current: { ...filledByA, companyAddress: '  ADRES  A ' },
      previous,
    });
    expect(p.writes.companyAddress).toBe('');
  });
});

describe('planNipAutofill — VIES fallback', () => {
  it('fills from VIES when MF does not know the NIP, tagged VIES', () => {
    const p = plan({ whitelist: wl({ found: false }), vies: vies() });
    expect(p.writes.company).toBe('VIES NAME');
    expect(p.writes.companyAddress).toBe('VIES STREET 2 00-002 KRAKÓW');
    expect(p.registry.company).toEqual({ value: 'VIES NAME', source: 'vies', asOf: '07.11.2026' });
    expect(p.writes.accountEur).toBeUndefined();
  });

  it('fills from VIES when MF is down', () => {
    const p = plan({ whitelist: null, vies: vies() });
    expect(p.registry.company?.source).toBe('vies');
  });

  it("does not write VIES '---' placeholders", () => {
    const p = plan({ vies: vies({ name: '---', address: '---' }) });
    expect(p.writes).toEqual({});
    expect(p.registry).toEqual({});
  });

  it('writes nothing from an invalid VIES answer', () => {
    const p = plan({ vies: vies({ valid: false }) });
    expect(p.writes).toEqual({});
  });
});

describe('planNipAutofill — restore mode (reopened draft)', () => {
  it('keeps every value the draft already has', () => {
    const p = plan({
      mode: 'restore',
      whitelist: wl(),
      current: { company: 'Poprawiona nazwa', companyAddress: '', accountEur: '' },
    });
    expect(p.writes).toEqual({
      companyAddress: 'UL. DŁUGA 1, 00-001 WARSZAWA',
      accountEur: ACC_1,
    });
    expect(p.registry.company?.value).toBe('TRANS-POL SP. Z O.O.');
  });

  it('brings the account picker back for an empty account', () => {
    const p = plan({
      mode: 'restore',
      whitelist: wl({ accountNumbers: [ACC_1, ACC_2] }),
      current: { company: 'TRANS-POL SP. Z O.O.', companyAddress: 'x', accountEur: '' },
    });
    expect(p.accountChoices).toEqual([ACC_1, ACC_2]);
  });
});

describe('fieldProvenance', () => {
  const reg = { value: 'TRANS-POL', source: 'whitelist' as const, asOf: TODAY };

  it('is registry while the value matches the registry', () => {
    expect(fieldProvenance('company', ' TRANS-POL ', reg)).toBe('registry');
  });

  it('is edited once the value differs', () => {
    expect(fieldProvenance('company', 'TRANS-POL 2', reg)).toBe('edited');
  });

  it('is null without registry data or with an empty field', () => {
    expect(fieldProvenance('company', 'X', undefined)).toBeNull();
    expect(fieldProvenance('company', '', reg)).toBeNull();
  });

  it('compares accounts without spaces and the PL prefix', () => {
    const acc = { value: ACC_1, source: 'whitelist' as const, asOf: TODAY };
    expect(fieldProvenance('accountEur', `PL ${ACC_1.slice(0, 2)} ${ACC_1.slice(2)}`, acc)).toBe(
      'registry',
    );
  });
});
