// docs/14 §19.10.5, docs/36 user decision 14 — the client mirror of the api's
// umowa GPS rule (`_gpsScanRequiredOnUpdate`): create with a device needs the
// scan; edit only when a different device is linked, or when the device stays
// and the last approved umowa is removed.

import { describe, expect, it } from 'vitest';

import type { FileUploadItem } from '@/components/ui/FileUpload';

import { gpsScanState, type GpsScanInput } from './vehicleGpsScan';

const existing = (id: string): FileUploadItem => ({
  kind: 'existing',
  id,
  fileName: `${id}.pdf`,
  size: 10,
  mimeType: 'application/pdf',
});

const fresh = (error?: string): FileUploadItem =>
  ({
    kind: 'new',
    localId: 'l1',
    file: { name: 'umowa.pdf' } as File,
    error,
  }) as FileUploadItem;

function edit(over: Partial<GpsScanInput>): GpsScanInput {
  return {
    isEdit: true,
    storedNumber: 'GPS-1',
    formNumber: 'GPS-1',
    storedScans: [],
    slot: [],
    ...over,
  };
}

describe('create', () => {
  it('a device ⇒ required, missing without a file', () => {
    const s = gpsScanState({ isEdit: false, storedNumber: null, formNumber: 'GPS-9', storedScans: [], slot: [] });
    expect(s).toEqual({ shown: true, required: true, missing: true, hint: false });
  });
  it('a device + a new file ⇒ satisfied', () => {
    const s = gpsScanState({ isEdit: false, storedNumber: null, formNumber: 'GPS-9', storedScans: [], slot: [fresh()] });
    expect(s.missing).toBe(false);
  });
  it('no device ⇒ no slot', () => {
    const s = gpsScanState({ isEdit: false, storedNumber: null, formNumber: '  ', storedScans: [], slot: [] });
    expect(s).toEqual({ shown: false, required: false, missing: false, hint: false });
  });
});

describe('edit — device unchanged', () => {
  it('no approved umowa (import / registry mount) ⇒ optional + soft hint, never blocks', () => {
    const s = gpsScanState(edit({}));
    expect(s).toEqual({ shown: true, required: false, missing: false, hint: true });
  });
  it('the same number re-sent with blanks is no change', () => {
    expect(gpsScanState(edit({ formNumber: '  GPS-1 ' })).required).toBe(false);
  });
  it('an approved umowa kept ⇒ nothing to say', () => {
    const s = gpsScanState(
      edit({ storedScans: [{ id: 'a', status: 'approved' }], slot: [existing('a')] }),
    );
    expect(s).toEqual({ shown: true, required: false, missing: false, hint: false });
  });
  it('only a pending umowa stored ⇒ still the hint (not approved)', () => {
    const s = gpsScanState(
      edit({ storedScans: [{ id: 'p', status: 'pending' }], slot: [existing('p')] }),
    );
    expect(s.hint).toBe(true);
    expect(s.required).toBe(false);
  });
  it('a new file picked ⇒ the hint goes', () => {
    expect(gpsScanState(edit({ slot: [fresh()] })).hint).toBe(false);
  });
  it('removing the last APPROVED umowa ⇒ required + missing', () => {
    const s = gpsScanState(edit({ storedScans: [{ id: 'a', status: 'approved' }], slot: [] }));
    expect(s.required).toBe(true);
    expect(s.missing).toBe(true);
  });
  it('removing it but replacing it in the same save ⇒ satisfied', () => {
    const s = gpsScanState(edit({ storedScans: [{ id: 'a', status: 'approved' }], slot: [fresh()] }));
    expect(s).toMatchObject({ required: true, missing: false });
  });
  it('removing one approved while another approved survives ⇒ satisfied', () => {
    const s = gpsScanState(
      edit({
        storedScans: [
          { id: 'a', status: 'approved' },
          { id: 'b', status: 'approved' },
        ],
        slot: [existing('b')],
      }),
    );
    expect(s).toMatchObject({ required: true, missing: false });
  });
  it('removing a pending / rejected umowa is free', () => {
    const s = gpsScanState(
      edit({
        storedScans: [
          { id: 'p', status: 'pending' },
          { id: 'r', status: 'rejected' },
        ],
        slot: [],
      }),
    );
    expect(s).toMatchObject({ required: false, missing: false, hint: true });
  });
  it('a client-rejected new file does not satisfy', () => {
    const s = gpsScanState(edit({ storedScans: [{ id: 'a', status: 'approved' }], slot: [fresh('errTooLarge')] }));
    expect(s.missing).toBe(true);
  });
});

describe('edit — device changed', () => {
  it('another number ⇒ required, missing without a file', () => {
    const s = gpsScanState(edit({ formNumber: 'GPS-2' }));
    expect(s).toEqual({ shown: true, required: true, missing: true, hint: false });
  });
  it('a first device on a vehicle without one ⇒ required', () => {
    expect(gpsScanState(edit({ storedNumber: null, formNumber: 'GPS-2' })).required).toBe(true);
  });
  it('an approved stored umowa kept satisfies the new device too', () => {
    const s = gpsScanState(
      edit({ formNumber: 'GPS-2', storedScans: [{ id: 'a', status: 'approved' }], slot: [existing('a')] }),
    );
    expect(s).toMatchObject({ required: true, missing: false });
  });
  it('a pending stored umowa does NOT satisfy it (the api counts approved only)', () => {
    const s = gpsScanState(
      edit({ formNumber: 'GPS-2', storedScans: [{ id: 'p', status: 'pending' }], slot: [existing('p')] }),
    );
    expect(s.missing).toBe(true);
  });
  it('taking the device off never needs it (and hides the slot)', () => {
    const s = gpsScanState(edit({ formNumber: '', storedScans: [{ id: 'a', status: 'approved' }], slot: [] }));
    expect(s).toEqual({ shown: false, required: false, missing: false, hint: false });
  });
});

// docs/37 §4.5, docs/14 §19.12.3–19.12.4 — «Tryb uzupełniania danych».
describe('data-fill mode — create', () => {
  it('a device without the umowa: neither required nor missing (the mark says it)', () => {
    const s = gpsScanState({ isEdit: false, storedNumber: null, formNumber: 'GPS-9', storedScans: [], slot: [], fillMode: true });
    expect(s).toEqual({ shown: true, required: false, missing: false, hint: false });
  });
  it('the mode off: the create rule as before', () => {
    const s = gpsScanState({ isEdit: false, storedNumber: null, formNumber: 'GPS-9', storedScans: [], slot: [], fillMode: false });
    expect(s.required).toBe(true);
    expect(s.missing).toBe(true);
  });
  it('the mode never relaxes an EDIT', () => {
    const s = gpsScanState(edit({ formNumber: 'GPS-2', fillMode: true }));
    expect(s.required).toBe(true);
    expect(s.missing).toBe(true);
  });
});

describe('the gpsAgreementScan mark — edit', () => {
  it('unchanged device, no approved umowa: the badge replaces the soft hint (D10)', () => {
    expect(gpsScanState(edit({})).hint).toBe(true);
    const s = gpsScanState(edit({ marked: true }));
    expect(s).toEqual({ shown: true, required: false, missing: false, hint: false });
  });
  it('a NEW device still needs its umowa, mark or not (§19.10.5)', () => {
    const s = gpsScanState(edit({ formNumber: 'GPS-2', marked: true }));
    expect(s.required).toBe(true);
    expect(s.missing).toBe(true);
    expect(gpsScanState(edit({ formNumber: 'GPS-2', marked: true, slot: [fresh()] })).missing).toBe(false);
  });
});
