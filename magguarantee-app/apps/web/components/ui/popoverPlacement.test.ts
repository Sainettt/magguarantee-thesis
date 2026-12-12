// docs/14 §26.6 — <Popover> opens upward when there is little room below
// (the phone keyboard) and exposes the room as `--popover-available-height`.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  POPOVER_FLIP_MIN_SPACE,
  POPOVER_VIEWPORT_MARGIN,
  popoverPlacement,
} from './popoverPlacement';

const at = (anchorTop: number, viewBottom: number, viewTop = 0) =>
  popoverPlacement({ anchorTop, anchorBottom: anchorTop + 40, viewTop, viewBottom, sideOffset: 4 });

describe('popoverPlacement', () => {
  it('constants: 240 px of room, 8 px margin', () => {
    expect(POPOVER_FLIP_MIN_SPACE).toBe(240);
    expect(POPOVER_VIEWPORT_MARGIN).toBe(8);
  });

  it('room below ≥ 240 → below, available = room − 8', () => {
    // anchor 100..140, viewport 0..800: below = 800 − 140 − 4 = 656.
    expect(at(100, 800)).toEqual({ side: 'bottom', availableHeight: 648 });
    // Exactly 240 below stays below, even with more above.
    expect(at(516, 800)).toEqual({ side: 'bottom', availableHeight: 232 });
  });

  it('room below < 240 and more above → above, available = room above − 8', () => {
    // anchor 600..640: below = 156, above = 596.
    expect(at(600, 800)).toEqual({ side: 'top', availableHeight: 588 });
  });

  it('little room on both sides → the larger one', () => {
    // anchor 100..140, viewport 0..300: below = 156, above = 96 → stays below.
    expect(at(100, 300)).toEqual({ side: 'bottom', availableHeight: 148 });
    // anchor 150..190, viewport 0..300: below = 106, above = 146 → above.
    expect(at(150, 300)).toEqual({ side: 'top', availableHeight: 138 });
  });

  it('the phone keyboard: the visual viewport is shorter than the window', () => {
    // Window 800 high, keyboard leaves 0..420 visible; anchor 300..340.
    // below = 420 − 340 − 4 = 76, above = 296 → above.
    expect(at(300, 420)).toEqual({ side: 'top', availableHeight: 288 });
  });

  it('a scrolled visual viewport (offsetTop) counts from its own top', () => {
    // Visible 200..620, anchor 500..540: below = 76, above = 500 − 200 − 4 = 296.
    expect(at(500, 620, 200)).toEqual({ side: 'top', availableHeight: 288 });
  });

  it('never a negative height (anchor scrolled out of view)', () => {
    expect(at(900, 800).availableHeight).toBeGreaterThanOrEqual(0);
    expect(at(-200, 100, 0)).toEqual({ side: 'bottom', availableHeight: 248 });
    expect(popoverPlacement({ anchorTop: 10, anchorBottom: 20, viewTop: 0, viewBottom: 22, sideOffset: 4 })).toEqual({
      side: 'top',
      availableHeight: 0,
    });
  });
});

describe('sources — Popover.tsx', () => {
  const src = readFileSync(fileURLToPath(new URL('./Popover.tsx', import.meta.url)), 'utf8');

  it('measures against visualViewport and listens to its resize / scroll', () => {
    expect(src).toContain('const vv = window.visualViewport;');
    expect(src).toContain("vv?.addEventListener('resize', measure);");
    expect(src).toContain("vv?.addEventListener('scroll', measure);");
    expect(src).toContain('popoverPlacement({');
  });

  it('opening upward pins the panel bottom to the anchor top; the room is a CSS variable', () => {
    expect(src).toContain('bottom: document.documentElement.clientHeight - r.top + sideOffset');
    expect(src).toContain("['--popover-available-height' as string]: `${pos.availableHeight}px`");
    expect(src).toContain('data-side={pos.side}');
  });

  it('close reasons: Escape (capture, stopped) and outside pointerdown', () => {
    expect(src).toContain("setOpen(false, 'escape');");
    expect(src).toContain("setOpen(false, 'outside');");
    expect(src).toMatch(/if \(e\.key === 'Escape'\) \{\s*e\.stopPropagation\(\);/);
  });
});
