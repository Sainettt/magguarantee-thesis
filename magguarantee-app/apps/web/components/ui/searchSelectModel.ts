// The framework-free side of <SearchSelect> (docs/14 §26): what an option is
// found by, which options the open list shows and in which sections, whether
// the list has a search row, what the trigger and the list body show, which
// option is highlighted and where the keys move it, and what the polite
// region announces. React-free, so `searchSelectModel.test.ts` runs in node
// without a DOM. Named `…Model.ts`, not `searchSelect.ts`: a case-only twin of
// `SearchSelect.tsx` breaks imports on Windows (W21 §25).

import {
  digitQueryMatches,
  matchesSearch,
  normalizeSearch,
  searchHaystack,
} from '@/lib/search/searchText';

// ─── Constants ───────────────────────────────────────────

/**
 * SS1 — the list has a search row from this many NON-pinned options in
 * `options` (counted over all options, not the filtered ones, so the row does
 * not vanish while typing). The server mode always has one.
 */
export const SEARCH_SELECT_SEARCH_MIN = 7;

/** Server mode: `onSearch` is called this long after the last keystroke. */
export const SEARCH_SELECT_DEBOUNCE_MS = 250;

/** The polite results region speaks after this much typing silence (as §25.6). */
export const SEARCH_SELECT_ANNOUNCE_DELAY_MS = 400;

/** The panel is never narrower than `min-w-64`. */
export const SEARCH_SELECT_MIN_PANEL_WIDTH = 256;

/** Highlight key of the «Spróbuj ponownie» row of the error state. */
export const SEARCH_SELECT_RETRY_KEY = 'retry';

// ─── Options and search (§26.7) ──────────────────────────

/** What the model reads of an option (a `SearchSelectOption` fits). */
export interface SearchSelectItem {
  value: string;
  label: string;
  description?: string;
  keywords?: readonly string[];
  searchDigits?: string;
  disabledReason?: string;
  group?: string;
  pinned?: boolean;
}

/** SS5 — an option with a `disabledReason` (even a blank one) cannot be picked. */
export function isSearchSelectOptionDisabled(option: Pick<SearchSelectItem, 'disabledReason'>): boolean {
  return option.disabledReason !== undefined;
}

/** Highlight key of an option — never empty, so a `value=""` option («Wszyscy») is a key too. */
export function searchSelectOptionKey(value: string): string {
  return `o:${value}`;
}

/**
 * The searchable texts of an option: `label`, `description`, `disabledReason`
 * and every keyword, normalized, each followed by its glued twin. The `badge`
 * is not searched.
 */
export function searchSelectHaystack(option: SearchSelectItem): string[] {
  return searchHaystack([
    option.label,
    option.description,
    option.disabledReason,
    ...(option.keywords ?? []),
  ]);
}

/** The «every word» rule over the haystack, or the digit path over `searchDigits`. */
export function searchSelectOptionMatches(
  option: SearchSelectItem,
  query: string,
  haystack: readonly string[] = searchSelectHaystack(option),
): boolean {
  if (matchesSearch(haystack, query)) return true;
  const digits = option.searchDigits?.replace(/\D/g, '');
  return digitQueryMatches(digits, query);
}

/**
 * The options left by the query, in the caller's order (SS4). Pinned options
 * are never filtered (SS3). A blank query hands back the list itself.
 * `haystacks[i]` — precomputed `searchSelectHaystack(options[i])`.
 */
export function filterSearchSelectOptions<T extends SearchSelectItem>(
  options: readonly T[],
  query: string,
  haystacks?: readonly (readonly string[])[],
): readonly T[] {
  if (normalizeSearch(query) === '') return options;
  return options.filter(
    (option, i) => option.pinned === true || searchSelectOptionMatches(option, query, haystacks?.[i]),
  );
}

/** SS1 — the search row: always in server mode, else from 7 non-pinned options. */
export function searchSelectHasSearch(options: readonly SearchSelectItem[], serverMode: boolean): boolean {
  if (serverMode) return true;
  let count = 0;
  for (const option of options) if (!option.pinned) count += 1;
  return count >= SEARCH_SELECT_SEARCH_MIN;
}

// ─── Layout (§26.2) ──────────────────────────────────────

export interface SearchSelectSection<T> {
  /** The group heading (ready text); `null` — options without a `group`. */
  heading: string | null;
  options: readonly T[];
}

export interface SearchSelectLayout<T> {
  /** Pinned options, always on top (SS3). */
  pinned: readonly T[];
  /** The rest by group, groups in the order of their first option. */
  sections: readonly SearchSelectSection<T>[];
}

export function searchSelectLayout<T extends SearchSelectItem>(visible: readonly T[]): SearchSelectLayout<T> {
  const pinned: T[] = [];
  const sections: { heading: string | null; options: T[] }[] = [];
  const byHeading = new Map<string | null, { heading: string | null; options: T[] }>();
  for (const option of visible) {
    if (option.pinned) {
      pinned.push(option);
      continue;
    }
    const heading = option.group ?? null;
    let section = byHeading.get(heading);
    if (!section) {
      section = { heading, options: [] };
      byHeading.set(heading, section);
      sections.push(section);
    }
    section.options.push(option);
  }
  return { pinned, sections };
}

/** The non-pinned rows of a layout. */
export function searchSelectRowCount<T>(layout: SearchSelectLayout<T>): number {
  return layout.sections.reduce((sum, section) => sum + section.options.length, 0);
}

// ─── Trigger and body (§26.2, §26.3) ─────────────────────

/** The picked option: `selectedOption` (server mode) when it is the value, else from `options`. */
export function searchSelectFindSelected<T extends SearchSelectItem>(
  options: readonly T[],
  value: string,
  selectedOption?: T,
): T | undefined {
  if (selectedOption && selectedOption.value === value) return selectedOption;
  return options.find((option) => option.value === value);
}

export type SearchSelectTriggerView = 'selected' | 'loading' | 'unknown' | 'placeholder';

/**
 * What the closed trigger shows:
 *   - `selected` — the option's `render ?? label` (a pinned «Wszyscy» with
 *     `value=""` too — it is an option, not the placeholder);
 *   - `loading` — `common.loading` while client-mode options load (instead of a
 *     skeleton: the trigger stays the focus / jump target);
 *   - `unknown` — «Pozycja niedostępna» for a value that is not among the
 *     loaded options (the form value is not touched);
 *   - `placeholder` — «Wybierz…».
 * The server mode never shows `loading` here (`loading` is the search request).
 */
export function searchSelectTriggerView(input: {
  value: string;
  hasSelected: boolean;
  loading: boolean;
  serverMode: boolean;
}): SearchSelectTriggerView {
  if (input.hasSelected) return 'selected';
  if (input.loading && !input.serverMode) return 'loading';
  return input.value === '' ? 'placeholder' : 'unknown';
}

export type SearchSelectBody = 'items' | 'loading' | 'error' | 'empty' | 'noResults';

/**
 * What the list shows under the pinned options:
 *   - `loading` — loading with no row to show (the server mode keeps the
 *     previous rows while a new query loads);
 *   - `error` — «Nie udało się wczytać listy.» + «Spróbuj ponownie»;
 *   - `items` — the rows;
 *   - `empty` — no option at all (`emptyText` / «Brak pozycji do wyboru»);
 *   - `noResults` — a query that left no row («Brak wyników dla „…”»).
 */
export function searchSelectBody(input: {
  loading: boolean;
  error: boolean;
  rows: number;
  query: string;
}): SearchSelectBody {
  if (input.loading && input.rows === 0) return 'loading';
  if (input.error) return 'error';
  if (input.rows > 0) return 'items';
  return normalizeSearch(input.query) === '' ? 'empty' : 'noResults';
}

/**
 * The panel's horizontal alignment: `start` (left edges together) unless a
 * panel at least `min-w-64` wide would cross the right edge of the viewport
 * and pinning the right edges fits — then `end`.
 */
export function searchSelectAlign(
  trigger: { left: number; width: number },
  viewportWidth: number,
  margin = 8,
): 'start' | 'end' {
  const width = Math.max(trigger.width, SEARCH_SELECT_MIN_PANEL_WIDTH);
  const overflowsRight = trigger.left + width > viewportWidth - margin;
  const fitsEnd = trigger.left + trigger.width - width >= margin;
  return overflowsRight && fitsEnd ? 'end' : 'start';
}

// ─── Highlight (§26.3, §26.4) ────────────────────────────

/** One highlightable row of the open list, in render order. */
export interface SearchSelectEntry {
  key: string;
  pinned: boolean;
  disabled: boolean;
}

/**
 * The highlight when the user has not moved it:
 *   - blank query — the picked option when it is in the list, else the first
 *     enabled row (pinned rows are rows too), else the first row;
 *   - a query — the first enabled NON-pinned match, else the first non-pinned
 *     match: Enter after typing picks a match, not «Wszyscy» / «Bez planisty»
 *     above it; no match — nothing (Enter does nothing; ↓ starts at the top).
 */
export function searchSelectDefaultHighlight(
  entries: readonly SearchSelectEntry[],
  context: { query: string; selectedKey?: string },
): string | undefined {
  if (normalizeSearch(context.query) === '') {
    if (context.selectedKey && entries.some((e) => e.key === context.selectedKey)) {
      return context.selectedKey;
    }
    return (entries.find((e) => !e.disabled) ?? entries[0])?.key;
  }
  const rows = entries.filter((e) => !e.pinned);
  return (rows.find((e) => !e.disabled) ?? rows[0])?.key;
}

/** The highlight in effect: the user's while it is still a row, else the default. */
export function searchSelectResolveHighlight(
  entries: readonly SearchSelectEntry[],
  active: string | undefined,
  context: { query: string; selectedKey?: string },
): string | undefined {
  if (active !== undefined && entries.some((e) => e.key === active)) return active;
  return searchSelectDefaultHighlight(entries, context);
}

export type SearchSelectMove = 'next' | 'prev' | 'first' | 'last';

/**
 * ↑ / ↓ go round (`loop`) over EVERY row — pinned and disabled ones too (SS5);
 * Home / End — first / last. Nothing highlighted: ↓ → first, ↑ → last.
 */
export function searchSelectMoveHighlight(
  keys: readonly string[],
  current: string | undefined,
  move: SearchSelectMove,
): string | undefined {
  const n = keys.length;
  if (n === 0) return undefined;
  if (move === 'first') return keys[0];
  if (move === 'last') return keys[n - 1];
  const at = current === undefined ? -1 : keys.indexOf(current);
  if (at === -1) return move === 'next' ? keys[0] : keys[n - 1];
  return keys[(at + (move === 'next' ? 1 : -1) + n) % n];
}

// ─── Keys (§26.4) ────────────────────────────────────────

/** What the key handlers read of a keyboard event. */
export interface SearchSelectKeyInput {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** `getModifierState('AltGraph')` — AltGr reports Ctrl + Alt on Windows. */
  altGraph?: boolean;
  /** IME composition in progress (`isComposing` / keyCode 229). */
  isComposing?: boolean;
}

/**
 * A key that types one character into the search: one code point, not a
 * space, without Ctrl / Alt / Meta. AltGr (Ctrl + Alt on Windows) still types
 * — the Polish «ą», «ł»… come from it.
 */
export function isPrintableKey(e: SearchSelectKeyInput): boolean {
  if (e.isComposing) return false;
  if ([...e.key].length !== 1 || e.key === ' ') return false;
  if (e.metaKey) return false;
  if (e.altGraph) return true;
  return !e.ctrlKey && !e.altKey;
}

export type SearchSelectTriggerKey = 'open' | 'openWithText' | null;

/**
 * The closed trigger (SS2): ↓ / ↑ / Alt+↓ open; a printable key opens and,
 * with a search row, starts the query with it — the value never changes.
 * Enter / Space open through the button's own click; Tab and the rest — `null`.
 */
export function searchSelectTriggerKey(e: SearchSelectKeyInput, hasSearch: boolean): SearchSelectTriggerKey {
  if (e.isComposing) return null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return 'open';
  if (isPrintableKey(e)) return hasSearch ? 'openWithText' : 'open';
  return null;
}

export type SearchSelectListKey = SearchSelectMove | 'pick' | 'close' | 'tab' | 'noop' | null;

/**
 * The open list: ↑ / ↓ move, Home / End jump, Enter picks, Alt+↑ / Esc close,
 * Tab / Shift+Tab close without picking, Alt+↓ (already open) does nothing.
 * Everything else (letters, ← →, Backspace) is the search field's own — `null`.
 */
export function searchSelectListKey(e: SearchSelectKeyInput): SearchSelectListKey {
  if (e.isComposing) return null;
  switch (e.key) {
    case 'ArrowDown':
      return e.altKey ? 'noop' : 'next';
    case 'ArrowUp':
      return e.altKey ? 'close' : 'prev';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    case 'Enter':
      return 'pick';
    case 'Escape':
      return 'close';
    case 'Tab':
      return 'tab';
    default:
      return null;
  }
}

// ─── Announcement (§26.5) ────────────────────────────────

export type SearchSelectAnnouncement =
  | { kind: 'none' }
  | { kind: 'count'; count: number }
  | { kind: 'noResults'; query: string };

/**
 * The polite region, after `SEARCH_SELECT_ANNOUNCE_DELAY_MS` of silence: the
 * number of rows for a query, «Brak wyników dla „…”» for none (the query as
 * typed, trimmed). Nothing for a blank query or while results load.
 */
export function searchSelectAnnouncement(input: {
  query: string;
  rows: number;
  loading: boolean;
}): SearchSelectAnnouncement {
  if (normalizeSearch(input.query) === '' || input.loading) return { kind: 'none' };
  if (input.rows === 0) return { kind: 'noResults', query: input.query.trim() };
  return { kind: 'count', count: input.rows };
}
