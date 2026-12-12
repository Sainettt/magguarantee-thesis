// docs/14 §19.11.6 A — a nested control inside an activatable `DataTable` row.
//
// `DataTable` makes a row `<tr role="button" tabIndex={0}>` when it has
// `onRowClick`: its `onClick` opens the row, and its `onKeyDown` on Enter /
// Space calls `preventDefault()` + `onRowClick`. React events bubble from a
// button inside the row to that `<tr>` (through portals too — they follow the
// React tree, not the DOM), so without a stop:
//   - a click on the button ALSO opens the row;
//   - Enter / Space on the button opens the row, and the row's
//     `preventDefault()` CANCELS the button's own activation (no `click`).
//
// `stopRowActivation` is the `onClick` AND `onKeyDown` handler (or the first
// line of one) of such a control: it stops the bubbling of a click and of
// Enter / Space, and nothing else — no `preventDefault()`, so the browser still
// turns Enter / Space into the control's own `click`; other keys (Tab, arrows,
// Escape) bubble as before. Precedent: the action cell of
// `OperationalDelegationsTable`.
//
// React-free (structural event type), so `rowActivation.test.ts` runs in node.

/** The keys a `DataTable` row activates on (its `onKeyDown`). */
export const ROW_ACTIVATION_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);

/** A React mouse / keyboard event as far as the helper needs it. */
export interface RowActivationEvent {
  /** Present on keyboard events only. */
  readonly key?: string;
  stopPropagation(): void;
}

/**
 * Keeps a click / Enter / Space on a nested control from reaching an
 * activatable row. Use as both `onClick` and `onKeyDown`.
 */
export function stopRowActivation(e: RowActivationEvent): void {
  if (e.key === undefined) {
    // A click (or any other pointer event the host wires it to).
    e.stopPropagation();
    return;
  }
  if (ROW_ACTIVATION_KEYS.has(e.key)) e.stopPropagation();
}
