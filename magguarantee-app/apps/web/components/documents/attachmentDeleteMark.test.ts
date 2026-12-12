// docs/14 §19.13.8 (owner's answer 2026-11-20) — the delete confirmation warns
// only when the api would ADD the category's mark: the LAST approved, live
// umowa GPS of a tractor with a mounted device / certyfikat XL of a trailer
// with «Certyfikat XL» / świadectwo ADR of a driver with ADR. Cross-checked
// against the shared rule the api runs (`syncPendingStateKeys`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  syncPendingStateKeys,
  type DocumentStatus,
  type DriverAttachmentDto,
  type GpsDeviceRef,
  type TrailerAttachmentDto,
  type VehicleAttachmentDto,
} from '@magguarantee/shared';

import {
  attachmentDeleteAddsMark,
  autoMarkOfCategory,
  deleteMarkCheckTarget,
  type DeleteMarkRecord,
} from './attachmentDeleteMark';

const FILE_BASE = {
  fileName: 'scan.pdf',
  mimeType: 'application/pdf',
  size: 1000,
  uploadedById: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  expiresAt: null,
  reviewedAt: null,
  rejectReason: null,
  expirySeverity: null,
  uploadedBy: null,
} as const;

function vFile(
  id: string,
  category: VehicleAttachmentDto['category'],
  status: DocumentStatus = 'approved',
): VehicleAttachmentDto {
  return { ...FILE_BASE, id, vehicleId: 'veh', category, status };
}
function tFile(id: string, status: DocumentStatus = 'approved'): TrailerAttachmentDto {
  // Certyfikat XL has no date since 2026-11-23 (`FILE_BASE.expiresAt` = null).
  return { ...FILE_BASE, id, trailerId: 'tr', category: 'cert_xl', status };
}
function dFile(id: string, status: DocumentStatus = 'approved'): DriverAttachmentDto {
  return { ...FILE_BASE, id, driverId: 'dr', category: 'adr', status, expiresAt: '2027-01-01' };
}

const MOUNTED: GpsDeviceRef = { id: 'g1', number: 'GPS-1', gpsId: null, status: 'uzywany' };

function vehicle(
  attachments: VehicleAttachmentDto[],
  over: Partial<Extract<DeleteMarkRecord, { kind: 'vehicle' }>['record']> = {},
): DeleteMarkRecord {
  return {
    kind: 'vehicle',
    record: { gpsDevice: MOUNTED, gb: true, it: true, fr: false, attachments, pendingFields: [], ...over },
  };
}
function trailer(attachments: TrailerAttachmentDto[], certXl: boolean | null = true, pendingFields: string[] = []): DeleteMarkRecord {
  return { kind: 'trailer', record: { certXl, attachments, pendingFields } };
}
function driver(attachments: DriverAttachmentDto[], adr = true, pendingFields: string[] = []): DeleteMarkRecord {
  return { kind: 'driver', record: { adr, attachments, pendingFields } };
}

describe('autoMarkOfCategory — only the three auto-marked categories', () => {
  it('umowa GPS / cert XL / świadectwo ADR → their mark', () => {
    expect(autoMarkOfCategory('vehicle', 'gps')).toBe('gpsAgreementScan');
    expect(autoMarkOfCategory('trailer', 'cert_xl')).toBe('certXlFile');
    expect(autoMarkOfCategory('driver', 'adr')).toBe('adrCertificateFile');
  });

  it('porozumienie and anything else → none', () => {
    expect(autoMarkOfCategory('vehicle', 'agreement')).toBeNull();
    expect(autoMarkOfCategory('vehicle', 'cert_xl')).toBeNull();
    expect(autoMarkOfCategory('driver', 'other')).toBeNull();
  });
});

describe('deleteMarkCheckTarget — read the record only when it can matter', () => {
  const approved = { status: 'approved', entityId: 'veh' };

  it('an approved file of an auto-marked fleet category → read that record', () => {
    expect(deleteMarkCheckTarget({ entityKind: 'vehicle', category: 'gps' }, approved)).toEqual({
      kind: 'vehicle',
      entityId: 'veh',
    });
    expect(deleteMarkCheckTarget({ entityKind: 'trailer', category: 'cert_xl' }, approved)).toEqual({
      kind: 'trailer',
      entityId: 'veh',
    });
    expect(deleteMarkCheckTarget({ entityKind: 'driver', category: 'adr' }, approved)).toEqual({
      kind: 'driver',
      entityId: 'veh',
    });
  });

  it('a pending / rejected file, porozumienie, a company file, nothing picked → no read', () => {
    const gps = { entityKind: 'vehicle', category: 'gps' };
    expect(deleteMarkCheckTarget(gps, { status: 'pending', entityId: 'veh' })).toBeNull();
    expect(deleteMarkCheckTarget(gps, { status: 'rejected', entityId: 'veh' })).toBeNull();
    expect(deleteMarkCheckTarget({ entityKind: 'vehicle', category: 'agreement' }, approved)).toBeNull();
    expect(deleteMarkCheckTarget({ entityKind: 'company', category: 'insurance' }, { status: 'approved', entityId: null })).toBeNull();
    expect(deleteMarkCheckTarget(gps, null)).toBeNull();
    expect(deleteMarkCheckTarget(null, approved)).toBeNull();
  });
});

describe('attachmentDeleteAddsMark — vehicle umowa GPS', () => {
  it('the last approved umowa of a tractor with a mounted device → warn', () => {
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps'), vFile('p1', 'agreement')]), 'u1')).toBe(true);
  });

  it('another approved umowa stays → no warning (a pending / rejected one does not count)', () => {
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps'), vFile('u2', 'gps')]), 'u1')).toBe(false);
    expect(
      attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps'), vFile('u2', 'gps', 'pending')]), 'u1'),
    ).toBe(true);
    expect(
      attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps'), vFile('u2', 'gps', 'rejected')]), 'u1'),
    ).toBe(true);
  });

  it('no device / a device not mounted → no warning', () => {
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps')], { gpsDevice: null }), 'u1')).toBe(false);
    expect(
      attachmentDeleteAddsMark(
        vehicle([vFile('u1', 'gps')], { gpsDevice: { ...MOUNTED, status: 'serwis' } }),
        'u1',
      ),
    ).toBe(false);
  });

  it('deleting a pending / rejected umowa or a porozumienie → no warning', () => {
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps', 'pending')]), 'u1')).toBe(false);
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps', 'rejected')]), 'u1')).toBe(false);
    // Even with no approved umowa at all, a porozumienie delete is not about it.
    expect(attachmentDeleteAddsMark(vehicle([vFile('p1', 'agreement')]), 'p1')).toBe(false);
  });

  it('the mark is already there → nothing is added, no warning', () => {
    expect(
      attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps')], { pendingFields: ['gpsAgreementScan'] }), 'u1'),
    ).toBe(false);
  });

  it('an unknown attachment id → no warning', () => {
    expect(attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps')]), 'zzz')).toBe(false);
  });

  it('other marks on the record do not change the answer', () => {
    expect(
      attachmentDeleteAddsMark(vehicle([vFile('u1', 'gps')], { pendingFields: ['type', 'countries'] }), 'u1'),
    ).toBe(true);
  });
});

describe('attachmentDeleteAddsMark — trailer certyfikat XL, driver świadectwo ADR', () => {
  it('the last approved XL certificate while «Certyfikat XL» is ticked → warn', () => {
    expect(attachmentDeleteAddsMark(trailer([tFile('x1')]), 'x1')).toBe(true);
    expect(attachmentDeleteAddsMark(trailer([tFile('x1'), tFile('x2')]), 'x1')).toBe(false);
    expect(attachmentDeleteAddsMark(trailer([tFile('x1')], false), 'x1')).toBe(false);
    expect(attachmentDeleteAddsMark(trailer([tFile('x1')], null), 'x1')).toBe(false);
    expect(attachmentDeleteAddsMark(trailer([tFile('x1')], true, ['certXlFile']), 'x1')).toBe(false);
  });

  it('the last approved ADR certificate while ADR is ticked → warn', () => {
    expect(attachmentDeleteAddsMark(driver([dFile('a1')]), 'a1')).toBe(true);
    expect(attachmentDeleteAddsMark(driver([dFile('a1'), dFile('a2')]), 'a1')).toBe(false);
    expect(attachmentDeleteAddsMark(driver([dFile('a1')], false), 'a1')).toBe(false);
    expect(attachmentDeleteAddsMark(driver([dFile('a1', 'pending')]), 'a1')).toBe(false);
  });

  it('an expired but approved certificate still counts (expiry does not matter to the mark)', () => {
    const expired = { ...tFile('x2'), expiresAt: '2020-01-01' };
    expect(attachmentDeleteAddsMark(trailer([tFile('x1'), expired]), 'x1')).toBe(false);
  });
});

describe('same answer as the api rule (shared syncPendingStateKeys)', () => {
  const cases: [string, DeleteMarkRecord, string][] = [
    ['vehicle last umowa', vehicle([vFile('u1', 'gps')]), 'u1'],
    ['vehicle two umowy', vehicle([vFile('u1', 'gps'), vFile('u2', 'gps')]), 'u1'],
    ['vehicle no device', vehicle([vFile('u1', 'gps')], { gpsDevice: null }), 'u1'],
    ['trailer last XL', trailer([tFile('x1')]), 'x1'],
    ['trailer XL off', trailer([tFile('x1')], false), 'x1'],
    ['driver last ADR', driver([dFile('a1')]), 'a1'],
    ['driver ADR off', driver([dFile('a1')], false), 'a1'],
  ];

  it.each(cases)('%s', (_name, input, id) => {
    const r = input.record;
    const after = { ...r, attachments: r.attachments.filter((a) => a.id !== id) };
    const synced =
      input.kind === 'vehicle'
        ? syncPendingStateKeys('vehicle', r.pendingFields, after as typeof input.record)
        : input.kind === 'trailer'
          ? syncPendingStateKeys('trailer', r.pendingFields, after as typeof input.record)
          : syncPendingStateKeys('driver', r.pendingFields, after as typeof input.record);
    const apiAdds = synced.some((key) => !r.pendingFields.includes(key));
    expect(attachmentDeleteAddsMark(input, id)).toBe(apiAdds);
  });
});

describe.each(['pl', 'en'] as const)('%s — the warning copy', (locale) => {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  const t = createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  });

  it('one sentence per kind, each naming the mark and the trip consequence', () => {
    const mark = locale === 'pl' ? '„Do uzupełnienia”' : '“To complete”';
    const trip = locale === 'pl' ? 'do wyjazdu' : 'for a trip';
    const texts = (['vehicle', 'trailer', 'driver'] as const).map((kind) =>
      t('opieka.documents.deleteMarkWarning', { kind }),
    );
    expect(new Set(texts).size).toBe(3);
    for (const text of texts) {
      expect(text).toContain(mark);
      expect(text).toContain(trip);
    }
  });
});
