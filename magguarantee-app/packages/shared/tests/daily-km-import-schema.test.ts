// «Importuj z Frame» contract (docs/34 stage 4, docs/14 §23.9): the
// `overwriteVehicleIds` text part, the error codes and the response shapes.

import { describe, expect, it } from 'vitest';

import { normalizeFleetNumber } from '../src/domain/fleet-number';
import {
  FRAME_IMPORT_MAX_BYTES,
  FRAME_IMPORT_MAX_OVERWRITES,
  FrameImportBodySchema,
  FrameImportErrorCodeSchema,
  FrameImportPreviewSchema,
  FrameImportResultSchema,
  FrameImportSkippedReasonSchema,
  FrameImportUnmatchedReasonSchema,
} from '../src/schemas/daily-km-import';
import * as barrel from '../src';

const A = '7f1c2a7e-3b9d-4c55-9d1e-2f4a8b6c0d11';
const B = '0b9a2f1e-5c4d-4e3f-8a2b-1c0d9e8f7a6b';

describe('normalizeFleetNumber (docs/34 decision 2)', () => {
  it.each([
    ['MOB124', 'MOB124'],
    ['mob124', 'MOB124'],
    [' mob 124 ', 'MOB124'],
    ['PY 2848L', 'PY2848L'],
    ['py 2848l', 'PY2848L'],
    ['WGM\t12 34', 'WGM1234'],
    ['   ', ''],
  ])('%j → %j', (input, key) => {
    expect(normalizeFleetNumber(input)).toBe(key);
  });

  it('folds only case and spaces — punctuation stays significant', () => {
    expect(normalizeFleetNumber('WGM-1234')).not.toBe(normalizeFleetNumber('WGM1234'));
  });

  it('is exported from the package barrel', () => {
    expect(barrel.normalizeFleetNumber).toBe(normalizeFleetNumber);
    expect(barrel.FrameImportPreviewSchema).toBe(FrameImportPreviewSchema);
  });
});

describe('FrameImportBodySchema — the overwriteVehicleIds text part', () => {
  it('absent / blank → []', () => {
    expect(FrameImportBodySchema.parse({})).toEqual({ overwriteVehicleIds: [] });
    expect(FrameImportBodySchema.parse({ overwriteVehicleIds: '' })).toEqual({ overwriteVehicleIds: [] });
    expect(FrameImportBodySchema.parse({ overwriteVehicleIds: '  ' })).toEqual({ overwriteVehicleIds: [] });
  });

  it('a JSON array string of uuids, duplicates collapsed', () => {
    const body = FrameImportBodySchema.parse({ overwriteVehicleIds: JSON.stringify([A, B, A]) });
    expect(body.overwriteVehicleIds).toEqual([A, B]);
  });

  it('an already-parsed array (JSON body) works too', () => {
    expect(FrameImportBodySchema.parse({ overwriteVehicleIds: [B] }).overwriteVehicleIds).toEqual([B]);
  });

  it.each([
    ['not JSON', 'nope'],
    ['a JSON object', '{"a":1}'],
    ['a non-uuid', JSON.stringify(['MOB124'])],
    ['a number', '5'],
  ])('rejects %s', (_label, value) => {
    expect(FrameImportBodySchema.safeParse({ overwriteVehicleIds: value }).success).toBe(false);
  });

  it('caps the list', () => {
    const many = Array.from({ length: FRAME_IMPORT_MAX_OVERWRITES + 1 }, () => A);
    expect(FrameImportBodySchema.safeParse({ overwriteVehicleIds: many }).success).toBe(false);
  });

  it('is strict — a stray text part is a 400', () => {
    expect(FrameImportBodySchema.safeParse({ overwriteVehicleIds: '[]', date: '2026-11-05' }).success).toBe(false);
  });
});

describe('codes and limits', () => {
  it('five stable 422 codes', () => {
    expect(FrameImportErrorCodeSchema.options).toEqual([
      'FRAME_IMPORT_NOT_XLSX',
      'FRAME_IMPORT_NOT_FRAME',
      'FRAME_IMPORT_MULTI_DAY',
      'FRAME_IMPORT_NOT_PAST',
      'FRAME_IMPORT_NO_DATA',
    ]);
  });

  it('reason codes of «nie znaleziono» / «pominięto»', () => {
    expect(FrameImportUnmatchedReasonSchema.options).toEqual(['notFound', 'ambiguous', 'deleted']);
    expect(FrameImportSkippedReasonSchema.options).toEqual(['inactive', 'duplicate']);
  });

  it('2 MB upload limit (decision 19)', () => {
    expect(FRAME_IMPORT_MAX_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('response shapes', () => {
  const vehicle = { id: A, plateNumber: 'TST1001', sideNumber: '117', carrier: { id: B, name: 'Trans Test' } };

  it('a preview with every kind of row parses', () => {
    const preview = {
      date: '2026-11-05',
      fileRows: 4,
      alreadyImported: { at: '2026-11-06T14:12:00.000Z', by: { id: B, name: 'Anna Testowa' } },
      summary: { km: 1, zeroKm: 0, idle: 0, noData: 1, notFound: 1, skipped: 1, conflicts: 1 },
      rows: [
        {
          vehicle,
          number: 'MOB901',
          matchedByPlate: false,
          fileKm: 632.7,
          write: { state: 'drove', km: 632.7 },
          current: { state: 'drove', km: 580, source: 'manual' },
          unchanged: false,
          conflict: true,
          outsideTrip: false,
        },
        {
          vehicle: { ...vehicle, sideNumber: null, carrier: null },
          number: 'TST1001',
          matchedByPlate: true,
          fileKm: null,
          write: null,
          current: null,
          unchanged: false,
          conflict: false,
          outsideTrip: false,
        },
      ],
      unmatched: [{ number: 'MOB999', km: 10.5, reason: 'notFound' }],
      skipped: [{ vehicle, number: 'MOB902', km: null, reason: 'inactive' }],
    };
    expect(FrameImportPreviewSchema.parse(preview)).toEqual(preview);
  });

  it('alreadyImported may be null, and its author may be unknown', () => {
    const base = {
      date: '2026-11-05',
      fileRows: 0,
      summary: { km: 0, zeroKm: 0, idle: 0, noData: 0, notFound: 0, skipped: 0, conflicts: 0 },
      rows: [],
      unmatched: [],
      skipped: [],
    };
    expect(FrameImportPreviewSchema.safeParse({ ...base, alreadyImported: null }).success).toBe(true);
    expect(
      FrameImportPreviewSchema.safeParse({
        ...base,
        alreadyImported: { at: '2026-11-06T14:12:00.000Z', by: null },
      }).success,
    ).toBe(true);
  });

  it('the import result', () => {
    const r = { date: '2026-11-05', written: 187, skipped: 1, conflictsKept: 3 };
    expect(FrameImportResultSchema.parse(r)).toEqual(r);
    expect(FrameImportResultSchema.safeParse({ ...r, written: -1 }).success).toBe(false);
  });
});
