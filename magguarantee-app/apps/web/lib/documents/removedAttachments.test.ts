// `removeAttachmentIds` of the vehicle / trailer / driver PATCH — never sent
// without `carrier_documents.delete` (docs/14 §13.2.6, 2026-11-04).

import { describe, expect, it } from 'vitest';

import type { FileUploadItem } from '@/components/ui/FileUpload';

import { collectRemovedIds } from './removedAttachments';

const stored = (id: string): FileUploadItem => ({
  kind: 'existing',
  id,
  fileName: `${id}.pdf`,
  size: 1,
  mimeType: 'application/pdf',
});
const fresh: FileUploadItem = {
  kind: 'new',
  localId: 'n-1',
  file: { name: 'new.pdf' } as unknown as File,
};

const ORIGINAL = [{ id: 'gps-1' }, { id: 'agr-1' }, { id: 'agr-2' }];

describe('collectRemovedIds', () => {
  it('a holder of .delete (admin, opiekun since 2026-11-12): the stored ids no slot holds any more', () => {
    const gps = [fresh];
    const agreement = [stored('agr-2')];
    expect(collectRemovedIds(ORIGINAL, [gps, agreement], true)).toEqual(['gps-1', 'agr-1']);
  });

  it('a holder of .delete who removed nothing: empty', () => {
    expect(
      collectRemovedIds(ORIGINAL, [[stored('gps-1')], [stored('agr-1'), stored('agr-2'), fresh]], true),
    ).toEqual([]);
  });

  it('without .delete (a revoked staff member): ALWAYS empty — even when the slots lost stored files', () => {
    expect(collectRemovedIds(ORIGINAL, [[fresh], []], false)).toEqual([]);
    expect(collectRemovedIds(ORIGINAL, [], false)).toEqual([]);
    expect(collectRemovedIds(ORIGINAL, [[stored('gps-1')], [stored('agr-1'), stored('agr-2')]], false)).toEqual(
      [],
    );
  });

  it('nothing stored (create mode): empty either way', () => {
    expect(collectRemovedIds([], [[fresh]], true)).toEqual([]);
    expect(collectRemovedIds([], [[fresh]], false)).toEqual([]);
  });
});
