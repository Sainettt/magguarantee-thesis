// docs/38, docs/14 §19.14.3–19.14.4 — the carrier's mats dialog and hint.

import { describe, expect, it } from 'vitest';

import {
  matsAnswerUnchanged,
  matsDialogDefaults,
  matsHintCount,
  matsRequestBody,
  showMatsHint,
} from './carrierMatsDialog';

describe('matsDialogDefaults', () => {
  it('«not filled» opens with nothing selected', () => {
    expect(matsDialogDefaults({ mats: null, matsCount: null })).toEqual({
      mats: undefined,
      matsCount: undefined,
    });
  });

  it('a stored answer opens on it', () => {
    expect(matsDialogDefaults({ mats: true, matsCount: 6 })).toEqual({ mats: true, matsCount: 6 });
    expect(matsDialogDefaults({ mats: false, matsCount: null })).toEqual({
      mats: false,
      matsCount: undefined,
    });
  });
});

describe('matsAnswerUnchanged', () => {
  it('the same «Tak» and count, or the same «Nie» → nothing to send', () => {
    expect(matsAnswerUnchanged({ mats: true, matsCount: 6 }, { mats: true, matsCount: 6 })).toBe(true);
    expect(matsAnswerUnchanged({ mats: false, matsCount: null }, { mats: false, matsCount: null })).toBe(true);
  });

  it('a first answer, a flip or another count → send', () => {
    expect(matsAnswerUnchanged({ mats: null, matsCount: null }, { mats: false, matsCount: null })).toBe(false);
    expect(matsAnswerUnchanged({ mats: true, matsCount: 6 }, { mats: false, matsCount: null })).toBe(false);
    expect(matsAnswerUnchanged({ mats: true, matsCount: 6 }, { mats: true, matsCount: 4 })).toBe(false);
  });
});

describe('matsRequestBody', () => {
  it('«Tak» carries the count, «Nie» none', () => {
    expect(matsRequestBody({ mats: true, matsCount: 3 })).toEqual({ mats: true, matsCount: 3 });
    expect(matsRequestBody({ mats: false, matsCount: null })).toEqual({ mats: false });
  });
});

describe('showMatsHint / matsHintCount («Uzupełnij maty», D6–D8)', () => {
  it('an active trailer never answered → the hint', () => {
    expect(showMatsHint({ active: true, mats: null }, true)).toBe(true);
  });

  it('answered («Tak» or «Nie»), inactive, or no right → no hint', () => {
    expect(showMatsHint({ active: true, mats: false }, true)).toBe(false);
    expect(showMatsHint({ active: true, mats: true }, true)).toBe(false);
    expect(showMatsHint({ active: false, mats: null }, true)).toBe(false);
    expect(showMatsHint({ active: true, mats: null }, false)).toBe(false);
  });

  it('the tab counts exactly the hinted rows', () => {
    const rows = [
      { active: true, mats: null },
      { active: true, mats: null },
      { active: false, mats: null },
      { active: true, mats: false },
    ];
    expect(matsHintCount(rows, true)).toBe(2);
    expect(matsHintCount(rows, false)).toBe(0);
  });
});
