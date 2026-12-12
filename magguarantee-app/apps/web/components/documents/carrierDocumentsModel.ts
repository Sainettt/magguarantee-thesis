// Pure model of the «Dokumenty» tab (docs/14 «Carrier „Dokumenty” tab» B.3,
// B.4a, B.5, B.5b) — the overview DTO flattened into the fixed catalog of
// document types, the one chip of each card, the Sheet columns and the entity
// picker of the upload footer. React-free so `carrierDocumentsModel.test.ts`
// pins it; <CarrierDocumentsTab> only renders it.
//
// Groups and cards (fixed order, B.3):
//   company  — insurance · license · kreptd · the registry card (CEIDG, KRS
//              or «Rejestr zagraniczny» by `registryKind` — the foreign one
//              carries the register country and line for its D4 line; a
//              non-clickable «Rejestr firmy» card while it is `null`) ·
//              cabotage_de_insurance · other
//   vehicles — gps · agreement   (no date since 2026-11-12 — rule `none`)
//   trailers — cert_xl
//   drivers  — adr
// There is no ADR group any more and no kabotaż on the vehicles.

import {
  daysToExpiry,
  effectiveDocument,
  expiryRuleFor,
  isRegistryCategory,
  type AlertSeverity,
  type CarrierAttachmentCategory,
  type CarrierDocFleetRefs,
  type CarrierDocumentsOverviewDto,
  type DocumentExpiryRule,
  type DocumentKind,
  type DocumentStatus,
  type VehicleLabelSource,
} from '@magguarantee/shared';
import type { ReactNode } from 'react';

import type { SearchSelectOption } from '@/components/ui/SearchSelect';
import { documentTypeTitleKey } from '@/lib/documents/documentTypes';
import { trailerOption, vehicleOption } from '@/lib/search/options/vehicleOption';

import type { DocumentEntityKind } from './carrierDocumentsAccess';

// ─── Rows and types ───────────────────────────────────────

/** One concrete file inside a type — a row of the Sheet table. */
export interface DocumentFileRow {
  /** The attachment id. */
  id: string;
  fileName: string;
  createdAt: string;
  expiresAt: string | null;
  status: DocumentStatus;
  rejectReason: string | null;
  /** Alert severity of the date — the api sets it for `approved` files only. */
  expirySeverity: AlertSeverity | null;
  /** Owning vehicle / trailer / driver id; `null` for a company file. */
  entityId: string | null;
  /** Registration plate / driver name; `''` for a company file. */
  entityLabel: string;
  /**
   * The tractor's side number (docs/32) — the secondary label of a vehicle row
   * (`<VehicleLabel>`), beside `entityLabel` (the plate); `null` when unset
   * and always `null` for a company / trailer / driver file.
   */
  entitySideNumber: string | null;
}

export type FleetDocumentCategory =
  | { entityKind: 'vehicle'; category: 'gps' | 'agreement' }
  | { entityKind: 'trailer'; category: 'cert_xl' }
  | { entityKind: 'driver'; category: 'adr' };

/** Which category of which owner a card stands for. */
export type DocumentTypeRef =
  | { entityKind: 'company'; category: CarrierAttachmentCategory }
  | FleetDocumentCategory;

/** One catalog card — one Sheet. */
export interface DocumentType {
  /** Stable key, `<entityKind>:<category>`. */
  key: string;
  ref: DocumentTypeRef;
  entityKind: DocumentEntityKind;
  /** Expiry rule of the category (`DOCUMENT_EXPIRY_RULE`). */
  rule: DocumentExpiryRule;
  /** i18n key of the card title, relative to `opieka.documents`. */
  titleKey: string;
  /** Every live file of the type, any status, newest first. */
  files: DocumentFileRow[];
  /** Distinct owning entities across `files` (for «· N ciągniki»). */
  entityCount: number;
  /** A mandatory company document without an approved file (`missingDocuments`). */
  missing: boolean;
  /**
   * The countdown chip may show — every dated type (rule ≠ `none`) except the
   * kabotaż insurance of a carrier with `cabotageDe` off (the alerts skip it
   * too, docs/30 §3 row 12). Never for CEIDG / KRS / the foreign register,
   * umowa GPS, porozumienie.
   */
  countdownEnabled: boolean;
  /**
   * The foreign register's country (ISO-2) and line — only on the company
   * `foreign` card; the tab renders them as the D4 line «Niemcy · HRB …»
   * (docs/14 §19.18.4). `null` on every other type.
   */
  registryForeign: { country: string | null; details: string | null } | null;
}

export type DocumentCatalogItem =
  | { kind: 'type'; type: DocumentType }
  /** The «Rejestr firmy» slot of a carrier without `registryKind` (B.3). */
  | { kind: 'registryUnset' };

export type DocumentGroupId = 'company' | 'vehicles' | 'trailers' | 'drivers';

export interface DocumentGroup {
  id: DocumentGroupId;
  items: DocumentCatalogItem[];
}

/** The attachment table (`DocumentKind`) a type's files live in. */
export function documentKindOf(entityKind: DocumentEntityKind): DocumentKind {
  return entityKind === 'company' ? 'carrier' : entityKind;
}

/** The group of an owner kind. */
export function groupOf(entityKind: DocumentEntityKind): DocumentGroupId {
  switch (entityKind) {
    case 'vehicle':
      return 'vehicles';
    case 'trailer':
      return 'trailers';
    case 'driver':
      return 'drivers';
    default:
      return 'company';
  }
}

const byNewest = (a: DocumentFileRow, b: DocumentFileRow): number =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);

function lifecycle(e: {
  fileName: string;
  createdAt: string;
  expiresAt: string | null;
  status: DocumentStatus;
  rejectReason: string | null;
  expirySeverity: AlertSeverity | null;
}) {
  return {
    fileName: e.fileName,
    createdAt: e.createdAt,
    expiresAt: e.expiresAt,
    status: e.status,
    rejectReason: e.rejectReason,
    expirySeverity: e.expirySeverity,
  };
}

function makeType(
  ref: DocumentTypeRef,
  titleKey: string,
  files: DocumentFileRow[],
  missing: boolean,
  countdownEnabled: boolean,
): DocumentType {
  const rule =
    ref.entityKind === 'company'
      ? expiryRuleFor('carrier', ref.category)
      : ref.entityKind === 'vehicle'
        ? expiryRuleFor('vehicle', ref.category)
        : ref.entityKind === 'trailer'
          ? expiryRuleFor('trailer', ref.category)
          : expiryRuleFor('driver', ref.category);
  // Drawn by the RULE, not by the value: a `none` type (the registers, umowa GPS
  // / porozumienie since 2026-11-12) never shows a date, a tone or a
  // countdown — even when an old row still carries one (vehicle files dated
  // before the 2026-11-12 data migration).
  const dated = rule !== 'none';
  const rows = dated ? files : files.map(withoutExpiry);
  return {
    key: `${ref.entityKind}:${ref.category}`,
    ref,
    entityKind: ref.entityKind,
    rule,
    titleKey,
    files: [...rows].sort(byNewest),
    entityCount: new Set(rows.map((f) => f.entityId).filter((id) => id !== null)).size,
    missing,
    countdownEnabled: dated && countdownEnabled,
    registryForeign: null,
  };
}

/** A row of an undated type — its (leftover) date and severity dropped. */
function withoutExpiry(row: DocumentFileRow): DocumentFileRow {
  return { ...row, expiresAt: null, expirySeverity: null };
}

/** The company categories before and after the registry card (B.3). */
const COMPANY_BEFORE_REGISTRY: CarrierAttachmentCategory[] = ['insurance', 'license', 'kreptd'];
const COMPANY_AFTER_REGISTRY: CarrierAttachmentCategory[] = ['cabotage_de_insurance', 'other'];

/** Flattens the overview DTO into the four fixed, ordered groups (B.3). */
export function buildDocumentGroups(data: CarrierDocumentsOverviewDto): DocumentGroup[] {
  const missing = new Set(data.missingDocuments);

  const companyType = (category: CarrierAttachmentCategory): DocumentCatalogItem => {
    const files: DocumentFileRow[] = data.carrierDocs
      .filter((d) => d.category === category)
      .map((d) => ({
        id: d.id,
        ...lifecycle(d),
        entityId: null,
        entityLabel: '',
        entitySideNumber: null,
      }));
    // The registers by the shared kind list — `registry_<kind>` (§19.18.5).
    const isMissing =
      (category === 'insurance' && missing.has('insurance')) ||
      (isRegistryCategory(category) && missing.has(`registry_${category}`)) ||
      (category === 'cabotage_de_insurance' && missing.has('cabotage_de_insurance'));
    const countdownEnabled = category !== 'cabotage_de_insurance' || data.cabotageDe;
    const type = makeType(
      { entityKind: 'company', category },
      documentTypeTitleKey({ kind: 'carrier', category }),
      files,
      isMissing,
      countdownEnabled,
    );
    if (category === 'foreign') {
      type.registryForeign = { country: data.registryCountry, details: data.registryDetails };
    }
    return { kind: 'type', type };
  };

  const registry: DocumentCatalogItem =
    data.registryKind === null ? { kind: 'registryUnset' } : companyType(data.registryKind);

  const vehicleType = (category: 'gps' | 'agreement'): DocumentCatalogItem => ({
    kind: 'type',
    type: makeType(
      { entityKind: 'vehicle', category },
      documentTypeTitleKey({ kind: 'vehicle', category }),
      data.vehicleDocs[category].map((e) => ({
        id: e.attachmentId,
        ...lifecycle(e),
        entityId: e.vehicle.id,
        entityLabel: e.vehicle.registration,
        entitySideNumber: e.vehicle.sideNumber,
      })),
      false,
      true,
    ),
  });

  const trailerType: DocumentCatalogItem = {
    kind: 'type',
    type: makeType(
      { entityKind: 'trailer', category: 'cert_xl' },
      documentTypeTitleKey({ kind: 'trailer', category: 'cert_xl' }),
      data.trailerDocs.map((e) => ({
        id: e.attachmentId,
        ...lifecycle(e),
        entityId: e.trailerId,
        entityLabel: e.registration,
        entitySideNumber: null,
      })),
      false,
      true,
    ),
  };

  const driverType: DocumentCatalogItem = {
    kind: 'type',
    type: makeType(
      { entityKind: 'driver', category: 'adr' },
      documentTypeTitleKey({ kind: 'driver', category: 'adr' }),
      data.driverDocs.map((e) => ({
        id: e.attachmentId,
        ...lifecycle(e),
        entityId: e.driverId,
        entityLabel: e.fullName,
        entitySideNumber: null,
      })),
      false,
      true,
    ),
  };

  return [
    {
      id: 'company',
      items: [
        ...COMPANY_BEFORE_REGISTRY.map(companyType),
        registry,
        ...COMPANY_AFTER_REGISTRY.map(companyType),
      ],
    },
    { id: 'vehicles', items: [vehicleType('gps'), vehicleType('agreement')] },
    { id: 'trailers', items: [trailerType] },
    { id: 'drivers', items: [driverType] },
  ];
}

/** Every clickable type of the catalog, in render order. */
export function allDocumentTypes(groups: readonly DocumentGroup[]): DocumentType[] {
  return groups.flatMap((g) =>
    g.items.flatMap((item) => (item.kind === 'type' ? [item.type] : [])),
  );
}

// ─── The one chip of a card (B.4a) ────────────────────────

export type DocumentTypeChip =
  /** 1 — the nearest alerting expiry among the effective approved files. */
  | { kind: 'countdown'; severity: AlertSeverity; daysToExpiry: number }
  /** 2 — files waiting for verification. */
  | { kind: 'pending'; count: number }
  /** 3 — a mandatory document with no approved file. */
  | { kind: 'missing' }
  /** 4 — neutral inventory. */
  | { kind: 'count'; count: number };

function dateOnly(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00.000Z`);
}

/**
 * The files a type's countdown reads: the EFFECTIVE approved file of each owner
 * (the latest-dated one, shared `effectiveDocument`) whose date alerts
 * (`expirySeverity` — set by the api for approved files only), in owner order.
 * `[]` for a type without a countdown. The card chip takes the nearest of them;
 * the Start item «Dokumenty» (docs/14 §27.5.1 п. 7) counts them
 * (`countAlertingDocuments`) — one threshold for both.
 */
export function alertingEffectiveFiles(type: DocumentType): DocumentFileRow[] {
  if (!type.countdownEnabled) return [];
  const byOwner = new Map<string, DocumentFileRow[]>();
  for (const file of type.files) {
    const owner = file.entityId ?? 'company';
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), file]);
  }
  const alerting: DocumentFileRow[] = [];
  for (const files of byOwner.values()) {
    const effective = effectiveDocument(files);
    if (!effective || effective.expirySeverity === null || effective.expiresAt === null) continue;
    alerting.push(effective);
  }
  return alerting;
}

/**
 * The single chip right of a card's title — first match wins (B.4a):
 * countdown › pending › missing › count › nothing. `pending` / `rejected`
 * files never take part in the countdown or close «Brak». The countdown reads
 * the EFFECTIVE approved file of each owner (`alertingEffectiveFiles`),
 * exactly what «Alerty» signals: an old expired OCP next to a new valid one
 * does not colour the card.
 */
export function documentTypeChip(
  type: DocumentType,
  now: Date = new Date(),
): DocumentTypeChip | null {
  if (type.countdownEnabled) {
    let nearest: DocumentFileRow | null = null;
    for (const effective of alertingEffectiveFiles(type)) {
      if (nearest === null || (nearest.expiresAt ?? '') > (effective.expiresAt ?? '')) {
        nearest = effective;
      }
    }
    if (nearest && nearest.expirySeverity && nearest.expiresAt) {
      return {
        kind: 'countdown',
        severity: nearest.expirySeverity,
        daysToExpiry: daysToExpiry(dateOnly(nearest.expiresAt), now),
      };
    }
  }
  const pending = type.files.filter((f) => f.status === 'pending').length;
  if (pending > 0) return { kind: 'pending', count: pending };
  if (type.missing) return { kind: 'missing' };
  if (type.files.length > 0) return { kind: 'count', count: type.files.length };
  return null;
}

// ─── Sheet columns (B.5) ──────────────────────────────────

export type DocumentSheetColumnId =
  | 'entity'
  | 'fileName'
  | 'expiresAt'
  | 'status'
  | 'createdAt'
  | 'actions';

/**
 * The Sheet table columns of a type: no owner column for company types, no
 * «Ważny do» for the categories without a date (CEIDG / KRS / the foreign
 * register; umowa GPS / porozumienie since 2026-11-12). «Rozmiar» is gone.
 */
export function sheetColumnIds(type: Pick<DocumentType, 'entityKind' | 'rule'>): DocumentSheetColumnId[] {
  const ids: DocumentSheetColumnId[] = [];
  if (type.entityKind !== 'company') ids.push('entity');
  ids.push('fileName');
  if (type.rule !== 'none') ids.push('expiresAt');
  ids.push('status', 'createdAt', 'actions');
  return ids;
}

// ─── Upload footer: the entity picker (B.5b) ──────────────

/**
 * The picker options of a fleet type — the carrier's ACTIVE entities from the
 * overview (already sorted by the api: vehicles / trailers by registration
 * plate, drivers by «Imię Nazwisko»), as `<SearchSelect>` options (docs/41
 * stage 5a, docs/14 §26.7). A tractor is labelled «WGM1234 · 117»
 * (`vehicleOption` — `formatVehicleLabel`, plate first, every viewer incl. the
 * carrier; found by the plate / side number without spaces; `renderVehicle`
 * gives the caller's `<VehicleLabel inline>`); a trailer keeps its plate
 * (`trailerOption`); a driver — his full name. `[]` for a company type.
 */
export function fleetEntityOptions(
  fleet: CarrierDocFleetRefs,
  entityKind: DocumentEntityKind,
  renderVehicle?: (vehicle: VehicleLabelSource) => ReactNode,
): SearchSelectOption[] {
  switch (entityKind) {
    case 'vehicle':
      // «WGM1234 · 117»: the plate first, the side number beside it.
      return fleet.vehicles.map((v) => {
        const vehicle = { plateNumber: v.registration, sideNumber: v.sideNumber };
        return vehicleOption(
          { id: v.id, ...vehicle },
          renderVehicle ? { render: renderVehicle(vehicle) } : {},
        );
      });
    case 'trailer':
      return fleet.trailers.map((tr) => trailerOption({ id: tr.id, plateNumber: tr.registration }));
    case 'driver':
      return fleet.drivers.map((d) => ({ value: d.id, label: d.fullName }));
    default:
      return [];
  }
}
