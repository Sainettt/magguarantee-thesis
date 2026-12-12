// The framework-free side of <Popover> placement (docs/14 §26.6): which side of
// the anchor the panel opens on and how tall it may grow. Measured against the
// VISUAL viewport (`window.visualViewport`) — the phone keyboard shrinks the
// visual viewport, not the window — so a list opened above the keyboard keeps
// its search row and a few rows on screen. React-free, so
// `popoverPlacement.test.ts` runs in node without a DOM.

/** Below this much room under the anchor the panel may open upward. */
export const POPOVER_FLIP_MIN_SPACE = 240;

/** Kept free between the panel and the viewport edge. */
export const POPOVER_VIEWPORT_MARGIN = 8;

export type PopoverSide = 'bottom' | 'top';

export interface PopoverPlacementInput {
  /** Anchor `getBoundingClientRect()` top / bottom (layout-viewport px). */
  anchorTop: number;
  anchorBottom: number;
  /** Visible part of the viewport: `visualViewport.offsetTop` and `offsetTop + height`. */
  viewTop: number;
  viewBottom: number;
  /** Gap between the anchor and the panel. */
  sideOffset: number;
}

export interface PopoverPlacement {
  side: PopoverSide;
  /** `--popover-available-height`: room on the chosen side minus the margin, never negative. */
  availableHeight: number;
}

/**
 * Below by default; above when the room below is under
 * `POPOVER_FLIP_MIN_SPACE` and the room above is larger.
 */
export function popoverPlacement(input: PopoverPlacementInput): PopoverPlacement {
  const below = input.viewBottom - input.anchorBottom - input.sideOffset;
  const above = input.anchorTop - input.viewTop - input.sideOffset;
  const side: PopoverSide = below < POPOVER_FLIP_MIN_SPACE && above > below ? 'top' : 'bottom';
  const room = side === 'top' ? above : below;
  return { side, availableHeight: Math.max(0, Math.floor(room - POPOVER_VIEWPORT_MARGIN)) };
}
