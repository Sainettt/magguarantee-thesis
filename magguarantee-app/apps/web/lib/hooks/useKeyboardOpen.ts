'use client';

// «Is the on-screen keyboard open?» (docs/14 §27.4) — the carrier's phone
// bottom bar hides meanwhile, leaving the room to the focused field and to a
// <SearchSelect> list that opens upward above the keyboard.
//
// The same signal as the <Popover> placement (§26.6, `popoverPlacement.ts`):
// the phone keyboard shrinks the VISUAL viewport (`window.visualViewport`),
// not the window. Open = the visual viewport is more than 150 px shorter than
// the window. The height is taken at its on-screen size (`height × scale`), so
// a pinch-zoom alone — which shrinks `visualViewport.height` by the zoom
// factor, with no keyboard — does not count; at scale 1 this is exactly
// `innerHeight − visualViewport.height > 150`.
//
// No `visualViewport` (old browser) or the server → closed.

import { useSyncExternalStore } from 'react';

/** The keyboard is taken for open above this many px of the window covered. */
export const KEYBOARD_OPEN_MIN_COVERED = 150;

export interface ViewportSize {
  /** `window.innerHeight`. */
  innerHeight: number;
  /** `window.visualViewport.height`; `null` / `undefined` without the API. */
  visualHeight: number | null | undefined;
  /** `window.visualViewport.scale` (pinch-zoom factor); default 1. */
  scale?: number | null;
}

export function isKeyboardOpen({ innerHeight, visualHeight, scale }: ViewportSize): boolean {
  if (visualHeight == null || !Number.isFinite(visualHeight)) return false;
  const factor = scale != null && Number.isFinite(scale) && scale > 0 ? scale : 1;
  return innerHeight - visualHeight * factor > KEYBOARD_OPEN_MIN_COVERED;
}

function subscribe(onChange: () => void): () => void {
  const vv = window.visualViewport;
  window.addEventListener('resize', onChange);
  vv?.addEventListener('resize', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    vv?.removeEventListener('resize', onChange);
  };
}

function getSnapshot(): boolean {
  const vv = window.visualViewport;
  return isKeyboardOpen({
    innerHeight: window.innerHeight,
    visualHeight: vv?.height,
    scale: vv?.scale,
  });
}

function getServerSnapshot(): boolean {
  return false;
}

export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
