// docs/31 §2 «Na porozumieniu», §3 п. 4, 26 — the shared predicate (flag +
// approved live porozumienie scan). The watchdog anchor `effectiveAgreementSince`
// that lived here was removed on 2026-11-12 (idle clocks start at the first
// zjechał).

import { describe, expect, it } from 'vitest';

import {
  AGREEMENT_SCAN_CATEGORY,
  effectiveAgreementScan,
  isAgreementEffective,
  type AgreementScanLike,
} from '../src/domain/agreement-effective';
import * as barrel from '../src';

function scan(overrides: Partial<AgreementScanLike> = {}): AgreementScanLike {
  return {
    category: 'agreement',
    status: 'approved',
    expiresAt: '2027-12-31',
    deletedAt: null,
    ...overrides,
  };
}

describe('isAgreementEffective', () => {
  it('flag on + approved live scan → effective', () => {
    expect(isAgreementEffective({ agreement: true, attachments: [scan()] })).toBe(true);
  });

  it('flag off or NULL → never effective, even with an approved scan', () => {
    expect(isAgreementEffective({ agreement: false, attachments: [scan()] })).toBe(false);
    expect(isAgreementEffective({ agreement: null, attachments: [scan()] })).toBe(false);
  });

  it('flag on + no scan → not effective', () => {
    expect(isAgreementEffective({ agreement: true, attachments: [] })).toBe(false);
  });

  it('flag on + only a GPS file → not effective (the category matters)', () => {
    expect(
      isAgreementEffective({ agreement: true, attachments: [scan({ category: 'gps' })] }),
    ).toBe(false);
  });

  it('a pending scan does not count (docs/30 §3 row 3)', () => {
    expect(
      isAgreementEffective({ agreement: true, attachments: [scan({ status: 'pending' })] }),
    ).toBe(false);
  });

  it('a rejected scan does not count', () => {
    expect(
      isAgreementEffective({ agreement: true, attachments: [scan({ status: 'rejected' })] }),
    ).toBe(false);
  });

  it('a soft-deleted approved scan does not count', () => {
    expect(
      isAgreementEffective({
        agreement: true,
        attachments: [scan({ deletedAt: new Date('2026-10-01T08:00:00.000Z') })],
      }),
    ).toBe(false);
  });

  it('an approved but EXPIRED scan still counts (docs/31 §3 п. 26)', () => {
    expect(
      isAgreementEffective({ agreement: true, attachments: [scan({ expiresAt: '2020-01-31' })] }),
    ).toBe(true);
  });

  it('one approved scan among pending / rejected ones is enough', () => {
    expect(
      isAgreementEffective({
        agreement: true,
        attachments: [scan({ status: 'rejected' }), scan(), scan({ status: 'pending' })],
      }),
    ).toBe(true);
  });

  it('accepts rows without deletedAt (repository reads of live rows)', () => {
    expect(
      isAgreementEffective({
        agreement: true,
        attachments: [{ category: 'agreement', status: 'approved', expiresAt: null }],
      }),
    ).toBe(true);
  });
});

describe('effectiveAgreementScan', () => {
  it('picks the approved live agreement scan with the latest expiry', () => {
    const older = scan({ expiresAt: '2026-12-31' });
    const newer = scan({ expiresAt: '2027-06-30' });
    const pendingLater = scan({ expiresAt: '2030-01-01', status: 'pending' });
    const gps = scan({ category: 'gps', expiresAt: '2031-01-01' });
    expect(effectiveAgreementScan([older, newer, pendingLater, gps])).toBe(newer);
  });

  it('null when nothing counts', () => {
    expect(effectiveAgreementScan([scan({ status: 'pending' })])).toBeNull();
    expect(effectiveAgreementScan([])).toBeNull();
  });

  it('the category constant is the porozumienie category', () => {
    expect(AGREEMENT_SCAN_CATEGORY).toBe('agreement');
  });
});

describe('barrel', () => {
  it('re-exports the predicate from @magguarantee/shared', () => {
    expect(barrel.isAgreementEffective).toBe(isAgreementEffective);
    expect(barrel.effectiveAgreementScan).toBe(effectiveAgreementScan);
    expect('effectiveAgreementSince' in barrel).toBe(false);
  });
});
