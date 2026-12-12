'use client';

// <MultiSelect> — reusable "pick many from a list" control.
// docs/14 § Phase 5.2. Built on <Popover> + <Command> (cmdk) so the open
// list has real listbox semantics (arrow-key nav, type-ahead, aria-selected).
//
// Generic: it knows nothing about countries. The «Kraje» field in the vehicle
// Sheet is just <MultiSelect options={countryOptions} … />. Any future
// multi-pick field reuses it.
//
// Selected values render two synced ways: removable chips inside the closed
// trigger, and ticked rows in the open list. Removing works via the chip `x`,
// via un-ticking a row, and (nice-to-have) via Backspace on an empty search.
//
// Search (docs/14 Phase 5 §2.3 amendment 2026-12-01, docs/41 п. 6): the common
// rule of `lib/search/` over `label` + `description` (+ the hidden
// `keywords`, docs/41 stage 5a) — case and diacritics
// ignored, every word a substring, glued twins — instead of cmdk's fuzzy
// filter («pl» no longer finds «Polska» by scattered letters, rows are no
// longer re-ranked). The order stays the (sorted) option order. The search
// row is always there (the `<SearchSelect>` SS1 threshold does not apply).

import { Check, ChevronDown, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  type PopoverCloseReason,
} from '@/components/ui/Popover';
import { matchesSearch, normalizeSearch, searchHaystack } from '@/lib/search/searchText';
import { cn } from '@/lib/utils';

export interface MultiSelectOption {
  value: string;
  label: string;
  /**
   * Optional second line of the row in the OPEN list (docs/14 Phase 5.2 §2.5,
   * 2026-11-12 — e.g. «obecnie: 1.2.3» of a planista). Not shown in the trigger
   * chip, not used for sorting; searched with the label (2026-12-01, §26.7);
   * part of the row text, so a screen reader reads it with the label.
   */
  description?: string;
  /**
   * Hidden search texts (docs/41 stage 5a, Phase 5 §2.5) — searched like
   * `description`, never shown. A country passes its code here («PL», «DE»)
   * when the label does not carry it (`countryCodeKeywords`).
   */
  keywords?: readonly string[];
}

export interface MultiSelectProps {
  /** Caller-supplied, already-localised options. Sorted by label unless
   *  `sort={false}`. */
  options: MultiSelectOption[];
  /** Selected `value`s. */
  value: string[];
  /** Emits the next array on toggle / remove. */
  onChange: (next: string[]) => void;
  /** Sort options alphabetically by localised label. Default `true`. */
  sort?: boolean;
  disabled?: boolean;
  /** Closed-trigger placeholder when nothing is selected. */
  placeholder?: string;
  /** Popover search-field placeholder. */
  searchPlaceholder?: string;
  /** Shown when the search yields no matches. */
  emptyText?: string;
  /** Per-chip remove-button aria-label builder. */
  removeAriaLabel?: (label: string) => string;
  /** Visually-hidden SR summary, e.g. "Selected 3". */
  selectionSummary?: (count: number) => string;
  /** Wired to the field for htmlFor / aria. */
  id?: string;
  /** `aria-describedby` of the trigger (e.g. the «Do uzupełnienia» badge, docs/14 §19.10.1). */
  describedBy?: string;
  /** Mirrors RHF onBlur so the field registers as touched. */
  onBlur?: () => void;
}

export function MultiSelect({
  options,
  value,
  onChange,
  sort = true,
  disabled = false,
  placeholder,
  searchPlaceholder,
  emptyText,
  removeAriaLabel,
  selectionSummary,
  id,
  describedBy,
  onBlur,
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const listId = useId();

  const sortedOptions = useMemo(() => {
    if (!sort) return options;
    return [...options].sort((a, b) => a.label.localeCompare(b.label));
  }, [options, sort]);

  // Selected chips follow the (sorted) option order so they don't jump
  // around as the user picks.
  const selectedOptions = useMemo(
    () => sortedOptions.filter((o) => value.includes(o.value)),
    [sortedOptions, value],
  );

  // The rows left by the search (`lib/search/`, docs/14 §26.7) — in the
  // sorted order, never re-ranked.
  const haystacks = useMemo(
    () => sortedOptions.map((o) => searchHaystack([o.label, o.description, ...(o.keywords ?? [])])),
    [sortedOptions],
  );
  const visibleOptions = useMemo(
    () =>
      normalizeSearch(search) === ''
        ? sortedOptions
        : sortedOptions.filter((_, i) => matchesSearch(haystacks[i] ?? [], search)),
    [sortedOptions, haystacks, search],
  );

  const toggle = (optionValue: string) => {
    if (value.includes(optionValue)) {
      onChange(value.filter((v) => v !== optionValue));
    } else {
      onChange([...value, optionValue]);
    }
  };

  const removeLast = () => {
    if (value.length === 0) return;
    onChange(value.slice(0, -1));
  };

  const triggerRef = useRef<HTMLButtonElement>(null);

  const handleOpenChange = (next: boolean, reason?: PopoverCloseReason) => {
    setOpen(next);
    if (!next) {
      setSearch('');
      onBlur?.();
      // The search row holds the focus while open (autoFocus); Esc hands it
      // back to the trigger, as <SearchSelect> does. A click outside leaves it
      // where the user clicked.
      if (reason === 'escape') triggerRef.current?.focus();
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverAnchor>
        <button
          type="button"
          id={id}
          role="combobox"
          ref={triggerRef}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          aria-describedby={describedBy}
          aria-label={
            selectionSummary ? selectionSummary(value.length) : undefined
          }
          disabled={disabled}
          onClick={() => !disabled && setOpen((o) => !o)}
          className={cn(
            'flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-[10px]',
            'border border-border bg-input px-2 py-1.5 text-sm text-left',
            'cursor-pointer transition-colors',
            'hover:border-brand-200',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
            open && 'border-brand',
            disabled && 'cursor-not-allowed opacity-50 hover:border-border',
          )}
        >
          {selectedOptions.length === 0 ? (
            <span className="text-text-sub">{placeholder}</span>
          ) : (
            selectedOptions.map((opt) => (
              <span
                key={opt.value}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm border border-border',
                  'bg-card pl-2 pr-1 py-0.5 text-xs font-medium text-text',
                )}
              >
                <span className="whitespace-nowrap">{opt.label}</span>
                <span
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  aria-label={
                    removeAriaLabel
                      ? removeAriaLabel(opt.label)
                      : `Remove ${opt.label}`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!disabled) toggle(opt.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!disabled) toggle(opt.value);
                    }
                  }}
                  className={cn(
                    'inline-flex h-4 w-4 items-center justify-center rounded-full',
                    'text-text-sub hover:bg-danger-bg hover:text-danger',
                    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand',
                  )}
                >
                  <X size={12} aria-hidden />
                </span>
              </span>
            ))
          )}
          <ChevronDown
            size={16}
            aria-hidden
            className={cn(
              'ml-auto shrink-0 text-text-sub transition-transform',
              open && 'rotate-180',
            )}
          />
        </button>
      </PopoverAnchor>

      <PopoverContent className="w-[--radix-popover-trigger-width] p-0">
        <Command
          // The rows are filtered above (`visibleOptions`), not by cmdk's fuzzy
          // scorer, which also re-ranked them; cmdk drives the keyboard and the
          // active row, and still highlights the first row after each keystroke.
          shouldFilter={false}
          loop
        >
          <CommandInput
            // docs/41 §6.1 п. 3 — like <SearchSelect>: the search row takes the
            // focus on open, on every device (one UI).
            autoFocus
            placeholder={searchPlaceholder}
            value={search}
            onValueChange={setSearch}
            onKeyDown={(e) => {
              // Backspace on an empty search removes the last-added chip
              // (combobox convention).
              if (e.key === 'Backspace' && search === '') {
                removeLast();
              }
            }}
          />
          <CommandList id={listId}>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {visibleOptions.map((opt) => {
                const checked = value.includes(opt.value);
                return (
                  <CommandItem
                    key={opt.value}
                    value={opt.label}
                    onSelect={() => toggle(opt.value)}
                    aria-selected={checked}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border',
                        // Two-line row: align the box with the label line.
                        opt.description && 'mt-0.5 self-start',
                        checked
                          ? 'border-brand bg-brand text-white'
                          : 'border-border bg-input',
                      )}
                    >
                      {checked && <Check size={12} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{opt.label}</span>
                      {opt.description && (
                        <span className="block text-xs text-text-sub">
                          {opt.description}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
