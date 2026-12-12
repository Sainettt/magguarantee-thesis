import { describe, expect, it } from 'vitest';

import { telHref } from './telHref';

describe('telHref', () => {
  it('keeps the digits and a leading +', () => {
    expect(telHref('+48 600 100 200')).toBe('tel:+48600100200');
    expect(telHref('600-100-200')).toBe('tel:600100200');
    expect(telHref('(22) 123 45 67')).toBe('tel:221234567');
    expect(telHref('  +380 (44) 123-45-67 ')).toBe('tel:+380441234567');
  });

  it('a + inside the number is not a prefix', () => {
    expect(telHref('48+600')).toBe('tel:48600');
  });

  it('nothing dialable → no link', () => {
    expect(telHref(null)).toBeNull();
    expect(telHref(undefined)).toBeNull();
    expect(telHref('')).toBeNull();
    expect(telHref(' — ')).toBeNull();
    expect(telHref('+')).toBeNull();
  });
});
