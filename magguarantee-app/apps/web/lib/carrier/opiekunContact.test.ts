// docs/14 §27.13 (docs/42 stages 5 and 7) — «Napisz e-mail» goes to the
// carrier's real opiekun with the subject «MAGGuarantee — {firma}»; the card's
// name falls back to the e-mail for an opiekun without a name; the contact of
// `useMyOpiekun()` is `null` whenever there is nothing to show (decision Y6).

import { describe, expect, it } from 'vitest';

import {
  opiekunContactOf,
  opiekunDisplayName,
  opiekunLinkTitle,
  opiekunMailtoHref,
} from './opiekunContact';

describe('opiekunContact', () => {
  it('mailto with an encoded subject', () => {
    expect(opiekunMailtoHref('anna.nowak@example.com', 'MAGGuarantee — Trans-Kowal Sp. z o.o.')).toBe(
      'mailto:anna.nowak@example.com?subject=MAGGuarantee%20%E2%80%94%20Trans-Kowal%20Sp.%20z%20o.o.',
    );
  });

  it('without a subject — the bare address (trimmed)', () => {
    expect(opiekunMailtoHref(' anna.nowak@example.com ')).toBe('mailto:anna.nowak@example.com');
    expect(opiekunMailtoHref('anna.nowak@example.com', '')).toBe('mailto:anna.nowak@example.com');
  });

  it('the name, or the e-mail for an opiekun without one', () => {
    expect(opiekunDisplayName({ name: 'Anna Nowak', email: 'a@example.com' })).toBe('Anna Nowak');
    expect(opiekunDisplayName({ name: null, email: 'a@example.com' })).toBe('a@example.com');
    expect(opiekunDisplayName({ name: '  ', email: 'a@example.com' })).toBe('a@example.com');
  });

  it('the contact: opiekun, trimmed, with the company of the subject', () => {
    expect(
      opiekunContactOf({
        company: ' Trans-Kowal Sp. z o.o. ',
        name: 'kowal',
        opiekun: { name: ' Anna Nowak ', email: ' anna.nowak@example.com ' },
      }),
    ).toEqual({ name: 'Anna Nowak', email: 'anna.nowak@example.com', company: 'Trans-Kowal Sp. z o.o.' });
  });

  it('the contact: `company ?? name` for the subject, empty without either', () => {
    const opiekun = { name: null, email: 'a@example.com' };
    expect(opiekunContactOf({ company: null, name: 'Jan Kowal', opiekun })?.company).toBe('Jan Kowal');
    expect(opiekunContactOf({ company: '  ', name: 'Jan Kowal', opiekun })?.company).toBe('Jan Kowal');
    expect(opiekunContactOf({ company: null, name: null, opiekun })?.company).toBe('');
    expect(opiekunContactOf({ company: null, name: null, opiekun })?.name).toBeNull();
  });

  it('no contact: not loaded, no opiekun (Y6), no address — never a fallback box', () => {
    expect(opiekunContactOf(undefined)).toBeNull();
    expect(opiekunContactOf(null)).toBeNull();
    expect(opiekunContactOf({ company: 'X', name: null, opiekun: null })).toBeNull();
    expect(
      opiekunContactOf({ company: 'X', name: null, opiekun: { name: 'Anna', email: '   ' } }),
    ).toBeNull();
  });

  it('the link title: «{imię} · {e-mail}», the e-mail alone without a name', () => {
    expect(opiekunLinkTitle({ name: 'Anna Nowak', email: 'a@example.com' })).toBe(
      'Anna Nowak · a@example.com',
    );
    expect(opiekunLinkTitle({ name: null, email: 'a@example.com' })).toBe('a@example.com');
    expect(opiekunLinkTitle({ name: ' ', email: 'a@example.com' })).toBe('a@example.com');
  });
});
