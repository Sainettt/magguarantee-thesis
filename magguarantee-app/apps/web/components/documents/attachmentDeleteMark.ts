// The consequence line of the «Usunąć dokument?» confirmation (docs/14
// §19.13.8 «Открыто» → decided 2026-11-20 by the owner: warn). Since docs/37
// §5.2 decisions 9 and 13 the api ADDS a «Do uzupełnienia» mark when an
// attachment DELETE removes the LAST approved, live file of a category whose
// condition still holds (shared `syncPendingStateKeys`):
//   - vehicle `gps` (umowa GPS)          — a GPS device stays mounted;
//   - trailer `cert_xl` (certyfikat XL)  — «Certyfikat XL» stays «Jest»
//                                          (ważny or nieważny, docs/14 §19.15);
//   - driver  `adr` (świadectwo ADR)     — ADR stays ticked.
// The record then cannot be taken into a new wyjazd (decision 7) until a new
// file is approved, so the confirmation says so — only then; any other delete
// keeps the plain confirmation.
//
// The decision mirrors the api's: the same shared state rule
// (`heldPendingStateKeys`) over the record AFTER the delete, limited to the
// mark of the deleted file's own category, and only a mark the record does not
// hold yet (an existing one is not «added»). Pure — the sheet feeds it the
// record it fetched (`useVehicle` / `useTrailer` / `useDriver`).

import {
  AUTO_ADDED_PENDING_STATE_KEYS,
  PENDING_FILE_KEY_CATEGORIES,
  heldPendingStateKeys,
  isCountingDocument,
  type DriverDto,
  type TrailerDto,
  type VehicleDto,
} from '@magguarantee/shared';

export type FleetDocumentKind = 'vehicle' | 'trailer' | 'driver';

/**
 * The auto-added mark whose condition is a file of `category`, or `null` — a
 * delete in that category never adds a mark (porozumienie, any carrier file).
 */
export function autoMarkOfCategory(kind: FleetDocumentKind, category: string): string | null {
  const categories: Readonly<Record<string, string>> = PENDING_FILE_KEY_CATEGORIES[kind];
  const keys: readonly string[] = AUTO_ADDED_PENDING_STATE_KEYS[kind];
  return keys.find((key) => categories[key] === category) ?? null;
}

/**
 * The record the sheet has to read before it can tell (a fetch), or `null` —
 * the answer is «no warning» without it: not a fleet file, a category without
 * an auto mark, or a file that is not approved (deleting it changes nothing).
 */
export function deleteMarkCheckTarget(
  ref: { entityKind: string; category: string } | null | undefined,
  row: { status: string; entityId: string | null } | null | undefined,
): { kind: FleetDocumentKind; entityId: string } | null {
  if (!ref || !row || !row.entityId || row.status !== 'approved') return null;
  const kind = ref.entityKind;
  if (kind !== 'vehicle' && kind !== 'trailer' && kind !== 'driver') return null;
  return autoMarkOfCategory(kind, ref.category) ? { kind, entityId: row.entityId } : null;
}

export type DeleteMarkRecord =
  | {
      kind: 'vehicle';
      record: Pick<VehicleDto, 'gpsDevice' | 'gb' | 'it' | 'fr' | 'attachments' | 'pendingFields'>;
    }
  | { kind: 'trailer'; record: Pick<TrailerDto, 'certXl' | 'attachments' | 'pendingFields'> }
  | { kind: 'driver'; record: Pick<DriverDto, 'adr' | 'attachments' | 'pendingFields'> };

/** Marks whose condition holds once `attachmentId` is gone — the shared rule, per kind. */
function heldAfterDelete(input: DeleteMarkRecord, attachmentId: string): readonly string[] {
  switch (input.kind) {
    case 'vehicle': {
      const r = input.record;
      return heldPendingStateKeys('vehicle', {
        ...r,
        attachments: r.attachments.filter((a) => a.id !== attachmentId),
      });
    }
    case 'trailer': {
      const r = input.record;
      return heldPendingStateKeys('trailer', {
        ...r,
        attachments: r.attachments.filter((a) => a.id !== attachmentId),
      });
    }
    case 'driver': {
      const r = input.record;
      return heldPendingStateKeys('driver', {
        ...r,
        attachments: r.attachments.filter((a) => a.id !== attachmentId),
      });
    }
  }
}

/**
 * `true` when deleting `attachmentId` from the record makes the api ADD its
 * category's mark: the file is the record's approved, live one of a category
 * with an auto mark, no other approved one is left, the condition still holds
 * (device / checkbox), and the mark is not on the record yet.
 */
export function attachmentDeleteAddsMark(input: DeleteMarkRecord, attachmentId: string): boolean {
  const attachments: ReadonlyArray<{ id: string; category: string } & Parameters<
    typeof isCountingDocument
  >[0]> = input.record.attachments;
  const target = attachments.find((a) => a.id === attachmentId);
  if (!target || !isCountingDocument(target)) return false;
  const key = autoMarkOfCategory(input.kind, target.category);
  if (!key || input.record.pendingFields.includes(key)) return false;
  return heldAfterDelete(input, attachmentId).includes(key);
}
