'use client';

// <SearchSelect> — pick ONE value from a list, with a search field inside the
// open list (docs/14 §26; docs/41). The generalisation of the vehicle picker of
// `<GpsMountDialog>` (§20.9.3): a button trigger that looks like the former
// native `<Select>` (`h-10 rounded-[10px] bg-input`, chevron) — since docs/41
// stage 5c the only single-value picker of the web app; the list in the project
// `<Popover>` on `<Command>` (cmdk). Generic — it knows nothing about carriers,
// planners or vehicles; the callers build the options.
//
//   • Client mode (`options`): the list is filtered in the browser by the
//     common rule of `lib/search/` (§26.7) — every word a substring, case and
//     diacritics ignored, glued twins, the digit path of `searchDigits`. Pinned
//     options stay on top and are never filtered; the order is the caller's.
//     A search row from 7 non-pinned options (SS1).
//   • Server mode (`onSearch`): the query goes to the caller 250 ms after the
//     last keystroke, `options` is the answer, `selectedOption` names the
//     trigger; the search row is always there.
//
// The value changes ONLY on a pick — click / tap / Enter on a row (SS2). A key
// on the closed trigger opens the list (a printable one starts the query);
// Enter in the open list picks and never submits the form; Esc closes the list
// only (the `<Popover>` stops it in the capture phase, a dialog under it stays);
// Tab closes without picking. Focus: the search field on open (no search row —
// the highlighted option itself), the trigger after a pick / Esc / Tab, left
// alone after a click outside.
//
// cmdk and the highlight: cmdk skips `aria-disabled` rows in its own arrow
// navigation, but a disabled row must be reachable to read its reason (SS5).
// So the highlight is this component's state: every handled key is
// `preventDefault`-ed before cmdk sees it, the rows are cmdk items rendered
// `asChild`, and the child's `id`, `aria-selected` / `data-selected` (the
// highlight), `aria-disabled` override cmdk's own (child props win in the
// Radix Slot). cmdk still gives the listbox / option / group roles, the
// click → `onSelect` path and the group headings. The search field is our own
// `<input role="combobox">` (as `<GpsDeviceCombobox>`), because cmdk's input
// hard-codes `aria-labelledby` to its hidden label — here the field is named by
// the field's label (§26.5).
//
// The pure decisions (search, layout, body, highlight, keys, announcement) are
// in `searchSelectModel.ts` and tested there.

import { Check, ChevronDown, Loader2, RotateCw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ForwardedRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import {
  Command,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverAnchor, PopoverContent, type PopoverCloseReason } from '@/components/ui/Popover';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { cn } from '@/lib/utils';

import {
  SEARCH_SELECT_ANNOUNCE_DELAY_MS,
  SEARCH_SELECT_DEBOUNCE_MS,
  SEARCH_SELECT_RETRY_KEY,
  filterSearchSelectOptions,
  isSearchSelectOptionDisabled,
  searchSelectAlign,
  searchSelectAnnouncement,
  searchSelectBody,
  searchSelectFindSelected,
  searchSelectHasSearch,
  searchSelectHaystack,
  searchSelectLayout,
  searchSelectListKey,
  searchSelectMoveHighlight,
  searchSelectOptionKey,
  searchSelectResolveHighlight,
  searchSelectRowCount,
  searchSelectTriggerKey,
  searchSelectTriggerView,
  type SearchSelectEntry,
  type SearchSelectItem,
  type SearchSelectKeyInput,
} from './searchSelectModel';

export interface SearchSelectOption extends SearchSelectItem {
  /** Rich main line (`<VehicleLabel>`); `label` stays the string for search, `title` and the name. */
  render?: ReactNode;
  /** Right of the main line, in the open list only; not searched. */
  badge?: ReactNode;
}

export interface SearchSelectProps {
  /** Id of the trigger = `htmlFor` of the label = the jump anchor. */
  id: string;
  /** `''` — nothing picked. */
  value: string;
  /** Called on a pick only (SS2) — never for the value already picked. */
  onChange: (value: string, option: SearchSelectOption) => void;
  /** RHF touched — on close and when the closed trigger loses focus. */
  onBlur?: () => void;
  options: readonly SearchSelectOption[];
  /** Empty trigger text; default `searchSelect.placeholder` «Wybierz…». */
  placeholder?: string;
  /** Search field placeholder; default `searchSelect.searchPlaceholder` «Szukaj…». */
  searchPlaceholder?: string;
  /** No option at all; default `searchSelect.empty`. */
  emptyText?: string;
  /** Default `${id}-label` — the id `<FormField htmlFor>` gives its label. */
  labelId?: string;
  /** No visible label (filters): an sr-only label with id `labelId` is rendered. */
  ariaLabel?: string;
  /** `aria-describedby` of the trigger (the error first). */
  describedBy?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Options are loading (server mode: the search request). */
  loading?: boolean;
  /** Loading failed: «Nie udało się wczytać listy.» + «Spróbuj ponownie» (`onRetry`). */
  error?: boolean;
  onRetry?: () => void;
  /** Server mode — the query, debounced 250 ms. */
  onSearch?: (query: string) => void;
  /** Server mode — the picked option for the trigger (it may be missing from `options`). */
  selectedOption?: SearchSelectOption;
  /** Width / background of the trigger (`sm:max-w-xs`, `bg-card`). */
  className?: string;
}

type CloseReason = PopoverCloseReason | 'pick' | 'tab' | 'toggle';

function assignRef<T>(ref: ForwardedRef<T>, node: T | null): void {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

function keyInput(e: KeyboardEvent<HTMLElement>): SearchSelectKeyInput {
  return {
    key: e.key,
    altKey: e.altKey,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altGraph: e.getModifierState('AltGraph'),
    isComposing: e.nativeEvent.isComposing || e.keyCode === 229,
  };
}

export const SearchSelect = forwardRef<HTMLButtonElement, SearchSelectProps>(function SearchSelect(
  {
    id,
    value,
    onChange,
    onBlur,
    options,
    placeholder,
    searchPlaceholder,
    emptyText,
    labelId: labelIdProp,
    ariaLabel,
    describedBy,
    invalid = false,
    disabled = false,
    loading = false,
    error = false,
    onRetry,
    onSearch,
    selectedOption,
    className,
  },
  ref,
) {
  const t = useTranslations('searchSelect');
  const tCommon = useTranslations('common');
  const serverMode = onSearch !== undefined;
  const labelId = labelIdProp ?? `${id}-label`;
  const valueId = `${id}-value`;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [align, setAlign] = useState<'start' | 'end'>('start');
  const [listId, setListId] = useState<string | undefined>(undefined);
  // Mirrors `open` synchronously: the trigger's blur on open and a second
  // close (Popover + key) must see the new state before React re-renders.
  const openRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const setTriggerRef = useCallback(
    (node: HTMLButtonElement | null) => {
      triggerRef.current = node;
      assignRef(ref, node);
    },
    [ref],
  );

  // Server mode: the settled query reaches the caller 250 ms after the last
  // keystroke; a close sends '' at once (below).
  const debouncedQuery = useDebouncedValue(query, SEARCH_SELECT_DEBOUNCE_MS);
  const emittedRef = useRef('');
  useEffect(() => {
    if (!onSearch || !open) return;
    if (debouncedQuery !== query || debouncedQuery === emittedRef.current) return;
    emittedRef.current = debouncedQuery;
    onSearch(debouncedQuery);
  }, [onSearch, open, query, debouncedQuery]);

  const selected = searchSelectFindSelected(options, value, selectedOption);
  const view = searchSelectTriggerView({
    value,
    hasSelected: selected !== undefined,
    loading,
    serverMode,
  });
  const hasSearch = searchSelectHasSearch(options, serverMode);

  const openList = (seed = '') => {
    if (disabled || openRef.current) return;
    const trigger = triggerRef.current;
    if (trigger) setAlign(searchSelectAlign(trigger.getBoundingClientRect(), window.innerWidth));
    openRef.current = true;
    setQuery(seed);
    setOpen(true);
  };

  // Every close: the query is reset (the next open starts empty), RHF hears
  // the blur, the focus goes back to the trigger — except after a click
  // outside (it is where the user clicked).
  const close = (reason: CloseReason) => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    setQuery('');
    if (onSearch && emittedRef.current !== '') {
      emittedRef.current = '';
      onSearch('');
    }
    onBlur?.();
    if (reason !== 'outside') triggerRef.current?.focus();
  };

  const pick = (option: SearchSelectOption) => {
    if (option.value !== value) onChange(option.value, option);
    close('pick');
  };

  // A trigger disabled while its list is open closes the list.
  useEffect(() => {
    if (disabled && openRef.current) close('outside');
    // `close` reads only refs and props of this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (openRef.current) return;
    const action = searchSelectTriggerKey(keyInput(e), hasSearch);
    if (action === null) return;
    // ↓ must not scroll the page; a letter is typed by us, into the search.
    e.preventDefault();
    openList(action === 'openWithText' ? e.key : '');
  };

  const valueTitle =
    view === 'selected' && selected
      ? selected.description
        ? `${selected.label} · ${selected.description}`
        : selected.label
      : undefined;

  return (
    <Popover
      open={open}
      onOpenChange={(next, reason) => {
        if (!next) close(reason ?? 'outside');
      }}
    >
      <PopoverAnchor>
        {/* A trigger, not the combobox: the search field inside the list is the
            combobox (§26.5). Named «{label}, {value}» via aria-labelledby. */}
        <button
          ref={setTriggerRef}
          type="button"
          id={id}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-labelledby={`${labelId} ${valueId}`}
          // `aria-invalid` / `aria-required` are not button attributes — the
          // error is announced through `aria-describedby` (and drawn by the border).
          aria-describedby={describedBy}
          aria-busy={view === 'loading' || undefined}
          data-invalid={invalid ? '' : undefined}
          disabled={disabled}
          onClick={() => (open ? close('toggle') : openList())}
          onKeyDown={onTriggerKeyDown}
          onBlur={() => {
            if (!openRef.current) onBlur?.();
          }}
          className={cn(
            'flex h-10 w-full items-center gap-2 rounded-[10px] border border-border bg-input px-3 text-left text-[14px] text-text',
            'transition-colors hover:border-brand-200',
            'focus-visible:outline-none focus-visible:border-brand focus-visible:ring-[3px] focus-visible:ring-brand/15 dark:focus-visible:ring-brand/25',
            'disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border',
            open && 'border-brand',
            invalid && 'border-danger',
            className,
          )}
        >
          {ariaLabel ? (
            <span id={labelId} className="sr-only">
              {ariaLabel}
            </span>
          ) : null}
          <span
            id={valueId}
            className={cn('min-w-0 flex-1 truncate', view !== 'selected' && 'text-text-sub')}
            title={valueTitle}
          >
            {view === 'selected' && selected
              ? (selected.render ?? selected.label)
              : view === 'loading'
                ? tCommon('loading')
                : view === 'unknown'
                  ? t('unknownValue')
                  : (placeholder ?? t('placeholder'))}
          </span>
          <ChevronDown
            size={16}
            aria-hidden
            className={cn('shrink-0 text-text-sub transition-transform', open && 'rotate-180')}
          />
        </button>
      </PopoverAnchor>

      <PopoverContent
        align={align}
        className="flex w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-1rem)] max-h-[var(--popover-available-height)] flex-col p-0"
      >
        <SearchSelectPanel
          id={id}
          labelId={labelId}
          listId={listId}
          onListId={setListId}
          value={value}
          options={options}
          serverMode={serverMode}
          hasSearch={hasSearch}
          query={query}
          onQueryChange={setQuery}
          selectedKey={selected ? searchSelectOptionKey(selected.value) : undefined}
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyText={emptyText}
          searchPlaceholder={searchPlaceholder}
          onPick={pick}
          onClose={close}
        />
      </PopoverContent>
    </Popover>
  );
});

interface SearchSelectPanelProps {
  id: string;
  labelId: string;
  listId: string | undefined;
  onListId: (listId: string) => void;
  value: string;
  options: readonly SearchSelectOption[];
  serverMode: boolean;
  hasSearch: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  selectedKey: string | undefined;
  loading: boolean;
  error: boolean;
  onRetry?: () => void;
  emptyText?: string;
  searchPlaceholder?: string;
  onPick: (option: SearchSelectOption) => void;
  onClose: (reason: CloseReason) => void;
}

interface PanelEntry extends SearchSelectEntry {
  domId: string;
  option?: SearchSelectOption;
}

const STATUS_ROW = 'py-6 text-center text-sm text-text-sub';

/** The open list — mounted with the panel, so its highlight and announcement start fresh on every open. */
function SearchSelectPanel({
  id,
  labelId,
  listId,
  onListId,
  value,
  options,
  serverMode,
  hasSearch,
  query,
  onQueryChange,
  selectedKey,
  loading,
  error,
  onRetry,
  emptyText,
  searchPlaceholder,
  onPick,
  onClose,
}: SearchSelectPanelProps) {
  const t = useTranslations('searchSelect');
  const tCommon = useTranslations('common');
  // The row the user moved to; `undefined` — the default (§26.3: the picked
  // option, else the first; after typing, the first match).
  const [active, setActive] = useState<string | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusedRef = useRef(false);

  const haystacks = useMemo(
    () => (serverMode ? undefined : options.map(searchSelectHaystack)),
    [options, serverMode],
  );
  const indexByValue = useMemo(() => new Map(options.map((o, i) => [o.value, i])), [options]);

  // The api searches in server mode; the client rule only in client mode.
  const visible = serverMode ? options : filterSearchSelectOptions(options, query, haystacks);
  const layout = searchSelectLayout(visible);
  const rows = searchSelectRowCount(layout);
  const body = searchSelectBody({ loading, error, rows, query });

  const optionDomId = (option: SearchSelectOption) =>
    `${id}-option-${indexByValue.get(option.value) ?? 0}`;
  const retryDomId = `${id}-retry`;

  const entries: PanelEntry[] = [
    ...layout.pinned,
    ...(body === 'items' ? layout.sections.flatMap((section) => section.options) : []),
  ].map((option) => ({
    key: searchSelectOptionKey(option.value),
    pinned: option.pinned === true,
    disabled: isSearchSelectOptionDisabled(option),
    domId: optionDomId(option),
    option,
  }));
  if (body === 'error' && onRetry) {
    entries.push({ key: SEARCH_SELECT_RETRY_KEY, pinned: false, disabled: false, domId: retryDomId });
  }
  const resolved = searchSelectResolveHighlight(entries, active, { query, selectedKey });
  const activeDomId = entries.find((e) => e.key === resolved)?.domId;

  // Focus: into the list on open; afterwards only while it is still inside
  // (the search row appearing once options load, a row moved to without a
  // search row). A click outside moved the focus on purpose — not taken back.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (focusedRef.current && !root.contains(document.activeElement)) return;
    focusedRef.current = true;
    if (hasSearch) {
      const input = inputRef.current;
      if (!input || document.activeElement === input) return;
      input.focus({ preventScroll: true });
      // A letter typed on the trigger is already in the field: caret after it.
      const end = input.value.length;
      input.setSelectionRange(end, end);
      return;
    }
    const row = activeDomId ? document.getElementById(activeDomId) : null;
    (row ?? root).focus({ preventScroll: true });
  }, [hasSearch, activeDomId]);

  // The highlighted row stays in view (the picked one on open, too).
  useLayoutEffect(() => {
    if (activeDomId) document.getElementById(activeDomId)?.scrollIntoView({ block: 'nearest' });
  }, [activeDomId]);

  // The polite region: the result of a query after 400 ms of silence (§26.5).
  const announcement = searchSelectAnnouncement({ query, rows, loading });
  const announceText =
    announcement.kind === 'count'
      ? t('resultsCount', { count: announcement.count })
      : announcement.kind === 'noResults'
        ? t('noResults', { query: announcement.query })
        : '';
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (announceText === '') {
      setSpoken('');
      return;
    }
    const timer = window.setTimeout(() => setSpoken(announceText), SEARCH_SELECT_ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
    // `query` / `options` restart the silence: typing, or new server results.
  }, [announceText, query, options]);

  const listRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node?.id) onListId(node.id);
    },
    [onListId],
  );

  const activate = (key: string | undefined) => {
    if (key === undefined) return;
    if (key === SEARCH_SELECT_RETRY_KEY) {
      onRetry?.();
      return;
    }
    const entry = entries.find((e) => e.key === key);
    if (!entry?.option) return;
    // A disabled row is only highlighted — its reason is read, it is not picked (SS5).
    if (entry.disabled) {
      setActive(key);
      return;
    }
    onPick(entry.option);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = searchSelectListKey(keyInput(e));
    if (action === null) return;
    // Handled here, so cmdk (it checks `defaultPrevented`) leaves it alone, and
    // Enter never reaches a form: the panel is portalled out of the <form>, the
    // React event is not.
    e.preventDefault();
    e.stopPropagation();
    switch (action) {
      case 'next':
      case 'prev':
      case 'first':
      case 'last':
        setActive(searchSelectMoveHighlight(entries.map((entry) => entry.key), resolved, action));
        return;
      case 'pick':
        activate(resolved);
        return;
      case 'close':
        onClose('escape');
        return;
      case 'tab':
        onClose('tab');
        return;
      case 'noop':
        return;
    }
  };

  // Without a search row the highlighted row itself holds the focus (roving).
  const rowTabIndex = hasSearch ? undefined : -1;

  // Each row is a cmdk item rendered `asChild`: the child's id / highlight /
  // `aria-disabled` win over cmdk's (see the header).
  const renderOption = (option: SearchSelectOption) => {
    const key = searchSelectOptionKey(option.value);
    const disabled = isSearchSelectOptionDisabled(option);
    const picked = !disabled && option.value === value;
    const second = disabled ? option.disabledReason : option.description;
    const twoLine = Boolean(second);
    return (
      <CommandItem
        key={key}
        asChild
        value={key}
        onSelect={() => activate(key)}
        className={cn('max-sm:min-h-11', disabled && 'cursor-not-allowed')}
      >
        <div
          id={optionDomId(option)}
          role="option"
          aria-selected={key === resolved}
          aria-disabled={disabled || undefined}
          data-selected={key === resolved}
          tabIndex={rowTabIndex}
          onPointerMove={() => setActive(key)}
        >
          <Check
            size={14}
            aria-hidden
            className={cn('shrink-0', twoLine && 'mt-0.5 self-start', picked ? 'text-brand' : 'invisible')}
          />
          <span className="min-w-0 flex-1">
            <span className={cn('block truncate', disabled && 'text-text-sub')} title={option.label}>
              {option.render ?? option.label}
            </span>
            {picked ? <span className="sr-only">{` ${t('selectedSr')}`}</span> : null}
            {second ? <span className="block truncate text-xs text-text-sub">{second}</span> : null}
          </span>
          {option.badge ? (
            <span className={cn('ml-auto shrink-0', twoLine && 'self-start')}>{option.badge}</span>
          ) : null}
        </div>
      </CommandItem>
    );
  };

  return (
    <>
      <Command
        ref={rootRef}
        shouldFilter={false}
        vimBindings={false}
        disablePointerSelection
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1"
      >
        {hasSearch ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
            <Search size={14} aria-hidden className="shrink-0 text-text-sub" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={activeDomId}
              aria-autocomplete="list"
              aria-labelledby={labelId}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={searchPlaceholder ?? t('searchPlaceholder')}
              value={query}
              onChange={(e) => {
                setActive(undefined);
                onQueryChange(e.target.value);
              }}
              className="flex h-9 w-full bg-transparent py-2 text-sm text-text outline-none placeholder:text-text-sub"
            />
          </div>
        ) : null}
        <CommandList
          ref={listRef}
          aria-labelledby={labelId}
          // Keep the focus in the search field while a row is clicked.
          onMouseDown={hasSearch ? (e) => e.preventDefault() : undefined}
          className="max-h-64 min-h-0 flex-1"
        >
          {layout.pinned.length > 0 ? (
            <>
              <CommandGroup>{layout.pinned.map(renderOption)}</CommandGroup>
              <CommandSeparator />
            </>
          ) : null}
          {body === 'items'
            ? layout.sections.map((section) => (
                <CommandGroup
                  key={section.heading === null ? 'none' : `group:${section.heading}`}
                  heading={section.heading ?? undefined}
                >
                  {section.options.map(renderOption)}
                </CommandGroup>
              ))
            : null}
          {body === 'loading' ? (
            <div role="status" className={cn('flex items-center justify-center gap-2', STATUS_ROW)}>
              <Loader2 size={14} aria-hidden className="animate-spin" />
              {tCommon('loading')}
            </div>
          ) : null}
          {body === 'error' ? (
            <>
              <div className="px-2 pb-1 pt-3 text-sm text-text-sub">{t('loadError')}</div>
              {onRetry ? (
                <CommandItem
                  asChild
                  value={SEARCH_SELECT_RETRY_KEY}
                  onSelect={() => activate(SEARCH_SELECT_RETRY_KEY)}
                  className="max-sm:min-h-11 text-brand"
                >
                  <div
                    id={retryDomId}
                    role="option"
                    aria-selected={resolved === SEARCH_SELECT_RETRY_KEY}
                    data-selected={resolved === SEARCH_SELECT_RETRY_KEY}
                    tabIndex={rowTabIndex}
                    onPointerMove={() => setActive(SEARCH_SELECT_RETRY_KEY)}
                  >
                    <RotateCw size={14} aria-hidden className="shrink-0" />
                    <span>{t('retry')}</span>
                  </div>
                </CommandItem>
              ) : null}
            </>
          ) : null}
          {body === 'empty' ? <div className={STATUS_ROW}>{emptyText ?? t('empty')}</div> : null}
          {body === 'noResults' ? (
            <div className={STATUS_ROW}>{t('noResults', { query: query.trim() })}</div>
          ) : null}
        </CommandList>
      </Command>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {spoken}
      </div>
    </>
  );
}
