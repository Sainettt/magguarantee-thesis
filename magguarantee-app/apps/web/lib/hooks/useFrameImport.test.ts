// docs/34 stage 5 (docs/14 §23.0 V11): after a Frame import every view fed by
// daily km or `Vehicle.lastDroveAt` refetches — and nothing else does.

import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { FRAME_IMPORT_INVALIDATE_KEYS, invalidateAfterFrameImport } from './useFrameImport';

describe('invalidateAfterFrameImport', () => {
  it('lists the km-fed key families', () => {
    expect(FRAME_IMPORT_INVALIDATE_KEYS).toEqual([
      ['vehicles'],
      ['claims', 'preview'],
      ['opiekun', 'kontrola'],
      ['fleet', 'my'],
      ['fleet', 'planista'],
      ['fleet', 'dyspozytor'],
    ]);
  });

  it('marks exactly those queries stale', async () => {
    const qc = new QueryClient();
    const stale: QueryKey[] = [
      ['vehicles', 'daily-km', 'board', '2026-W45'],
      ['vehicles', 'daily-km', 'report', '2026-W44'],
      ['vehicles', 'daily-km', 'history', 'v1', null, null],
      ['vehicles', 'list', { carrierId: 'c1', limit: 100 }],
      ['claims', 'preview', { vehicleId: 'v1' }],
      ['opiekun', 'kontrola', {}],
      ['fleet', 'my', { includeInactive: false }],
      ['fleet', 'planista'],
      ['fleet', 'dyspozytor'],
    ];
    const kept: QueryKey[] = [
      ['claims', 'list', {}],
      ['opiekun', 'fleet'],
      ['delegations', 'list', {}],
      ['gps-devices'],
    ];
    for (const key of [...stale, ...kept]) qc.setQueryData(key, { ok: true });

    await invalidateAfterFrameImport(qc);

    for (const key of stale) expect(qc.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    for (const key of kept) expect(qc.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(false);
  });
});
