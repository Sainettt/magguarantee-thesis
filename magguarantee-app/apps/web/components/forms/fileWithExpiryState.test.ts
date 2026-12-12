// docs/14 §13.2.5 — the date of a «file + expiry» slot: disabled until a new
// file is picked, required by the category rule, absent for rule `none`.

import { describe, expect, it } from 'vitest';
import { expiryRuleFor } from '@magguarantee/shared';

import type { FileUploadItem } from '@/components/ui/FileUpload';

import {
  expiryAfterFilesChange,
  fileWithExpiryView,
  hasAnyFile,
  hasNewFile,
  isPastExpiry,
  pickNewFiles,
  slotExpiryIssue,
  slotExpiryPart,
} from './fileWithExpiryState';

const file = (name: string): File => ({ name }) as unknown as File;

const NEW: FileUploadItem = { kind: 'new', localId: 'n1', file: file('a.pdf') };
const NEW_REJECTED: FileUploadItem = {
  kind: 'new',
  localId: 'n2',
  file: file('big.pdf'),
  error: 'tooLarge',
};
const EXISTING: FileUploadItem = {
  kind: 'existing',
  id: 'e1',
  fileName: 'old.pdf',
  size: 1,
  mimeType: 'application/pdf',
};

// 2026-11-02 12:00 Warsaw (UTC+1 in November).
const NOW = new Date('2026-11-02T11:00:00.000Z');

describe('slot files', () => {
  it('only a new, client-valid file counts as «new»', () => {
    expect(hasNewFile([])).toBe(false);
    expect(hasNewFile([EXISTING])).toBe(false);
    expect(hasNewFile([NEW_REJECTED])).toBe(false);
    expect(hasNewFile([EXISTING, NEW])).toBe(true);
    expect(pickNewFiles([EXISTING, NEW, NEW_REJECTED]).map((f) => f.name)).toEqual(['a.pdf']);
  });

  it('an existing or a valid new file is «any file»', () => {
    expect(hasAnyFile([EXISTING])).toBe(true);
    expect(hasAnyFile([NEW])).toBe(true);
    expect(hasAnyFile([NEW_REJECTED])).toBe(false);
  });
});

describe('expiryAfterFilesChange', () => {
  it('the date stays while a new file is in the slot, and is cleared once none is left', () => {
    expect(expiryAfterFilesChange([NEW], '2027-01-01')).toBe('2027-01-01');
    expect(expiryAfterFilesChange([EXISTING, NEW], '2027-01-01')).toBe('2027-01-01');
    // «×» on the new chip (§13.2.6 B → A): only the stored file is left.
    expect(expiryAfterFilesChange([EXISTING], '2027-01-01')).toBe('');
    expect(expiryAfterFilesChange([NEW_REJECTED], '2027-01-01')).toBe('');
    expect(expiryAfterFilesChange([], '')).toBe('');
  });
});

describe('fileWithExpiryView', () => {
  it('the date is disabled until a new file is picked', () => {
    const rule = expiryRuleFor('driver', 'adr');
    expect(fileWithExpiryView({ rule, files: [], expiresAt: '' }).dateDisabled).toBe(true);
    // An existing file does not enable it — dates of stored files are edited in the tab.
    expect(fileWithExpiryView({ rule, files: [EXISTING], expiresAt: '' }).dateDisabled).toBe(true);
    expect(fileWithExpiryView({ rule, files: [NEW_REJECTED], expiresAt: '' }).dateDisabled).toBe(true);
    expect(fileWithExpiryView({ rule, files: [NEW], expiresAt: '' }).dateDisabled).toBe(false);
  });

  it('the `*` follows the rule: required / optional', () => {
    expect(
      fileWithExpiryView({ rule: expiryRuleFor('carrier', 'insurance'), files: [NEW], expiresAt: '' }),
    ).toMatchObject({ showDate: true, dateRequired: true });
    expect(
      fileWithExpiryView({ rule: expiryRuleFor('carrier', 'other'), files: [NEW], expiresAt: '' }),
    ).toMatchObject({ showDate: true, dateRequired: false });
  });

  it('rule `none` hides the date (CEIDG / KRS / the foreign register)', () => {
    for (const category of ['ceidg', 'krs', 'foreign'] as const) {
      const view = fileWithExpiryView({
        rule: expiryRuleFor('carrier', category),
        files: [NEW],
        expiresAt: '',
      });
      expect(view.showDate).toBe(false);
      expect(view.pastHint).toBe(false);
    }
  });

  it('umowa GPS / porozumienie (2026-11-12) and certyfikat XL (2026-11-23) have no date — rule `none`, file only', () => {
    for (const rule of [
      expiryRuleFor('vehicle', 'gps'),
      expiryRuleFor('vehicle', 'agreement'),
      expiryRuleFor('trailer', 'cert_xl'),
    ]) {
      expect(rule).toBe('none');
      const view = fileWithExpiryView({ rule, files: [NEW], expiresAt: '2020-01-01', now: NOW });
      expect(view).toMatchObject({ showDate: false, dateRequired: false, pastHint: false });
      expect(slotExpiryIssue({ rule, files: [NEW], expiresAt: '' })).toBeNull();
      expect(slotExpiryPart({ rule, files: [NEW], expiresAt: '2027-01-01' })).toBeUndefined();
    }
  });

  it('a past date shows the soft hint only, today and later do not', () => {
    const rule = expiryRuleFor('driver', 'adr');
    expect(fileWithExpiryView({ rule, files: [NEW], expiresAt: '2026-11-01', now: NOW }).pastHint).toBe(true);
    expect(fileWithExpiryView({ rule, files: [NEW], expiresAt: '2026-11-02', now: NOW }).pastHint).toBe(false);
    expect(fileWithExpiryView({ rule, files: [NEW], expiresAt: '2027-01-01', now: NOW }).pastHint).toBe(false);
    expect(fileWithExpiryView({ rule, files: [NEW], expiresAt: '', now: NOW }).pastHint).toBe(false);
  });

  it('isPastExpiry ignores malformed input', () => {
    expect(isPastExpiry('', NOW)).toBe(false);
    expect(isPastExpiry('31.12.2020', NOW)).toBe(false);
    expect(isPastExpiry('2020-12-31', NOW)).toBe(true);
  });
});

describe('slotExpiryIssue / slotExpiryPart', () => {
  it('rule `required` + new file + no date → required', () => {
    const rule = expiryRuleFor('driver', 'adr');
    expect(slotExpiryIssue({ rule, files: [NEW], expiresAt: '' })).toBe('required');
    expect(slotExpiryIssue({ rule, files: [NEW], expiresAt: '  ' })).toBe('required');
    expect(slotExpiryIssue({ rule, files: [NEW], expiresAt: '2027-03-01' })).toBeNull();
  });

  it('an empty slot or an existing file needs no date', () => {
    const rule = expiryRuleFor('driver', 'adr');
    expect(slotExpiryIssue({ rule, files: [], expiresAt: '' })).toBeNull();
    expect(slotExpiryIssue({ rule, files: [EXISTING], expiresAt: '' })).toBeNull();
  });

  it('optional and none never require a date', () => {
    expect(slotExpiryIssue({ rule: 'optional', files: [NEW], expiresAt: '' })).toBeNull();
    expect(slotExpiryIssue({ rule: 'none', files: [NEW], expiresAt: '' })).toBeNull();
  });

  it('the date part is sent only with a new file and never for rule `none`', () => {
    expect(slotExpiryPart({ rule: 'required', files: [NEW], expiresAt: '2027-01-01' })).toBe('2027-01-01');
    expect(slotExpiryPart({ rule: 'required', files: [EXISTING], expiresAt: '2027-01-01' })).toBeUndefined();
    expect(slotExpiryPart({ rule: 'optional', files: [NEW], expiresAt: '' })).toBeUndefined();
    expect(slotExpiryPart({ rule: 'none', files: [NEW], expiresAt: '2027-01-01' })).toBeUndefined();
  });
});
