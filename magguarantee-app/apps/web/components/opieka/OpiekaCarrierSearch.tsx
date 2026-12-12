'use client';

// The «Moja opieka» carrier search row (docs/14 §25.2): the field — the
// `KontrolaFilters` recipe (§20.2.4), so the two tabs of the surface look the
// same — and, at its right (under it below `sm`), the visible «Pokazano N z M
// …» counter. Controlled: the term, its `?q=` mirror and the filtering live in
// `OpiekaView`; this row only reports changes.
//
// Reset (§25.5): the native «×» of `type="search"` (an `input` event → the
// same `onChange`) and Esc over a non-empty value (cleared here, `preventDefault`
// + `stopPropagation` — Esc closes nothing else; an empty field lets Esc
// through). The third path, «Wyczyść filtry» of the no-match state, is the
// host's and focuses the field through `inputRef`.
//
// a11y (§25.6): the visible counter is `aria-hidden`; the result is announced
// by an `sr-only` polite live region that is mounted together with the field
// (empty while there is nothing to say — a region already in the DOM is the
// one that gets read, W8 §24) and filled only after 400 ms without typing, so
// a screen reader says «Pokazano N z M …» once per pause, not per letter.

import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type KeyboardEvent, type Ref } from 'react';

import { Input } from '@/components/ui/Input';

/** Input silence before the live region speaks (§25.6). */
export const OPIEKA_SEARCH_ANNOUNCE_DELAY_MS = 400;

export interface OpiekaCarrierSearchProps {
  /** The term as typed. */
  query: string;
  onQueryChange: (value: string) => void;
  /** The field — for the host's «Wyczyść filtry» focus return. */
  inputRef?: Ref<HTMLInputElement>;
  /** `id` of the results region the field filters (`aria-controls`). */
  controlsId: string;
  /** `id` of the field. */
  inputId?: string;
  /** «Pokazano N z M …» — `null` hides the counter and empties the live region. */
  count: { shown: number; total: number } | null;
}

export function OpiekaCarrierSearch({
  query,
  onQueryChange,
  inputRef,
  controlsId,
  inputId,
  count,
}: OpiekaCarrierSearchProps) {
  const t = useTranslations('opieka.search');
  const countText = count ? t('count', count) : '';

  // Restarted by every keystroke (`query`) and by every change of the result
  // (`countText`, e.g. the deferred grid catching up): the region gets the
  // text only once both have been still for 400 ms. Setting the same text
  // again is a no-op, so an unchanged result is not repeated.
  const [announced, setAnnounced] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(
      () => setAnnounced(countText),
      OPIEKA_SEARCH_ANNOUNCE_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [query, countText]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape' || query === '') return;
    e.preventDefault();
    e.stopPropagation();
    onQueryChange('');
  };

  return (
    <>
      <div
        role="search"
        aria-label={t('ariaLabel')}
        className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3"
      >
        <div className="relative w-full sm:max-w-xs">
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-sub"
          />
          <Input
            ref={inputRef}
            id={inputId}
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('placeholder')}
            aria-label={t('label')}
            aria-controls={controlsId}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="pl-9"
          />
        </div>
        {count ? (
          <p className="text-sm text-text-sub tabular-nums" aria-hidden>
            {countText}
          </p>
        ) : null}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announced}
      </p>
    </>
  );
}
