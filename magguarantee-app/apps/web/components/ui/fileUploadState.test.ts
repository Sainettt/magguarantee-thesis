// docs/14 §13.2.2 + §13.2.6 — the pure rules of <FileUpload>: what a pick does
// to the slot value and what the compact variant renders, with and without
// `keepExisting` (the viewer lacks `carrier_documents.delete`, 2026-11-04; since
// 2026-11-12 admin and opiekun hold it, so: a staff member whose `.delete` was
// revoked).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { ExistingFileItem, FileUploadItem, NewFileItem } from './FileUpload';
import {
  canRemoveItem,
  compactSlotView,
  hasExistingItem,
  hasValidNewItem,
  mergePickedFiles,
  removeFileItem,
} from './fileUploadState';

const file = (name: string): File => ({ name, type: 'application/pdf', size: 1 }) as unknown as File;

const STORED: ExistingFileItem = {
  kind: 'existing',
  id: 'att-1',
  fileName: 'umowa-gps-2025.pdf',
  size: 1,
  mimeType: 'application/pdf',
};
const NEW_A: NewFileItem = { kind: 'new', localId: 'n-a', file: file('umowa-gps-2026.pdf') };
const NEW_B: NewFileItem = { kind: 'new', localId: 'n-b', file: file('umowa-gps-2026-v2.pdf') };
const NEW_REJECTED: NewFileItem = {
  kind: 'new',
  localId: 'n-x',
  file: file('huge.pdf'),
  error: 'tooLarge',
};

const SINGLE_LOCKED = { multiple: false, keepExisting: true } as const;
const SINGLE_ADMIN = { multiple: false, keepExisting: false } as const;

describe('mergePickedFiles', () => {
  it('admin single-file: the pick replaces the stored file («Zmień»)', () => {
    expect(mergePickedFiles([STORED], [NEW_A], SINGLE_ADMIN)).toEqual([NEW_A]);
    expect(mergePickedFiles([NEW_A], [NEW_B], SINGLE_ADMIN)).toEqual([NEW_B]);
  });

  it('keepExisting single-file: the pick is APPENDED next to the stored file', () => {
    expect(mergePickedFiles([STORED], [NEW_A], SINGLE_LOCKED)).toEqual([STORED, NEW_A]);
  });

  it('keepExisting single-file: one new file per slot — a later pick replaces only the new one', () => {
    expect(mergePickedFiles([STORED, NEW_REJECTED], [NEW_A], SINGLE_LOCKED)).toEqual([STORED, NEW_A]);
    expect(mergePickedFiles([STORED, NEW_A], [NEW_B], SINGLE_LOCKED)).toEqual([STORED, NEW_B]);
  });

  it('several files picked at once in single-file mode: the last one wins', () => {
    expect(mergePickedFiles([STORED], [NEW_A, NEW_B], SINGLE_LOCKED)).toEqual([STORED, NEW_B]);
    expect(mergePickedFiles([STORED], [NEW_A, NEW_B], SINGLE_ADMIN)).toEqual([NEW_B]);
  });

  it('create mode (nothing stored): keepExisting changes nothing', () => {
    expect(mergePickedFiles([], [NEW_A], SINGLE_LOCKED)).toEqual([NEW_A]);
    expect(mergePickedFiles([NEW_A], [NEW_B], SINGLE_LOCKED)).toEqual([NEW_B]);
  });

  it('multiple: always appended; an empty pick changes nothing', () => {
    expect(mergePickedFiles([STORED], [NEW_A, NEW_B], { multiple: true, keepExisting: false })).toEqual([
      STORED,
      NEW_A,
      NEW_B,
    ]);
    expect(mergePickedFiles([STORED], [], SINGLE_ADMIN)).toEqual([STORED]);
  });
});

describe('canRemoveItem / removeFileItem', () => {
  it('keepExisting: no «×» on a stored file, «×» on a new one', () => {
    expect(canRemoveItem(STORED, { keepExisting: true, readOnly: false })).toBe(false);
    expect(canRemoveItem(NEW_A, { keepExisting: true, readOnly: false })).toBe(true);
    expect(canRemoveItem(NEW_REJECTED, { keepExisting: true, readOnly: false })).toBe(true);
  });

  it('admin: «×» on both; read-only: on neither', () => {
    expect(canRemoveItem(STORED, { keepExisting: false, readOnly: false })).toBe(true);
    expect(canRemoveItem(NEW_A, { keepExisting: false, readOnly: false })).toBe(true);
    expect(canRemoveItem(STORED, { keepExisting: false, readOnly: true })).toBe(false);
    expect(canRemoveItem(NEW_A, { keepExisting: true, readOnly: true })).toBe(false);
  });

  it('keepExisting: a stored item never leaves the value, a new one does', () => {
    expect(removeFileItem([STORED, NEW_A], STORED, true)).toEqual([STORED, NEW_A]);
    expect(removeFileItem([STORED, NEW_A], NEW_A, true)).toEqual([STORED]);
  });

  it('admin: either kind is removed', () => {
    expect(removeFileItem([STORED, NEW_A], STORED, false)).toEqual([NEW_A]);
    expect(removeFileItem([STORED, NEW_A], NEW_A, false)).toEqual([STORED]);
  });
});

describe('compactSlotView — single-file, keepExisting (§13.2.6)', () => {
  const view = (value: FileUploadItem[]) =>
    compactSlotView({ value, multiple: false, readOnly: false, keepExisting: true });

  it('A — stored file, nothing new: «Dodaj nowy plik», no «Zmień», no strip, the hint', () => {
    expect(view([STORED])).toEqual({ showStrip: false, action: 'addNew', showKeepExistingHint: true });
  });

  it('B — stored + a new file staged: the button hides, the hint stays', () => {
    expect(view([STORED, NEW_A])).toEqual({ showStrip: false, action: null, showKeepExistingHint: true });
  });

  it('a rejected pick keeps the button, so the user can pick again', () => {
    expect(view([STORED, NEW_REJECTED]).action).toBe('addNew');
  });

  it('B → «×» on the new chip → back to A', () => {
    const afterRemove = removeFileItem([STORED, NEW_A], NEW_A, true);
    expect(view(afterRemove)).toEqual(view([STORED]));
  });

  it('nothing stored: as today — the strip, then the chip with «Zmień», no hint', () => {
    expect(view([])).toEqual({ showStrip: true, action: null, showKeepExistingHint: false });
    expect(view([NEW_A])).toEqual({ showStrip: false, action: 'change', showKeepExistingHint: false });
  });
});

describe('compactSlotView — admin and read-only (unchanged)', () => {
  const admin = (value: FileUploadItem[]) =>
    compactSlotView({ value, multiple: false, readOnly: false, keepExisting: false });

  it('admin: «Zmień» next to a stored or a new file, never the hint', () => {
    expect(admin([STORED])).toEqual({ showStrip: false, action: 'change', showKeepExistingHint: false });
    expect(admin([NEW_A])).toEqual({ showStrip: false, action: 'change', showKeepExistingHint: false });
    expect(admin([])).toEqual({ showStrip: true, action: null, showKeepExistingHint: false });
  });

  it('read-only: chips only — no strip, no button, no hint', () => {
    for (const keepExisting of [false, true]) {
      expect(compactSlotView({ value: [STORED], multiple: false, readOnly: true, keepExisting })).toEqual({
        showStrip: false,
        action: null,
        showKeepExistingHint: false,
      });
    }
  });

  it('multiple: the strip stays, no text-button', () => {
    expect(compactSlotView({ value: [STORED], multiple: true, readOnly: false, keepExisting: true })).toEqual({
      showStrip: true,
      action: null,
      showKeepExistingHint: true,
    });
  });
});

describe('item predicates', () => {
  it('hasExistingItem / hasValidNewItem', () => {
    expect(hasExistingItem([NEW_A])).toBe(false);
    expect(hasExistingItem([STORED, NEW_A])).toBe(true);
    expect(hasValidNewItem([STORED, NEW_REJECTED])).toBe(false);
    expect(hasValidNewItem([STORED, NEW_A])).toBe(true);
  });
});

describe('message keys (docs/14 §13.2.6)', () => {
  type Messages = { [key: string]: string | Messages };
  const load = (locale: 'pl' | 'en'): Messages => {
    const path = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
    return JSON.parse(readFileSync(path, 'utf8')) as Messages;
  };
  const fileUpload = (locale: 'pl' | 'en') => load(locale).fileUpload as Messages;

  const VERBATIM: Record<string, [string, string]> = {
    change: ['Zmień', 'Change'],
    changeAria: ['Zmień plik — {label}', 'Change file — {label}'],
    addNew: ['Dodaj nowy plik', 'Add new file'],
    addNewAria: ['Dodaj nowy plik — {label}', 'Add new file — {label}'],
    keepExistingHint: [
      'Istniejących plików nie można usunąć — nowy plik zostanie dodany obok.',
      "Existing files can't be removed — a new file will be added next to them.",
    ],
    // 2026-11-12: no longer «…uprawnienia administratora» — opiekun holds
    // `.delete` again; mirrors the shared `ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE`.
    removeForbidden: [
      'Brak uprawnień do usuwania plików.',
      "You don't have permission to delete files.",
    ],
  };

  it.each(['pl', 'en'] as const)('every new fileUpload key exists in %s with the spec wording', (locale) => {
    const bundle = fileUpload(locale);
    for (const [key, [pl, en]] of Object.entries(VERBATIM)) {
      expect(bundle[key], `${locale} fileUpload.${key}`).toBe(locale === 'pl' ? pl : en);
    }
  });

  it('the accessible names contain the visible text (WCAG 2.5.3)', () => {
    for (const locale of ['pl', 'en'] as const) {
      const bundle = fileUpload(locale);
      expect(String(bundle.changeAria).startsWith(String(bundle.change))).toBe(true);
      expect(String(bundle.addNewAria).startsWith(String(bundle.addNew))).toBe(true);
    }
  });
});
