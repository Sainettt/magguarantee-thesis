// docs/38 — the staff trailer form and the carrier-owned mats.

import { describe, expect, it } from 'vitest';

import { matsFormSeed, trailerBodyForViewer } from './carrierOwnedMats';

describe('matsFormSeed', () => {
  it('without the right (opiekun) — nothing seeded, whatever is stored', () => {
    expect(matsFormSeed({ mats: true, matsCount: 2 }, false)).toEqual({
      mats: undefined,
      matsCount: undefined,
    });
    expect(matsFormSeed({ mats: false, matsCount: null }, false)).toEqual({
      mats: undefined,
      matsCount: undefined,
    });
  });

  it('with the right (admin) — the stored answer', () => {
    expect(matsFormSeed({ mats: true, matsCount: 4 }, true)).toEqual({ mats: true, matsCount: 4 });
    expect(matsFormSeed({ mats: false, matsCount: null }, true)).toEqual({
      mats: false,
      matsCount: undefined,
    });
  });

  it('«not filled» (null) stays undefined — never «Nie»', () => {
    expect(matsFormSeed({ mats: null, matsCount: null }, true)).toEqual({
      mats: undefined,
      matsCount: undefined,
    });
  });
});

describe('trailerBodyForViewer', () => {
  const body = { plateNumber: 'NA 1', mats: false, matsCount: 3, belts: true, beltsCount: 3 };

  it('without the right — no mat keys reach the api (else 403 on every save)', () => {
    expect(trailerBodyForViewer(body, false)).toEqual({
      plateNumber: 'NA 1',
      belts: true,
      beltsCount: 3,
    });
  });

  it('with the right — the body as is (a copy)', () => {
    const out = trailerBodyForViewer(body, true);
    expect(out).toEqual(body);
    expect(out).not.toBe(body);
  });
});
