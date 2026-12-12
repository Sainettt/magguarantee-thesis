// When an edit dialog re-seeds its form from the record (docs/35 п. 30).
//
// Only when the dialog OPENS, or when — while open — the record it shows
// changes identity (another id, create ↔ edit, another wizard carrier, …).
// NOT when the same record arrives as a new object: with live updates a
// refetch hands the dialog a fresh object whenever anybody saves anything in
// that domain, and re-seeding then would wipe what the user is typing. On
// save the last write wins, as before.

/** Primitive identity parts of what the dialog shows (the record id first). */
export type ReseedKey = ReadonlyArray<string | number | boolean | null | undefined>;

export interface ReseedState {
  open: boolean;
  key: ReseedKey;
}

function sameKey(a: ReseedKey, b: ReseedKey): boolean {
  return a.length === b.length && a.every((part, i) => Object.is(part, b[i]));
}

/** True when the dialog must re-seed: it just opened, or it shows another record. */
export function shouldReseed(prev: ReseedState | null, next: ReseedState): boolean {
  if (!next.open) return false;
  if (prev === null || !prev.open) return true;
  return !sameKey(prev.key, next.key);
}
