// docs/33 decisions 26 + 32, docs/14 §22 — the status filter of the admin
// «Wyjazdy» list (`/employee/delegations`). Next to the plain statuses it
// offers «Anulowane automatycznie»: the admin gets no auto-cancel e-mail, so
// this is how he finds what to restore.
//
// URL state (§15.2 — `router.replace`, the query string is the source of truth):
//
//   ?status=<DelegationStatus>                     one status
//   ?status=anulowany&cancelReason=auto_stale      «Anulowane automatycznie»
//
// It maps 1:1 onto the api filter. `cancelReason=auto_stale` alone would also
// return restored (`zgloszony`) wyjazdy — they keep their `cancelReason`
// (decision 18) — hence always together with `status=anulowany`.
//
// Lenient: an unknown / hand-edited value degrades to «all statuses» instead
// of a 400 from the strict api schema. Framework-free (`adminStatusFilter.test.ts`).

import {
  DelegationStatusSchema,
  type DelegationFilters,
  type DelegationStatus,
} from '@magguarantee/shared';

/** The select value of «Anulowane automatycznie» (never sent to the api). */
export const AUTO_CANCELLED_FILTER = 'anulowany_auto' as const;

/** `''` = every status. */
export type AdminDelegationStatusFilter =
  | ''
  | DelegationStatus
  | typeof AUTO_CANCELLED_FILTER;

export const ADMIN_DELEGATION_PARAM = {
  status: 'status',
  cancelReason: 'cancelReason',
} as const;

/** Anything with `get` — `URLSearchParams` and Next's `ReadonlyURLSearchParams`. */
interface ParamReader {
  get(name: string): string | null;
}

/** URL → select value. */
export function parseAdminDelegationStatusFilter(
  params: ParamReader,
): AdminDelegationStatusFilter {
  const parsed = DelegationStatusSchema.safeParse(
    params.get(ADMIN_DELEGATION_PARAM.status),
  );
  if (!parsed.success) return '';
  if (
    parsed.data === 'anulowany' &&
    params.get(ADMIN_DELEGATION_PARAM.cancelReason) === 'auto_stale'
  ) {
    return AUTO_CANCELLED_FILTER;
  }
  return parsed.data;
}

/** Select value → the api filter fields. */
export function adminDelegationStatusQuery(
  filter: AdminDelegationStatusFilter,
): Pick<DelegationFilters, 'status' | 'cancelReason'> {
  if (filter === AUTO_CANCELLED_FILTER) {
    return { status: 'anulowany', cancelReason: 'auto_stale' };
  }
  return filter ? { status: filter } : {};
}

/**
 * Select value → a NEW query string: the two params are rewritten, every other
 * param of `current` is kept.
 */
export function withAdminDelegationStatusFilter(
  current: string | URLSearchParams,
  filter: AdminDelegationStatusFilter,
): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete(ADMIN_DELEGATION_PARAM.status);
  next.delete(ADMIN_DELEGATION_PARAM.cancelReason);
  const query = adminDelegationStatusQuery(filter);
  if (query.status) next.set(ADMIN_DELEGATION_PARAM.status, query.status);
  if (query.cancelReason) {
    next.set(ADMIN_DELEGATION_PARAM.cancelReason, query.cancelReason);
  }
  return next;
}
