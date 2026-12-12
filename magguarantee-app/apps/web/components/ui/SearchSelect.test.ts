// docs/14 §26 (docs/41 stage 3) — the wiring of <SearchSelect> and of the
// primitives it needs. The web tests have no DOM (vitest.config.ts: node, no
// React plugin), so the component is not rendered: its decisions live in
// `searchSelectModel.ts` (tested there) and these `sources` blocks pin the
// `.tsx` wiring that the model cannot see — the trigger and field ARIA, the
// keys that never reach a form, the cmdk overrides, the focus returns, and
// the stage 3 edits of Popover / command / Form / MultiSelect / GpsMountDialog.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** The source without `//` and block comments — for «never X» checks that prose may mention. */
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('sources — SearchSelect.tsx: the trigger (§26.2, §26.5)', () => {
  const src = read('./SearchSelect.tsx');
  const code = stripComments(src);

  it('a client component; the model lives in searchSelectModel.ts (no case twin)', () => {
    expect(src.startsWith("'use client';")).toBe(true);
    expect(src).toContain("from './searchSelectModel';");
    expect(src).not.toContain("from './searchSelect'");
  });

  it('a <button type="button"> with the field id — not the combobox (no role on it)', () => {
    expect(code).toMatch(/<button\s+ref=\{setTriggerRef\}\s+type="button"\s+id=\{id\}\s+aria-haspopup="listbox"\s+aria-expanded=\{open\}\s+aria-controls=\{open \? listId : undefined\}/);
    const trigger = code.slice(code.indexOf('<button'), code.indexOf('</button>'));
    expect(trigger).not.toContain('role=');
  });

  it('named «{label}, {value}»: aria-labelledby = label id + value id; the label id defaults to `${id}-label`', () => {
    expect(code).toContain('const labelId = labelIdProp ?? `${id}-label`;');
    expect(code).toContain('const valueId = `${id}-value`;');
    expect(code).toContain('aria-labelledby={`${labelId} ${valueId}`}');
    expect(code).toContain('<span id={labelId} className="sr-only">');
  });

  it('no aria-invalid / aria-required on the button: describedby + the danger border carry the error', () => {
    expect(code).not.toMatch(/aria-invalid|aria-required/);
    expect(code).toContain('aria-describedby={describedBy}');
    expect(code).toContain("data-invalid={invalid ? '' : undefined}");
    expect(code).toContain("invalid && 'border-danger'");
  });

  it('the former Select.tsx recipe (§26.2): h-10, rounded-[10px], bg-input, px-3, text-[14px], the brand ring, opacity-60', () => {
    expect(code).toContain(
      "'flex h-10 w-full items-center gap-2 rounded-[10px] border border-border bg-input px-3 text-left text-[14px] text-text'",
    );
    expect(code).toContain(
      "'focus-visible:outline-none focus-visible:border-brand focus-visible:ring-[3px] focus-visible:ring-brand/15 dark:focus-visible:ring-brand/25'",
    );
    expect(code).toContain("'disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border'");
    expect(code).toContain("open && 'border-brand'");
  });

  it('loading keeps the trigger (aria-busy, «Ładowanie…»); the chevron turns when open', () => {
    expect(code).toContain("aria-busy={view === 'loading' || undefined}");
    expect(code).toContain("? tCommon('loading')");
    expect(code).toContain("? t('unknownValue')");
    expect(code).toContain("(placeholder ?? t('placeholder'))");
    expect(code).toContain("className={cn('shrink-0 text-text-sub transition-transform', open && 'rotate-180')}");
  });

  it('a key on the closed trigger only opens; a letter starts the query (SS2) — never on focus', () => {
    expect(code).toContain('const action = searchSelectTriggerKey(keyInput(e), hasSearch);');
    expect(code).toContain("openList(action === 'openWithText' ? e.key : '');");
    expect(code).not.toMatch(/onFocus/);
  });

  it('the value changes only on a pick, and not for the value already picked', () => {
    expect(code).toContain('if (option.value !== value) onChange(option.value, option);');
    expect(code.match(/onChange\(/g)).toHaveLength(1);
  });

  it('every close resets the query, tells RHF, and returns the focus — except after a click outside', () => {
    expect(code).toMatch(/const close = \(reason: CloseReason\) => \{[\s\S]*?setQuery\(''\);[\s\S]*?onBlur\?\.\(\);\s*if \(reason !== 'outside'\) triggerRef\.current\?\.focus\(\);/);
    expect(code).toContain("if (!next) close(reason ?? 'outside');");
  });

  it('the server mode: onSearch 250 ms after the last keystroke, "" at once on close', () => {
    expect(code).toContain('const debouncedQuery = useDebouncedValue(query, SEARCH_SELECT_DEBOUNCE_MS);');
    expect(code).toContain('if (debouncedQuery !== query || debouncedQuery === emittedRef.current) return;');
    expect(code).toMatch(/if \(onSearch && emittedRef\.current !== ''\) \{\s*emittedRef\.current = '';\s*onSearch\(''\);/);
  });

  it('the panel: trigger width, ≥ min-w-64, ≤ 100vw − 1rem, capped by --popover-available-height', () => {
    expect(code).toContain(
      'className="flex w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-1rem)] max-h-[var(--popover-available-height)] flex-col p-0"',
    );
    expect(code).toContain('align={align}');
    expect(code).toContain('setAlign(searchSelectAlign(trigger.getBoundingClientRect(), window.innerWidth));');
  });
});

describe('sources — SearchSelect.tsx: the open list (§26.3–§26.5)', () => {
  const code = stripComments(read('./SearchSelect.tsx'));

  it('cmdk does not filter, navigate or follow the pointer — the component does', () => {
    expect(code).toMatch(/<Command\s+ref=\{rootRef\}\s+shouldFilter=\{false\}\s+vimBindings=\{false\}\s+disablePointerSelection\s+onKeyDown=\{onKeyDown\}/);
    expect(code).toContain('filterSearchSelectOptions(options, query, haystacks)');
    expect(code).toContain('const visible = serverMode ? options : ');
  });

  it('every handled key is preventDefault-ed and stopped: Enter never submits a form', () => {
    expect(code).toMatch(/const action = searchSelectListKey\(keyInput\(e\)\);\s*if \(action === null\) return;\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);/);
    expect(code).toMatch(/case 'pick':\s*activate\(resolved\);/);
    expect(code).toMatch(/case 'close':\s*onClose\('escape'\);/);
    expect(code).toMatch(/case 'tab':\s*onClose\('tab'\);/);
  });

  it('a disabled row is reachable and highlighted, never picked (SS5); «Spróbuj ponownie» calls onRetry', () => {
    expect(code).toMatch(/if \(entry\.disabled\) \{\s*setActive\(key\);\s*return;\s*\}\s*onPick\(entry\.option\);/);
    expect(code).toMatch(/if \(key === SEARCH_SELECT_RETRY_KEY\) \{\s*onRetry\?\.\(\);\s*return;/);
    // cmdk's own `disabled` would drop the row from the arrow keys: the only
    // `disabled={…}` in the file is the trigger's.
    expect(code.match(/(?<![-\w])disabled=\{/g)).toEqual(['disabled={']);
    expect(code).toContain('disabled={disabled}');
  });

  it('rows are cmdk items rendered asChild: our id, highlight and aria-disabled win', () => {
    expect(code).toMatch(/<CommandItem\s+key=\{key\}\s+asChild\s+value=\{key\}\s+onSelect=\{\(\) => activate\(key\)\}/);
    expect(code).toMatch(/id=\{optionDomId\(option\)\}\s+role="option"\s+aria-selected=\{key === resolved\}\s+aria-disabled=\{disabled \|\| undefined\}\s+data-selected=\{key === resolved\}/);
    expect(code).toContain("className={cn('max-sm:min-h-11', disabled && 'cursor-not-allowed')}");
  });

  it('the row: ✓ kept in place (invisible), sr-only « — wybrano» on the picked one, reason as the second line, badge on the right', () => {
    expect(code).toContain("picked ? 'text-brand' : 'invisible'");
    expect(code).toContain("{picked ? <span className=\"sr-only\">{` ${t('selectedSr')}`}</span> : null}");
    expect(code).toContain('const second = disabled ? option.disabledReason : option.description;');
    expect(code).toContain("<span className=\"block truncate text-xs text-text-sub\">{second}</span>");
    expect(code).toContain("<span className={cn('ml-auto shrink-0', twoLine && 'self-start')}>{option.badge}</span>");
    expect(code).toContain("<span className={cn('block truncate', disabled && 'text-text-sub')} title={option.label}>");
  });

  it('the search field is the combobox, named by the field label (not cmdk’s hidden label)', () => {
    expect(code).toMatch(/<input\s+ref=\{inputRef\}\s+type="text"\s+role="combobox"\s+aria-expanded\s+aria-controls=\{listId\}\s+aria-activedescendant=\{activeDomId\}\s+aria-autocomplete="list"\s+aria-labelledby=\{labelId\}\s+autoComplete="off"/);
    expect(code).toContain('spellCheck={false}');
    expect(code).toContain("placeholder={searchPlaceholder ?? t('searchPlaceholder')}");
    expect(code).not.toContain('<CommandInput');
  });

  it('the list is labelled by the field; a click on a row keeps the focus in the search field', () => {
    expect(code).toMatch(/<CommandList\s+ref=\{listRef\}\s+aria-labelledby=\{labelId\}\s+onMouseDown=\{hasSearch \? \(e\) => e\.preventDefault\(\) : undefined\}\s+className="max-h-64 min-h-0 flex-1"/);
  });

  it('pinned rows on top with a separator; group headings from `group`', () => {
    expect(code).toMatch(/<CommandGroup>\{layout\.pinned\.map\(renderOption\)\}<\/CommandGroup>\s*<CommandSeparator \/>/);
    expect(code).toContain('heading={section.heading ?? undefined}');
  });

  it('status rows: loading (role=status), error + retry, empty, «Brak wyników dla „…”»', () => {
    expect(code).toMatch(/<div role="status" className=\{cn\('flex items-center justify-center gap-2', STATUS_ROW\)\}>\s*<Loader2 size=\{14\} aria-hidden className="animate-spin" \/>/);
    expect(code).toContain("{t('loadError')}");
    expect(code).toContain('<RotateCw size={14} aria-hidden className="shrink-0" />');
    expect(code).toContain("{emptyText ?? t('empty')}");
    expect(code).toContain("{t('noResults', { query: query.trim() })}");
    expect(code).toContain("const STATUS_ROW = 'py-6 text-center text-sm text-text-sub';");
  });

  it('the focus goes into the list on open (field, or the highlighted row without a field); the row stays in view', () => {
    expect(code).toContain('input.focus({ preventScroll: true });');
    expect(code).toContain('input.setSelectionRange(end, end);');
    expect(code).toContain('(row ?? root).focus({ preventScroll: true });');
    expect(code).toContain("tabIndex={rowTabIndex}");
    expect(code).toContain("document.getElementById(activeDomId)?.scrollIntoView({ block: 'nearest' });");
  });

  it('the polite region: mounted with the panel, speaks after 400 ms of silence', () => {
    expect(code).toContain('<div className="sr-only" aria-live="polite" aria-atomic="true">');
    expect(code).toContain('window.setTimeout(() => setSpoken(announceText), SEARCH_SELECT_ANNOUNCE_DELAY_MS);');
    expect(code).toContain('}, [announceText, query, options]);');
  });
});

describe('sources — the stage 3 primitives', () => {
  it('command.tsx: the group heading recipe is the CommandGroup default; GpsDeviceCombobox has no copy', () => {
    const command = read('./command.tsx');
    expect(command).toContain("className={cn('overflow-hidden text-text', GROUP_HEADING, className)}");
    expect(command).toContain('[&_[cmdk-group-heading]]:text-[11px]');
    const combobox = read('../gps/GpsDeviceCombobox.tsx');
    expect(combobox).not.toContain('GROUP_HEADING');
    expect(combobox).not.toContain('cmdk-group-heading]]');
  });

  it('Form.tsx: <FormField htmlFor> gives its label id="${htmlFor}-label" in both label layouts', () => {
    const form = read('../forms/Form.tsx');
    expect(form).toContain('return htmlFor ? `${htmlFor}-label` : undefined;');
    expect(form).toContain('const labelId = formFieldLabelId(htmlFor);');
    expect(form.match(/<FormLabel id=\{labelId\} htmlFor=\{htmlFor\} required=\{required\}/g)).toHaveLength(2);
  });

  it('MultiSelect.tsx: the lib/search rule over label + description (+ hidden keywords), no cmdk filter, order kept, search row always', () => {
    const multi = stripComments(read('./MultiSelect.tsx'));
    expect(multi).toContain('shouldFilter={false}');
    // docs/41 stage 5a — `keywords` (a country's code) searched, never shown.
    expect(multi).toContain('searchHaystack([o.label, o.description, ...(o.keywords ?? [])])');
    expect(multi).toContain('keywords?: readonly string[];');
    expect(multi).not.toMatch(/\{opt\.keywords/);
    expect(multi).toContain('sortedOptions.filter((_, i) => matchesSearch(haystacks[i] ?? [], search))');
    expect(multi).toContain('{visibleOptions.map((opt) => {');
    expect(multi).toContain('<CommandInput');
    expect(multi).toContain('return [...options].sort((a, b) => a.label.localeCompare(b.label));');
  });
});

describe('sources — GpsMountDialog.tsx: the vehicle on <SearchSelect onSearch> (§20.9.3)', () => {
  const code = stripComments(read('../gps/GpsMountDialog.tsx'));

  it('the old inline picker is gone; the server mode feeds the api query', () => {
    expect(code).not.toContain('VehiclePicker');
    expect(code).not.toContain('<Popover');
    expect(code).toContain('<SearchSelect');
    expect(code).toContain('onSearch={setVehicleQuery}');
    expect(code).toContain('const vehiclesQ = useMountableVehicles(vehicleQuery, { enabled: open });');
  });

  it('a form field through Controller: ref for the focus on error, the label id for the name', () => {
    expect(code).toContain('ref={field.ref}');
    expect(code).toContain('id="gps-mount-vehicle"');
    expect(code).toContain('<FormLabel id="gps-mount-vehicle-label" htmlFor="gps-mount-vehicle" required>');
    expect(code).toContain('onBlur={field.onBlur}');
  });

  it('loading keeps the previous rows; a failed load offers «Spróbuj ponownie»', () => {
    expect(code).toContain('loading={vehiclesQ.isFetching}');
    expect(code).toContain('error={vehiclesQ.isError && !vehiclesQ.isFetching && vehicleItems.length === 0}');
    expect(code).toContain('onRetry={() => void vehiclesQ.refetch()}');
  });

  it('the texts stay gpsDevices.mount.*; the error first in aria-describedby, then the no-umowa hint', () => {
    expect(code).toContain("placeholder={t('mount.vehiclePlaceholder')}");
    expect(code).toContain("searchPlaceholder={t('mount.vehicleSearch')}");
    expect(code).toContain("emptyText={t('mount.noVehicles')}");
    expect(code).toContain('[vehicleMessage ? errorId : null, vehicle && !vehicle.hasApprovedGpsContract ? hintId : null]');
  });

  it('a row without an approved umowa: AlertTriangle + sr text in the badge slot', () => {
    expect(code).toMatch(/badge: vehicle\.hasApprovedGpsContract \? undefined : \(\s*<span title=\{text\.noAgreement\}>\s*<AlertTriangle size=\{12\} aria-hidden className="text-warning-dark dark:text-warning" \/>\s*<span className="sr-only">\{text\.noAgreement\}<\/span>/);
    expect(code).toContain('render: <VehicleOption vehicle={vehicle} />,');
  });
});
