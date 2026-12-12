// Pure model of the «Weryfikacja dokumentów» queue (docs/14 §19.4 C.4, C.5,
// C.8; C.2 for the nav pill). React-free so `verificationQueue.test.ts` pins
// it; <DocumentVerificationView> only renders it.
//
// Filtering happens HERE, on the client: the page fetches the whole queue once
// (`GET /document-verification` without parameters — every pending file of
// every carrier, oldest first, no pagination) because the «Przewoźnik» options
// are «carriers WITH pending files» and need the whole list anyway; the queue
// is bounded by the pace of manual verification (docs/13).
//
// Filter state lives in the URL (§15.2) so a filtered view can be forwarded:
//   ?carrier=<login>          — one carrier (its login: readable in a link, and
//                               a label for the option even after its last
//                               file left the queue)
//   ?kind=<kind>.<category>   — one of the 11 document types (`documentTypes.ts`)

import {
  formatVehicleLabel,
  type DocumentUploader,
  type DocumentVerificationCarrier,
  type DocumentVerificationCount,
  type DocumentVerificationItem,
  type DocumentVerificationList,
} from '@magguarantee/shared';

import {
  documentTypeTitleKey,
  documentTypeValue,
  parseDocumentTypeValue,
  type DocumentTypeRef,
} from './documentTypes';

// ─── Identity ─────────────────────────────────────────────

/** Stable row key: attachment ids are unique per table only, so the kind is part of it. */
export function verificationItemKey(item: {
  kind: DocumentVerificationItem['kind'];
  attachmentId: string;
}): string {
  return `${item.kind}:${item.attachmentId}`;
}

/** The document type of a queue item. */
export function itemDocumentType(item: DocumentVerificationItem): DocumentTypeRef {
  switch (item.kind) {
    case 'carrier':
      return { kind: 'carrier', category: item.category };
    case 'vehicle':
      return { kind: 'vehicle', category: item.category };
    case 'trailer':
      return { kind: 'trailer', category: item.category };
    case 'driver':
      return { kind: 'driver', category: item.category };
  }
}

// ─── URL filters (§15.2) ──────────────────────────────────

export const VERIFICATION_CARRIER_PARAM = 'carrier';
export const VERIFICATION_KIND_PARAM = 'kind';

export interface VerificationFilters {
  /** Carrier login, `null` = «Wszyscy przewoźnicy». */
  carrier: string | null;
  /** Document type, `null` = «Wszystkie dokumenty». */
  type: DocumentTypeRef | null;
}

/** Anything with `get` — `URLSearchParams` / Next's `ReadonlyURLSearchParams`. */
export interface SearchParamsLike {
  get(name: string): string | null;
  toString(): string;
}

/**
 * The filters a URL asks for. A blank carrier and an unknown type are ignored
 * (a hand-edited link degrades to the unfiltered queue instead of failing).
 */
export function parseVerificationFilters(params: SearchParamsLike): VerificationFilters {
  const carrier = params.get(VERIFICATION_CARRIER_PARAM)?.trim() ?? '';
  return {
    carrier: carrier === '' ? null : carrier,
    type: parseDocumentTypeValue(params.get(VERIFICATION_KIND_PARAM)),
  };
}

export function hasVerificationFilters(filters: VerificationFilters): boolean {
  return filters.carrier !== null || filters.type !== null;
}

/**
 * The URL after changing some filters (`undefined` = keep, `null` = clear).
 * Unrelated parameters are kept; no dangling `?`. One call can set or clear
 * both filters — «Wyczyść filtry» must not do two navigations off the same
 * stale `searchParams` (the race §15.2 describes).
 */
export function verificationFiltersHref(
  pathname: string,
  current: SearchParamsLike,
  patch: { carrier?: string | null; type?: DocumentTypeRef | null },
): string {
  const next = new URLSearchParams(current.toString());
  if (patch.carrier !== undefined) {
    if (patch.carrier) next.set(VERIFICATION_CARRIER_PARAM, patch.carrier);
    else next.delete(VERIFICATION_CARRIER_PARAM);
  }
  if (patch.type !== undefined) {
    if (patch.type) next.set(VERIFICATION_KIND_PARAM, documentTypeValue(patch.type));
    else next.delete(VERIFICATION_KIND_PARAM);
  }
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

// ─── «Przewoźnik» options (C.4) ───────────────────────────

export interface CarrierFilterOption {
  /** The filter value / `?carrier=` value. */
  login: string;
  /** `name ?? login` — the `{name}` of `filters.carrierOption`. */
  label: string;
  /** Pending files of the carrier in the queue — the `{count}`. */
  count: number;
}

const collator = new Intl.Collator('pl', { sensitivity: 'base' });

/**
 * Carriers that HAVE pending files, «{name} ({count})», sorted by name (then
 * login). A carrier named in the URL but absent from the queue (its last file
 * was just decided, or a forwarded link went stale) keeps an option of its own
 * with count 0 — otherwise the native select would show «Wszyscy przewoźnicy»
 * over a filtered, empty list.
 */
export function carrierFilterOptions(
  items: readonly DocumentVerificationItem[],
  selected: string | null,
): CarrierFilterOption[] {
  const byLogin = new Map<string, CarrierFilterOption>();
  for (const item of items) {
    const existing = byLogin.get(item.carrier.login);
    if (existing) existing.count += 1;
    else {
      byLogin.set(item.carrier.login, {
        login: item.carrier.login,
        label: item.carrier.name ?? item.carrier.login,
        count: 1,
      });
    }
  }
  if (selected !== null && !byLogin.has(selected)) {
    byLogin.set(selected, { login: selected, label: selected, count: 0 });
  }
  return [...byLogin.values()].sort(
    (a, b) => collator.compare(a.label, b.label) || collator.compare(a.login, b.login),
  );
}

// ─── Rows ─────────────────────────────────────────────────

/** The rows the filters keep, in the queue's own order (oldest first, C.5). */
export function filterVerificationQueue(
  items: readonly DocumentVerificationItem[],
  filters: VerificationFilters,
): DocumentVerificationItem[] {
  const typeValue = filters.type ? documentTypeValue(filters.type) : null;
  return items.filter(
    (item) =>
      (filters.carrier === null || item.carrier.login === filters.carrier) &&
      (typeValue === null || documentTypeValue(itemDocumentType(item)) === typeValue),
  );
}

/**
 * Which empty state the table shows (C.8): `queue` — nothing waits at all
 * (neutral, no action; shown even with a filter set, it is the more useful
 * answer); `filtered` — the filters hide every file («Brak wyników» +
 * «Wyczyść filtry»); `null` — there are rows.
 */
export function verificationEmptyKind(
  queueLength: number,
  visibleLength: number,
  filtersSet: boolean,
): 'queue' | 'filtered' | null {
  if (visibleLength > 0) return null;
  if (queueLength === 0 || !filtersSet) return 'queue';
  return 'filtered';
}

// ─── Cell text (C.5) ──────────────────────────────────────

/** «Przewoźnik» cell: `name ?? login`, the mono login below only when a name exists. */
export function carrierCell(carrier: DocumentVerificationCarrier): {
  primary: string;
  login: string | null;
} {
  return carrier.name
    ? { primary: carrier.name, login: carrier.login }
    : { primary: carrier.login, login: null };
}

/** The `{name}` of «przez {name}»; `null` (no line) for a seed / legacy row. */
export function uploaderName(uploadedBy: DocumentUploader | null): string | null {
  if (!uploadedBy) return null;
  return uploadedBy.name ?? uploadedBy.login;
}

/** Full i18n key + values of the «Dokument» cell's second line. */
export type EntityLine =
  | { key: 'documentVerification.entity.company'; values: Record<string, never> }
  | { key: 'documentVerification.entity.vehicle'; values: { vehicle: string } }
  | { key: 'documentVerification.entity.trailer'; values: { plate: string } }
  | { key: 'documentVerification.entity.driver'; values: { name: string } };

export function entityLine(item: DocumentVerificationItem): EntityLine {
  switch (item.entity.kind) {
    case 'vehicle':
      // «Ciągnik WX 11113 · 117»: the plate first, every viewer.
      return {
        key: 'documentVerification.entity.vehicle',
        values: {
          vehicle: formatVehicleLabel({
            plateNumber: item.entity.registration,
            sideNumber: item.entity.sideNumber,
          }),
        },
      };
    case 'trailer':
      return { key: 'documentVerification.entity.trailer', values: { plate: item.entity.registration } };
    case 'driver':
      return { key: 'documentVerification.entity.driver', values: { name: item.entity.fullName } };
    default:
      return { key: 'documentVerification.entity.company', values: {} };
  }
}

/** Full i18n key of the type label (`opieka.documents.*`, the one dictionary). */
export function documentTypeLabelKey(item: DocumentVerificationItem): string {
  return `opieka.documents.${documentTypeTitleKey(itemDocumentType(item))}`;
}

/**
 * The `{document}` of the aria-labels, the toasts and the reject dialog
 * description: «Umowa GPS (Ciągnik WX 11113)» for a fleet file, the bare type
 * «Ubezpieczenie/OCP» for a company file («(Dokument firmowy)» adds nothing
 * next to the carrier name). Matches the C.7 mock-up.
 */
export function composeDocumentLabel(
  item: DocumentVerificationItem,
  typeLabel: string,
  entityLabel: string,
): string {
  return item.entity.kind === 'company' ? typeLabel : `${typeLabel} (${entityLabel})`;
}

// ─── Nav pill (C.2) ───────────────────────────────────────

/** The pill's number, or `null` = no pill (still loading, disabled, or zero). */
export function pendingPillCount(data: DocumentVerificationCount | undefined): number | null {
  if (!data || data.pending <= 0) return null;
  return data.pending;
}

// ─── Cache updates after a decision ───────────────────────

/**
 * The queue without the decided file. `removed` is false when the file was no
 * longer there (a refetch beat the response) — then the count must not be
 * decremented a second time.
 */
export function withoutQueueItem(
  list: DocumentVerificationList | undefined,
  key: string,
): { list: DocumentVerificationList | undefined; removed: boolean } {
  if (!list) return { list, removed: false };
  const items = list.items.filter((item) => verificationItemKey(item) !== key);
  if (items.length === list.items.length) return { list, removed: false };
  return { list: { items, total: Math.max(0, list.total - 1) }, removed: true };
}

/** The pill count after one file left the queue. */
export function decrementPending(
  count: DocumentVerificationCount | undefined,
): DocumentVerificationCount | undefined {
  if (!count) return count;
  return { pending: Math.max(0, count.pending - 1) };
}
