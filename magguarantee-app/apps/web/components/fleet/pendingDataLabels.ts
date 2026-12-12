// The field labels a «Do uzupełnienia» row badge lists in its `title` /
// `aria-label` (docs/14 §19.10.1) — the existing `*.fields.*` keys of each
// form, so the badge names a field exactly as its form does. React-free so
// `pendingDataLabels.test.ts` pins that every catalogued key has a label.
//
// A NON-field key (docs/37 §4.5, docs/14 §19.12.4 — `gpsAgreementScan`,
// `countries`, `certXlFile`, `adrCertificateFile`) has no field of its own:
// its label is `pendingData.markLabels.<key>`.

import {
  isPendingStateKey,
  type PendableField,
  type PendingEntity,
  type PendingKey,
} from '@magguarantee/shared';

import { pendingKeysOf } from '@/lib/forms/pendingFields';

const NAMESPACE: Record<PendingEntity, string> = {
  carrier: 'carriers',
  vehicle: 'vehicles',
  trailer: 'trailers',
  driver: 'drivers',
};

/** Keys whose form label lives under another name than the field. */
const LABEL_FIELD: { readonly [E in PendingEntity]?: Partial<Record<PendableField<E>, string>> } = {
  trailer: { trailerTypeId: 'trailerType' },
};

/**
 * The full message key of a pending key's label: a field's form label
 * (`trailers.fields.trailerType`) or a non-field mark's own label
 * (`pendingData.markLabels.certXlFile`).
 */
export function pendingFieldLabelKey<E extends PendingEntity>(
  entity: E,
  key: PendingKey<E>,
): string {
  if (isPendingStateKey(entity, key)) return `pendingData.markLabels.${key}`;
  const field = (LABEL_FIELD[entity] as Partial<Record<string, string>> | undefined)?.[key] ?? key;
  return `${NAMESPACE[entity]}.fields.${field}`;
}

/** The label keys of a record's (catalogued) pending keys, in their order. */
export function pendingFieldLabelKeys(
  entity: PendingEntity,
  pendingFields: readonly string[] | null | undefined,
): string[] {
  return pendingKeysOf(entity, pendingFields).map((key) =>
    pendingFieldLabelKey(entity, key as PendingKey<typeof entity>),
  );
}

/** `CarrierDto.pendingFleet` — active, non-deleted records with marks. */
export interface PendingFleetCounts {
  vehicles: number;
  trailers: number;
  drivers: number;
}

/** Sum of the carrier's fleet records with marks (`0` for none / missing). */
export function pendingFleetTotal(fleet: PendingFleetCounts | null | undefined): number {
  if (!fleet) return 0;
  return fleet.vehicles + fleet.trailers + fleet.drivers;
}
