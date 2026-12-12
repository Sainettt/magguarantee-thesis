// docs/14 §22.7 (docs/33 stage 5b) — `/carrier/delegations?open={id}`: the
// carrier trip list opens that trip's card on load («Pokaż wyjazd» in
// `<LateDelegationDialog>`), and drops the param when the card closes so a
// reload or «back» does not pop it open again.
//
// docs/35 stage 6 — the same param on the eksport and weryfikator boards
// (`/eksport/delegations?open={id}`, `/weryfikator/delegations?open={id}`):
// the target of a Web Push click. The React side is
// `lib/hooks/useOpenDelegationParam.ts`; the decisions are the pure functions
// below (`openParamFetchId`, `resolveOpenParam`).
//
// Pure, framework-free, unit-tested (`openParam.test.ts`).

import { UuidSchema } from '@magguarantee/shared';

/** The query key. */
export const OPEN_DELEGATION_PARAM = 'open';

/** Raw value as `useSearchParams().get()` / a page's `searchParams` hand it over. */
export type OpenParamValue = string | string[] | null | undefined;

/**
 * The trip id to open, or `null` — missing, empty or not a UUID (a mangled
 * link must not fire `GET /delegations/:id` with garbage). A repeated key
 * resolves to its first value, like `URLSearchParams.get()`.
 */
export function parseOpenDelegationParam(raw: OpenParamValue): string | null {
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!value) return null;
  return UuidSchema.safeParse(value).success ? value : null;
}

/** «Pokaż wyjazd» target. */
export function delegationOpenHref(id: string): string {
  return `/carrier/delegations?${OPEN_DELEGATION_PARAM}=${encodeURIComponent(id)}`;
}

/**
 * The same URL without `open` (every other param kept, in order) — for
 * `router.replace` when the card closes. `pathname` alone when nothing is left.
 */
export function hrefWithoutOpenParam(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  params.delete(OPEN_DELEGATION_PARAM);
  const rest = params.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}

/**
 * The id to read alone (`GET /delegations/:id`), or `null`. Only once the
 * board's list has answered (or failed) and the trip is not on it — not on
 * the first page, hidden by a status filter or the active-status default.
 */
export function openParamFetchId(input: {
  openId: string | null;
  items: readonly { id: string }[] | undefined;
  listSettled: boolean;
}): string | null {
  const { openId, items, listSettled } = input;
  if (!openId || !listSettled) return null;
  return items?.some((d) => d.id === openId) ? null : openId;
}

/** What to do with `?open` right now. */
export type OpenParamResolution<T> =
  | { kind: 'none' } // no param
  | { kind: 'drop' } // malformed, or the trip cannot be read (404, not visible): remove the param
  | { kind: 'wait' } // the list or the single read is still loading
  | { kind: 'open'; target: T };

/**
 * The trip comes from the list when it is there (its current status — a trip
 * that has moved on since the notification opens as it is now), otherwise
 * from the single read. A failed single read drops the param, like the
 * carrier list always did.
 */
export function resolveOpenParam<T extends { id: string }>(input: {
  raw: string | null;
  openId: string | null;
  items: readonly T[] | undefined;
  single: { data: T | undefined; isError: boolean };
}): OpenParamResolution<T> {
  const { raw, openId, items, single } = input;
  if (raw === null) return { kind: 'none' };
  if (openId === null) return { kind: 'drop' };
  const fromList = items?.find((d) => d.id === openId);
  if (fromList) return { kind: 'open', target: fromList };
  if (single.data && single.data.id === openId) return { kind: 'open', target: single.data };
  if (single.isError) return { kind: 'drop' };
  return { kind: 'wait' };
}
