// docs/14 §27.4 — the phone bottom bar hides while the on-screen keyboard is
// open: the visual viewport is more than 150 px shorter than the window.

import { describe, expect, it } from 'vitest';

import { KEYBOARD_OPEN_MIN_COVERED, isKeyboardOpen } from './useKeyboardOpen';

describe('isKeyboardOpen', () => {
  it('the threshold is 150 px', () => {
    expect(KEYBOARD_OPEN_MIN_COVERED).toBe(150);
  });

  it('no keyboard: the visual viewport is the window (or a toolbar short of it)', () => {
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 800 })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 744 })).toBe(false);
  });

  it('exactly 150 px covered is still closed; 151 px is open', () => {
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 650 })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 649 })).toBe(true);
  });

  it('a phone keyboard (≈ 300 px) is open', () => {
    expect(isKeyboardOpen({ innerHeight: 844, visualHeight: 508, scale: 1 })).toBe(true);
  });

  it('pinch-zoom alone is not a keyboard: the height counts at its on-screen size', () => {
    // Zoomed ×2 without a keyboard: the visual viewport is half as tall in CSS px.
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 400, scale: 2 })).toBe(false);
    // Zoomed ×2 with a 300 px keyboard: (800 − 300) / 2 = 250 CSS px visible.
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 250, scale: 2 })).toBe(true);
  });

  it('without visualViewport (or a broken value) it is closed', () => {
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: undefined })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: null })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: Number.NaN })).toBe(false);
    // A missing / broken scale falls back to 1.
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 500, scale: null })).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, visualHeight: 500, scale: 0 })).toBe(true);
  });
});
