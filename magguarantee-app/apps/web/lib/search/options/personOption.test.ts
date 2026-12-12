// docs/14 §26.7 — the «Opiekun / Przełożony» option: name, else login; the
// login below a name; found by either; the order.

import { describe, expect, it } from 'vitest';

import { searchSelectOptionMatches } from '@/components/ui/searchSelectModel';

import { personOption, personOptions } from './personOption';

describe('personOption', () => {
  it('a name — the name, the login below', () => {
    expect(personOption({ id: 'u1', login: 'l.mazur', name: 'Łukasz Mazur' })).toEqual({
      value: 'u1',
      label: 'Łukasz Mazur',
      description: 'l.mazur',
    });
  });

  it('no name, or a blank one — the login alone', () => {
    for (const name of [null, '  ']) {
      expect(personOption({ id: 'u2', login: 'kasia', name })).toEqual({ value: 'u2', label: 'kasia' });
    }
  });

  it('found by the surname, the login, «lukasz» for «Łukasz»', () => {
    const option = personOption({ id: 'u1', login: 'l.mazur', name: 'Łukasz Mazur' });
    for (const query of ['mazur', 'lukasz', 'l.mazur', 'mazur lukasz']) {
      expect(searchSelectOptionMatches(option, query), query).toBe(true);
    }
    expect(searchSelectOptionMatches(option, 'nowak')).toBe(false);
  });

  it('personOptions keeps the order', () => {
    const options = personOptions([
      { id: 'b', login: 'zz', name: 'Zofia' },
      { id: 'a', login: 'aa', name: null },
    ]);
    expect(options.map((o) => o.value)).toEqual(['b', 'a']);
  });
});
