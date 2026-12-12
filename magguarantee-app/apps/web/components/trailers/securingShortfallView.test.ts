// Pasy / maty / belki below 3 — what the form, the cards and the rows show
// (docs/37 §5.3, docs/14 §13.4.1). The rule itself is tested in shared
// (trailer-securing.test.ts).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  securingBadgeModel,
  securingCountProblem,
  securingFormHint,
  securingValueShortfall,
} from './securingShortfallView';

describe('securingBadgeModel — the row / card badge', () => {
  it('lists the ticked items below 3, target 3', () => {
    expect(
      securingBadgeModel({ belts: true, beltsCount: 2, mats: false, matsCount: null, beams: true, beamsCount: 1 }),
    ).toEqual({
      target: 3,
      items: [
        { item: 'belts', count: 2, missing: 1 },
        { item: 'beams', count: 1, missing: 2 },
      ],
    });
  });

  it('no badge for a full, an unticked or an unknown trailer', () => {
    expect(securingBadgeModel({ beams: true, beamsCount: 3, belts: true, beltsCount: 12 })).toBeNull();
    expect(securingBadgeModel({ beams: false, beamsCount: 2 })).toBeNull();
    expect(securingBadgeModel({ beams: true, beamsCount: null })).toBeNull();
    expect(securingBadgeModel({})).toBeNull();
  });
});

describe('securingValueShortfall — the card value', () => {
  it.each([
    [true, 2, { missing: 1, target: 3 }],
    [true, 1, { missing: 2, target: 3 }],
    [true, 3, null],
    [false, 1, null],
    [null, null, null],
    [true, null, null],
  ])('flag %p, count %p → %j', (flag, count, expected) => {
    expect(securingValueShortfall(flag, count)).toEqual(expected);
  });
});

describe('securingCountProblem — the localized error under a ticked count', () => {
  it.each([undefined, null, '', Number.NaN])('%p → required', (v) => {
    expect(securingCountProblem(v)).toBe('required');
  });

  it.each([0, -1])('%p → min', (v) => {
    expect(securingCountProblem(v)).toBe('min');
  });

  it.each([1, 2, 3, 1.5])('%p → null (no securing message of its own)', (v) => {
    expect(securingCountProblem(v)).toBeNull();
  });
});

describe('securingFormHint — the red hint under the input', () => {
  it('1 or 2 → missing to 3', () => {
    expect(securingFormHint(1)).toEqual({ missing: 2, target: 3 });
    expect(securingFormHint(2)).toEqual({ missing: 1, target: 3 });
  });

  it.each([undefined, null, '', 0, -1, 1.5, Number.NaN, 3, 7])('%p → none', (v) => {
    expect(securingFormHint(v)).toBeNull();
  });
});

describe('messages — trailers.securing in pl and en', () => {
  const KEYS = [
    'short.belts',
    'short.mats',
    'short.beams',
    'badgeItem',
    'badgeAria',
    'missing',
    'formHint',
    'countRequired',
    'countMin',
  ];

  it.each(['pl', 'en'])('%s has every key', (locale) => {
    const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
    const messages = JSON.parse(readFileSync(file, 'utf8')) as {
      trailers: { securing: Record<string, unknown> };
    };
    const securing = messages.trailers.securing;
    for (const key of KEYS) {
      const value = key
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], securing);
      expect(typeof value, `${locale} trailers.securing.${key}`).toBe('string');
    }
  });
});
