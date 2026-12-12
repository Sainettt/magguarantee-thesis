import { describe, expect, it } from 'vitest';

import { displayEmail, emailFormSeed } from './email';

describe('displayEmail', () => {
  it('shows a real address as is', () => {
    expect(displayEmail('jan@firma.pl')).toBe('jan@firma.pl');
  });
  it('hides the import placeholder (any case, surrounding blanks)', () => {
    expect(displayEmail('brak+abc@myfloat.invalid')).toBeNull();
    expect(displayEmail(' BRAK+ABC@myfloat.INVALID ')).toBeNull();
  });
  it('null for blank / missing', () => {
    expect(displayEmail('')).toBeNull();
    expect(displayEmail('  ')).toBeNull();
    expect(displayEmail(null)).toBeNull();
    expect(displayEmail(undefined)).toBeNull();
  });
  it('the real company domain is not a placeholder', () => {
    expect(displayEmail('biuro@example.com')).toBe('biuro@example.com');
  });
});

describe('emailFormSeed', () => {
  it('seeds a placeholder as an empty input', () => {
    expect(emailFormSeed('brak+x@myfloat.invalid')).toBe('');
    expect(emailFormSeed(null)).toBe('');
    expect(emailFormSeed('a@b.pl')).toBe('a@b.pl');
  });
});
