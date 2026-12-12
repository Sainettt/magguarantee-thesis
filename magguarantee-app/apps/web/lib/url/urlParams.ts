// Filters in the address bar (docs/14 §27.15.2, docs/42 stage 3): the pure
// builder of the next query string from the current one and a patch, and the
// one browser write the carrier lists use.
//
// The write is `window.history.replaceState` — the «Moja opieka» precedent
// (docs/14 §25.5), not `router.replace`: Next 15 syncs `useSearchParams` from
// it, no RSC round trip per change (a `router.replace` would wait for the
// server before the vehicle card opens), no history entry, no scroll jump.
// The base is the LIVE address (`window.location`), so two writes in a row —
// the debounced search term and a status pick — never overwrite each other
// with a stale `useSearchParams` snapshot.
//
// `withUrlParams` is framework-free and unit-tested (`urlParams.test.ts`).

/** A patch: a string sets the parameter, `null` / `undefined` / blank removes it. */
export type UrlParamsPatch = Readonly<Record<string, string | null | undefined>>;

/**
 * `search` (a `location.search` / `URLSearchParams#toString()`, with or
 * without its «?») with `patch` applied; every other parameter kept in its
 * place. Empty values never stay in the address (§27.15.2). Returns `''` or
 * `?…`.
 */
export function withUrlParams(search: string, patch: UrlParamsPatch): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(patch)) {
    if (value == null || value.trim() === '') params.delete(key);
    else params.set(key, value);
  }
  const qs = params.toString();
  return qs === '' ? '' : `?${qs}`;
}

/**
 * Applies `patch` to the address bar in place (`history.replaceState`; Next
 * keeps its own history state and re-renders `useSearchParams` readers). A
 * no-op on the server and when nothing changes.
 */
export function replaceUrlParams(patch: UrlParamsPatch): void {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  const next = `${pathname}${withUrlParams(search, patch)}${hash}`;
  if (next !== `${pathname}${search}${hash}`) {
    window.history.replaceState(null, '', next);
  }
}
