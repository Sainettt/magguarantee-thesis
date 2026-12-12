// docs/35 п. 13 — the tab id the api echoes as `origin`. The api accepts a
// uuid only, so the insecure-context fallback must still produce one.

import { describe, expect, it } from 'vitest';

import { createUuidV4, getTabId } from './tabId';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('createUuidV4', () => {
  it('uses crypto.randomUUID when the context has it', () => {
    expect(
      createUuidV4({
        randomUUID: () => '11111111-2222-4333-8444-555555555555',
        getRandomValues: () => {
          throw new Error('not expected');
        },
      }),
    ).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('falls back to getRandomValues outside a secure context (no randomUUID)', () => {
    const allOnes = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) array.fill(0xff);
      return array;
    };
    const allZeros = <T extends ArrayBufferView | null>(array: T): T => array;
    expect(createUuidV4({ getRandomValues: allOnes })).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(createUuidV4({ getRandomValues: allZeros })).toBe('00000000-0000-4000-8000-000000000000');
    const varied = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) array.forEach((_, i) => (array[i] = (i * 37 + 11) & 0xff));
      return array;
    };
    expect(createUuidV4({ getRandomValues: varied })).toMatch(UUID_V4);
  });
});

describe('getTabId', () => {
  it('is one uuid for the whole realm', () => {
    const id = getTabId();
    expect(id).toMatch(UUID_V4);
    expect(getTabId()).toBe(id);
  });
});
