// Pure rules of <FileUpload> — what a pick does to the slot value and what the
// compact variant renders around the chips (docs/14 §13.2.2, §13.2.6). Kept
// free of React so `fileUploadState.test.ts` can pin them (the web test runner
// has no DOM).
//
// `keepExisting` (§13.2.6, 2026-11-04): the viewer may not remove files that
// are already on the server — he lacks `carrier_documents.delete` (a role
// right of admin and opiekun since 2026-11-12, so in practice a staff member
// whose `.delete` was revoked per user). Then an `existing` item never leaves
// the value: its chip has no «×», a single-file pick is APPENDED next to it
// instead of replacing the array, and the text-button next to it reads «Dodaj
// nowy plik» (not «Zmień») until one new file is staged — one new file per
// slot, one date per slot.

import type { FileUploadItem, NewFileItem } from './FileUpload';

export interface FileSlotMode {
  multiple: boolean;
  /** §13.2.6 — stored files stay; new ones are added next to them. */
  keepExisting: boolean;
}

/** True when the slot holds an item already on the server. */
export function hasExistingItem(value: readonly FileUploadItem[]): boolean {
  return value.some((it) => it.kind === 'existing');
}

/** True when the slot holds a new file that passed the client-side checks. */
export function hasValidNewItem(value: readonly FileUploadItem[]): boolean {
  return value.some((it) => it.kind === 'new' && it.error === undefined);
}

/**
 * The slot value after the user picked (or dropped) `picked`:
 *   - `multiple` — appended;
 *   - single-file — the last pick REPLACES the value (admin «Zmień»), except
 *     under `keepExisting`, where the stored items stay and the last pick
 *     replaces only the earlier NEW item (a staged or a rejected one).
 */
export function mergePickedFiles(
  current: readonly FileUploadItem[],
  picked: readonly NewFileItem[],
  mode: FileSlotMode,
): FileUploadItem[] {
  const last = picked[picked.length - 1];
  if (!last) return [...current];
  if (mode.multiple) return [...current, ...picked];
  if (!mode.keepExisting) return [last];
  return [...current.filter((it) => it.kind === 'existing'), last];
}

/** Whether the «×» of one item renders. */
export function canRemoveItem(
  item: FileUploadItem,
  opts: { keepExisting: boolean; readOnly: boolean },
): boolean {
  if (opts.readOnly) return false;
  return !(opts.keepExisting && item.kind === 'existing');
}

/** The value without `item` — a stored item stays under `keepExisting`. */
export function removeFileItem(
  value: readonly FileUploadItem[],
  item: FileUploadItem,
  keepExisting: boolean,
): FileUploadItem[] {
  if (keepExisting && item.kind === 'existing') return [...value];
  return value.filter((it) =>
    item.kind === 'new'
      ? !(it.kind === 'new' && it.localId === item.localId)
      : !(it.kind === 'existing' && it.id === item.id),
  );
}

export interface CompactSlotView {
  /** The dashed «Dodaj plik lub upuść» strip. */
  showStrip: boolean;
  /**
   * The text-button after the chips: `change` = «Zmień» (replaces), `addNew`
   * = «Dodaj nowy plik» (§13.2.6 — appends), `null` = none.
   */
  action: 'change' | 'addNew' | null;
  /** The `fileUpload.keepExistingHint` line under the chips. */
  showKeepExistingHint: boolean;
}

/** What the compact variant renders for this slot state. */
export function compactSlotView(args: {
  value: readonly FileUploadItem[];
  multiple: boolean;
  readOnly: boolean;
  keepExisting: boolean;
}): CompactSlotView {
  const { value, multiple, readOnly, keepExisting } = args;
  // Single-file compact: once a file exists the strip collapses to the chip
  // row plus a text-button; empty → the strip.
  const singleWithFile = !multiple && value.length > 0;
  // §13.2.6 applies only while a stored file is in the slot — with none, the
  // slot behaves as today («Zmień» swaps a not-yet-saved file, no deletion).
  const locked = keepExisting && !readOnly && hasExistingItem(value);
  let action: CompactSlotView['action'] = null;
  if (singleWithFile && !readOnly) {
    // One new file per slot (it carries the slot's one date): the button
    // hides once a valid new file is staged and comes back when its «×»
    // removes it. A rejected pick (too large / wrong type) keeps the button,
    // so the user can pick again — the new pick replaces the rejected one.
    if (locked) action = hasValidNewItem(value) ? null : 'addNew';
    else action = 'change';
  }
  return {
    showStrip: !readOnly && !singleWithFile,
    action,
    showKeepExistingHint: locked,
  };
}
