// The twelve document types — one (kind, category) pair each — and the ONE
// place their labels are looked up (docs/14 §19.4 C.4: «Podpisi видов —
// `opieka.documents.category.*` / `type.*` (словарь один)»).
//
// Used by the «Dokumenty» tab catalog (`carrierDocumentsModel.ts`, the card
// titles) and by the «Weryfikacja dokumentów» queue (the «Rodzaj dokumentu»
// filter, the «Dokument» column, the toasts). Keys are relative to the
// `opieka.documents` namespace:
//
//   carrier  → `category.<category>`  (Ubezpieczenie/OCP, Licencja, …)
//   vehicle  → `type.gps` / `type.agreement`
//   trailer  → `type.cert_xl`
//   driver   → `type.driverAdr`        (the key predates the rework)

import {
  expiryRuleFor,
  type DocumentCategoryOf,
  type DocumentExpiryRule,
  type DocumentKind,
} from '@magguarantee/shared';

/** One document type — the API `kind` (attachment table) + its category. */
export type DocumentTypeRef = {
  [K in DocumentKind]: { kind: K; category: DocumentCategoryOf<K> };
}[DocumentKind];

/**
 * `DOCUMENT_EXPIRY_RULE` of a type — what «Ważny do» prints: «brak daty» /
 * «—» for a missing date, always «—» for an undated type (rule `none`: CEIDG /
 * KRS / the foreign register, umowa GPS / porozumienie since 2026-11-12, certyfikat XL since
 * 2026-11-23).
 */
export function documentTypeExpiryRule(ref: DocumentTypeRef): DocumentExpiryRule {
  switch (ref.kind) {
    case 'carrier':
      return expiryRuleFor('carrier', ref.category);
    case 'vehicle':
      return expiryRuleFor('vehicle', ref.category);
    case 'trailer':
      return expiryRuleFor('trailer', ref.category);
    case 'driver':
      return expiryRuleFor('driver', ref.category);
  }
}

/** `opieka.documents.*` key of a type's label. */
export function documentTypeTitleKey(ref: DocumentTypeRef): string {
  switch (ref.kind) {
    case 'carrier':
      return `category.${ref.category}`;
    case 'vehicle':
      return `type.${ref.category}`;
    case 'trailer':
      return 'type.cert_xl';
    case 'driver':
      return 'type.driverAdr';
  }
}

/** The four groups of the «Rodzaj dokumentu» filter (C.4). */
export type DocumentTypeGroupId = 'company' | 'vehicles' | 'trailers' | 'drivers';

export interface DocumentTypeGroup {
  id: DocumentTypeGroupId;
  /**
   * Full i18n key of the group heading — `opieka.documents.group.company`
   * for the company group, the SHORT forms of `documentVerification.filters.*`
   * for the fleet groups («Dokumenty ciągników» is redundant inside a
   * document-type select, C.4).
   */
  labelKey: string;
  types: readonly DocumentTypeRef[];
}

/**
 * C.4 order: OCP, Licencja, KREPTD, CEIDG, KRS, Rejestr zagraniczny (2026-11-25,
 * docs/14 §19.18.6), Ubezpieczenie kabotażowe DE,
 * Inne / Umowa GPS, Porozumienie / Certyfikat XL / Świadectwo ADR kierowcy.
 * (The company order differs from `DOCUMENT_CATEGORIES.carrier`, which follows
 * the database enum.)
 */
export const DOCUMENT_TYPE_GROUPS: readonly DocumentTypeGroup[] = [
  {
    id: 'company',
    labelKey: 'opieka.documents.group.company',
    types: [
      { kind: 'carrier', category: 'insurance' },
      { kind: 'carrier', category: 'license' },
      { kind: 'carrier', category: 'kreptd' },
      { kind: 'carrier', category: 'ceidg' },
      { kind: 'carrier', category: 'krs' },
      { kind: 'carrier', category: 'foreign' },
      { kind: 'carrier', category: 'cabotage_de_insurance' },
      { kind: 'carrier', category: 'other' },
    ],
  },
  {
    id: 'vehicles',
    labelKey: 'documentVerification.filters.groupFleetVehicles',
    types: [
      { kind: 'vehicle', category: 'gps' },
      { kind: 'vehicle', category: 'agreement' },
    ],
  },
  {
    id: 'trailers',
    labelKey: 'documentVerification.filters.groupFleetTrailers',
    types: [{ kind: 'trailer', category: 'cert_xl' }],
  },
  {
    id: 'drivers',
    labelKey: 'documentVerification.filters.groupFleetDrivers',
    types: [{ kind: 'driver', category: 'adr' }],
  },
];

/** Every type, in filter order. */
export const DOCUMENT_TYPES: readonly DocumentTypeRef[] = DOCUMENT_TYPE_GROUPS.flatMap(
  (g) => g.types,
);

/**
 * The filter value / `?kind=` value of a type: `<kind>.<category>`, e.g.
 * `vehicle.gps`. A dot needs no URL escaping and cannot appear in a kind or a
 * category.
 */
export function documentTypeValue(ref: DocumentTypeRef): string {
  return `${ref.kind}.${ref.category}`;
}

const BY_VALUE: ReadonlyMap<string, DocumentTypeRef> = new Map(
  DOCUMENT_TYPES.map((ref) => [documentTypeValue(ref), ref]),
);

/** The type behind a `?kind=` value; `null` for a missing / unknown one. */
export function parseDocumentTypeValue(
  raw: string | null | undefined,
): DocumentTypeRef | null {
  if (!raw) return null;
  return BY_VALUE.get(raw) ?? null;
}
