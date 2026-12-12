'use client';

// A search field whose term lives in the address bar (docs/14 §27.15.2; the
// «Moja opieka» precedent §25.5): the field is local state seeded from the
// parameter on mount; the address follows it `delay` ms after the last
// keystroke, trimmed, and only from `minLength` characters (shorter or blank —
// the parameter leaves the address). A filter that reads the parameter (the
// server lists) sees the debounced value; a client-side filter can read
// `term` directly.
//
// An outside change of the parameter — «Wyczyść filtry», a link to the same
// route, back / forward — is taken over into the field; the echo of our own
// write (it reaches `useSearchParams` in a transition, possibly letters
// behind) is told apart by the last value we wrote.

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { searchTermParam } from '@/lib/carrier/listUrl';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { replaceUrlParams } from '@/lib/url/urlParams';

interface Options {
  /** The query parameter, e.g. `q`. */
  param: string;
  /** Characters (after trimming) before the term reaches the address. */
  minLength: number;
  /** Debounce of the address write, ms. */
  delay: number;
}

export interface UrlSearchTerm {
  /** What the field shows. */
  term: string;
  /** The field's `onChange`. */
  setTerm: (next: string) => void;
  /** Empties the field and the parameter at once (no debounce). */
  clear: () => void;
}

/** The parameter as it stands in the address right now (`''` without one). */
function liveParam(param: string): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get(param) ?? '';
}

export function useUrlSearchTerm({ param, minLength, delay }: Options): UrlSearchTerm {
  const searchParams = useSearchParams();
  const urlValue = searchParams.get(param) ?? '';
  const [term, setTermState] = useState(urlValue);
  // What our last write left in the address.
  const writtenRef = useRef(urlValue);
  const debounced = useDebouncedValue(term, delay);

  // The debounced term → the address.
  useEffect(() => {
    const value = searchTermParam(debounced, minLength) ?? '';
    if (value === liveParam(param)) return;
    writtenRef.current = value;
    replaceUrlParams({ [param]: value || null });
    // Only a new debounced term writes — never a change of the address itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  // An outside change of the address → the field.
  useEffect(() => {
    const live = liveParam(param);
    if (live === writtenRef.current) return;
    writtenRef.current = live;
    setTermState(live);
  }, [urlValue, param]);

  const clear = useCallback(() => {
    setTermState('');
    writtenRef.current = '';
    replaceUrlParams({ [param]: null });
  }, [param]);

  return { term, setTerm: setTermState, clear };
}
