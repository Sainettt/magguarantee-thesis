// docs/14 §13.2.6 «Тесты (web-agent)» (1)–(5): the «file + expiry» slot of
// the vehicle (Umowa GPS, Skan porozumienia), trailer (Certyfikat XL) and
// driver (Świadectwo ADR) forms, for a viewer without
// `carrier_documents.delete` (a staff member whose right was revoked, B6) and
// for its holders (admin, and opiekun again since the 2026-11-12 customer
// decision). The forms compose exactly these pure rules: <FileUpload>
// (`fileUploadState`), <FileWithExpiry> (`fileWithExpiryState`) and the PATCH
// body (`collectRemovedIds`), with `canRemoveExisting = useCan('.delete')`.
// The web test runner has no DOM, so the flow is replayed on the rules.
//
// The two vehicle slots carry NO date since 2026-11-12 (`DOCUMENT_EXPIRY_RULE
// .vehicle` = `none`; VehicleFormDialog passes rule `none` and no date state),
// the trailer XL slot none since 2026-11-23 (`.trailer.cert_xl` = `none`,
// TrailerFormDialog likewise): the file half behaves the same, the date half
// is simply absent — `dated` pins that per slot.

import { describe, expect, it } from 'vitest';
import { expiryRuleFor, type DocumentExpiryRule } from '@magguarantee/shared';

import type { ExistingFileItem, FileUploadItem, NewFileItem } from '@/components/ui/FileUpload';
import {
  canRemoveItem,
  compactSlotView,
  mergePickedFiles,
  removeFileItem,
} from '@/components/ui/fileUploadState';
import { canAny, effectivePermissionsFor, type Permission } from '@/lib/auth/permissions';
import { collectRemovedIds } from '@/lib/documents/removedAttachments';

import {
  expiryAfterFilesChange,
  fileWithExpiryView,
  hasAnyFile,
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from './fileWithExpiryState';

const SLOTS: { form: string; slot: string; rule: DocumentExpiryRule; dated: boolean }[] = [
  { form: 'VehicleFormDialog', slot: 'gps', rule: expiryRuleFor('vehicle', 'gps'), dated: false },
  {
    form: 'VehicleFormDialog',
    slot: 'agreement',
    rule: expiryRuleFor('vehicle', 'agreement'),
    dated: false,
  },
  { form: 'TrailerFormDialog', slot: 'cert_xl', rule: expiryRuleFor('trailer', 'cert_xl'), dated: false },
  { form: 'DriverFormDialog', slot: 'adr', rule: expiryRuleFor('driver', 'adr'), dated: true },
];

const file = (name: string): File => ({ name, type: 'application/pdf', size: 1 }) as unknown as File;

const STORED: ExistingFileItem = {
  kind: 'existing',
  id: 'att-stored',
  fileName: 'stored-2025.pdf',
  size: 1,
  mimeType: 'application/pdf',
};
const ORIGINAL = [{ id: STORED.id }];
const NEW: NewFileItem = { kind: 'new', localId: 'n-1', file: file('new-2026.pdf') };
const DATE = '2027-03-31';

/** One slot as the form holds it: the files, the date, and who edits. */
interface Slot {
  files: FileUploadItem[];
  expiresAt: string;
}

function pick(slot: Slot, picked: NewFileItem, keepExisting: boolean): Slot {
  const files = mergePickedFiles(slot.files, [picked], { multiple: false, keepExisting });
  return { files, expiresAt: expiryAfterFilesChange(files, slot.expiresAt) };
}

function remove(slot: Slot, item: FileUploadItem, keepExisting: boolean): Slot {
  const files = removeFileItem(slot.files, item, keepExisting);
  return { files, expiresAt: expiryAfterFilesChange(files, slot.expiresAt) };
}

const compact = (files: FileUploadItem[], keepExisting: boolean) =>
  compactSlotView({ value: files, multiple: false, readOnly: false, keepExisting });

/** What the three forms compute: `canRemoveExisting = useCan('carrier_documents.delete')`. */
const canRemoveExisting = (permissions: readonly Permission[]): boolean =>
  canAny(permissions, 'carrier_documents.delete');

describe('who gets which slot mode (by the right, never the role)', () => {
  it('admin and opiekun (plain and lider) replace — no keepExisting (opiekun since 2026-11-12)', () => {
    for (const lider of [false, true]) {
      expect(canRemoveExisting(effectivePermissionsFor('admin', lider, [], []))).toBe(true);
      expect(canRemoveExisting(effectivePermissionsFor('opiekun', lider, [], []))).toBe(true);
    }
  });

  it('an opiekun whose .delete was revoked (B6) keeps the stored files — keepExisting', () => {
    for (const lider of [false, true]) {
      const permissions = effectivePermissionsFor('opiekun', lider, [], ['carrier_documents.delete']);
      expect(canRemoveExisting(permissions)).toBe(false);
      // …and still edits the fleet (the forms stay open to him).
      expect(permissions).toContain('fleet.write');
    }
  });
});

describe.each(SLOTS)('$form — slot $slot', ({ rule, dated }) => {
  // What the operator can type into the date half: nothing for an undated slot.
  const date = dated ? DATE : '';
  // The date half with no new file: disabled when dated, absent otherwise.
  const idleDate = dated ? { showDate: true, dateDisabled: true } : { showDate: false };
  const activeDate = dated ? { showDate: true, dateDisabled: false } : { showDate: false };

  it('the slot rule follows DOCUMENT_EXPIRY_RULE — umowa GPS / porozumienie (2026-11-12) and certyfikat XL (2026-11-23) have no date', () => {
    expect(rule !== 'none').toBe(dated);
  });

  it('(1) without .delete: stored chip without «×», «Dodaj nowy plik», no «Zmień», the hint, date disabled / absent', () => {
    const slot: Slot = { files: [STORED], expiresAt: '' };
    expect(canRemoveItem(STORED, { keepExisting: true, readOnly: false })).toBe(false);
    expect(compact(slot.files, true)).toEqual({
      showStrip: false,
      action: 'addNew',
      showKeepExistingHint: true,
    });
    expect(fileWithExpiryView({ rule, files: slot.files, expiresAt: '' })).toMatchObject(idleDate);
  });

  it('(2) without .delete: a pick → two chips, «×» on the new one, date active / absent, button hidden; «×» → back, date empty', () => {
    let slot: Slot = pick({ files: [STORED], expiresAt: '' }, NEW, true);
    expect(slot.files).toEqual([STORED, NEW]);
    expect(slot.files.map((it) => canRemoveItem(it, { keepExisting: true, readOnly: false }))).toEqual([
      false,
      true,
    ]);
    expect(compact(slot.files, true).action).toBeNull();
    expect(compact(slot.files, true).showKeepExistingHint).toBe(true);
    expect(fileWithExpiryView({ rule, files: slot.files, expiresAt: '' })).toMatchObject(activeDate);

    slot = { ...slot, expiresAt: date };
    slot = remove(slot, NEW, true);
    expect(slot).toEqual({ files: [STORED], expiresAt: '' });
    expect(compact(slot.files, true).action).toBe('addNew');
    expect(fileWithExpiryView({ rule, files: slot.files, expiresAt: slot.expiresAt })).toMatchObject(idleDate);
  });

  it('(3) submit without .delete: no removeAttachmentIds, the new file goes — with its date only when dated', () => {
    const slot: Slot = { ...pick({ files: [STORED], expiresAt: '' }, NEW, true), expiresAt: date };
    expect(collectRemovedIds(ORIGINAL, [slot.files], false)).toEqual([]);
    expect(pickNewFiles(slot.files)).toEqual([NEW.file]);
    expect(slotExpiryIssue({ rule, files: slot.files, expiresAt: slot.expiresAt })).toBeNull();
    expect(slotExpiryPart({ rule, files: slot.files, expiresAt: slot.expiresAt })).toBe(
      dated ? DATE : undefined,
    );
  });

  it('(3) the date part follows the rule: a dated slot requires and sends it, an undated one never (even if set)', () => {
    const slot = pick({ files: [STORED], expiresAt: '' }, NEW, true);
    expect(slotExpiryPart({ rule, files: slot.files, expiresAt: DATE })).toBe(dated ? DATE : undefined);
    expect(slotExpiryIssue({ rule, files: slot.files, expiresAt: '' })).toBe(dated ? 'required' : null);
  });

  it('(3) without .delete the stored file still counts for the required-file rule, and needs no date', () => {
    expect(hasAnyFile([STORED])).toBe(true);
    expect(slotExpiryIssue({ rule, files: [STORED], expiresAt: '' })).toBeNull();
    expect(collectRemovedIds(ORIGINAL, [[STORED]], false)).toEqual([]);
  });

  it('(4) admin and opiekun (with .delete): «×» and «Zmień» as before, a pick replaces, removeAttachmentIds names the old id, no hint', () => {
    expect(canRemoveItem(STORED, { keepExisting: false, readOnly: false })).toBe(true);
    expect(compact([STORED], false)).toEqual({ showStrip: false, action: 'change', showKeepExistingHint: false });

    const slot: Slot = { ...pick({ files: [STORED], expiresAt: '' }, NEW, false), expiresAt: date };
    expect(slot.files).toEqual([NEW]);
    expect(collectRemovedIds(ORIGINAL, [slot.files], true)).toEqual([STORED.id]);
    expect(slotExpiryPart({ rule, files: slot.files, expiresAt: slot.expiresAt })).toBe(
      dated ? DATE : undefined,
    );
  });

  it('(5) create mode: the same for both — strip, then the chip with «×» + «Zmień», no hint, nothing to remove', () => {
    for (const keepExisting of [true, false]) {
      expect(compact([], keepExisting)).toEqual({ showStrip: true, action: null, showKeepExistingHint: false });
      const slot = pick({ files: [], expiresAt: '' }, NEW, keepExisting);
      expect(slot.files).toEqual([NEW]);
      expect(canRemoveItem(NEW, { keepExisting, readOnly: false })).toBe(true);
      expect(compact(slot.files, keepExisting)).toEqual({
        showStrip: false,
        action: 'change',
        showKeepExistingHint: false,
      });
      expect(collectRemovedIds([], [slot.files], !keepExisting)).toEqual([]);
    }
  });
});
