// Keyboard focus around a decision in the verification queue (docs/14 §19.4
// C.6 / C.9): «after a row leaves, focus «Otwórz» of the next row; no rows left
// → the `h1`». Without it a keyboard user loses his place in the queue — the
// focused button disappears with its row and focus falls back to <body>.
//
// The view records an INTENT when a decision starts (with the row order at that
// moment) and resolves it on every change of the rows / dialog / in-flight set.
// React-free — `verificationFocus.test.ts`.

/**
 * - `afterRemoval`   — the row should leave (success, or 409 «already
 *   decided»): once it is gone, move focus on.
 * - `restoreApprove` — the approve request failed (network / 5xx): the row
 *   stays, but its «Zatwierdź» was `disabled` during the request and the browser
 *   dropped focus, so give it back once the button is enabled again.
 */
export type FocusIntent =
  | { type: 'afterRemoval'; key: string; order: readonly string[] }
  | { type: 'restoreApprove'; key: string; order: readonly string[] };

export type FocusAction =
  /** Not yet — the row is still there / a dialog owns focus / the request runs. */
  | { type: 'wait' }
  /** Forget the intent — the user has already put focus somewhere else. */
  | { type: 'drop' }
  | { type: 'focusOpen'; key: string }
  | { type: 'focusApprove'; key: string }
  | { type: 'focusHeading' };

/**
 * The row whose «Otwórz» takes focus after `removedKey` left: the first row
 * AFTER it (in the order the user saw) that is still on screen; failing that
 * the nearest one BEFORE it (the removed row was the last); failing that the
 * first remaining row (the list was replaced wholesale); `null` = no rows left.
 */
export function focusTargetAfterRemoval(
  order: readonly string[],
  removedKey: string,
  currentKeys: readonly string[],
): string | null {
  const present = new Set(currentKeys);
  const index = order.indexOf(removedKey);
  if (index !== -1) {
    for (let i = index + 1; i < order.length; i++) {
      const key = order[i]!;
      if (present.has(key)) return key;
    }
    for (let i = index - 1; i >= 0; i--) {
      const key = order[i]!;
      if (present.has(key)) return key;
    }
  }
  return currentKeys[0] ?? null;
}

export function resolveFocusIntent(
  intent: FocusIntent,
  state: {
    /** Row keys on screen now, in order. */
    keys: readonly string[];
    /** The reject dialog is open — it owns focus; act after it closed. */
    dialogOpen: boolean;
    /** Rows with a decision request in flight. */
    deciding: ReadonlySet<string>;
    /**
     * Nothing holds focus (it is on <body>, where the browser drops it when
     * the focused button is disabled or removed). If the user tabbed or
     * clicked elsewhere while the request ran, his choice wins.
     */
    focusIsFree: boolean;
  },
): FocusAction {
  if (state.dialogOpen) return { type: 'wait' };
  const stillThere = state.keys.includes(intent.key);
  if (intent.type === 'restoreApprove' && stillThere) {
    if (state.deciding.has(intent.key)) return { type: 'wait' };
    return state.focusIsFree ? { type: 'focusApprove', key: intent.key } : { type: 'drop' };
  }
  if (stillThere) return { type: 'wait' };
  if (!state.focusIsFree) return { type: 'drop' };
  const target = focusTargetAfterRemoval(intent.order, intent.key, state.keys);
  return target === null ? { type: 'focusHeading' } : { type: 'focusOpen', key: target };
}
