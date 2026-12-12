import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  documentLifecycleToDto,
  parseExpiresAt,
  resolveSlotExpiry,
} from './document-lifecycle';

/** The `extensions` bag of a 422 (or `{}`). */
function extensionsOf(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (e) {
    if (e instanceof UnprocessableEntityException) {
      const body = e.getResponse() as { extensions?: Record<string, unknown> };
      return body.extensions ?? {};
    }
    throw e;
  }
  throw new Error('expected a 422');
}

describe('parseExpiresAt (docs/30 §3 row 1)', () => {
  it('returns the date at UTC midnight (the @db.Date convention)', () => {
    expect(parseExpiresAt('driver', 'adr', '2027-04-30')).toEqual(
      new Date('2027-04-30T00:00:00.000Z'),
    );
  });

  it.each([undefined, null, ''])('required category + %p → 422 DOCUMENT_EXPIRY_REQUIRED', (raw) => {
    expect(extensionsOf(() => parseExpiresAt('driver', 'adr', raw, 'adrExpiresAt'))).toEqual({
      code: 'DOCUMENT_EXPIRY_REQUIRED',
      category: 'adr',
      field: 'adrExpiresAt',
    });
  });

  it('optional category: blank → null, a date → the date', () => {
    expect(parseExpiresAt('carrier', 'other', null)).toBeNull();
    expect(parseExpiresAt('carrier', 'other', '2027-01-01')).toEqual(
      new Date('2027-01-01T00:00:00.000Z'),
    );
  });

  it('none category: blank → null, a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    expect(parseExpiresAt('carrier', 'ceidg', undefined)).toBeNull();
    expect(extensionsOf(() => parseExpiresAt('carrier', 'krs', '2027-01-01'))).toMatchObject({
      code: 'DOCUMENT_EXPIRY_NOT_ALLOWED',
      category: 'krs',
    });
  });

  it.each(['gps', 'agreement'] as const)(
    'vehicle %s has no expiry since 2026-11-12: blank → null, a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED',
    (category) => {
      expect(parseExpiresAt('vehicle', category, null)).toBeNull();
      expect(parseExpiresAt('vehicle', category, '')).toBeNull();
      expect(extensionsOf(() => parseExpiresAt('vehicle', category, '2027-01-01'))).toEqual({
        code: 'DOCUMENT_EXPIRY_NOT_ALLOWED',
        category,
        field: 'expiresAt',
      });
    },
  );

  it('certyfikat XL has no expiry since 2026-11-23: blank → null, a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    for (const raw of [undefined, null, '']) {
      expect(parseExpiresAt('trailer', 'cert_xl', raw)).toBeNull();
    }
    expect(extensionsOf(() => parseExpiresAt('trailer', 'cert_xl', '2027-01-01'))).toEqual({
      code: 'DOCUMENT_EXPIRY_NOT_ALLOWED',
      category: 'cert_xl',
      field: 'expiresAt',
    });
  });

  it('a malformed date is a 400 (client encoding error)', () => {
    expect(() => parseExpiresAt('driver', 'adr', '31.12.2027')).toThrow(BadRequestException);
  });
});

describe('resolveSlotExpiry', () => {
  it('with a file: follows the category rule', () => {
    expect(
      resolveSlotExpiry({ kind: 'driver', category: 'adr', field: 'adrExpiresAt', raw: '2027-02-01', hasFile: true }),
    ).toEqual(new Date('2027-02-01T00:00:00.000Z'));
    expect(
      extensionsOf(() =>
        resolveSlotExpiry({ kind: 'driver', category: 'adr', field: 'adrExpiresAt', raw: undefined, hasFile: true }),
      ),
    ).toMatchObject({ code: 'DOCUMENT_EXPIRY_REQUIRED', field: 'adrExpiresAt' });
  });

  it('without a file: no date → null; a date → 422 DOCUMENT_EXPIRY_NOT_ALLOWED', () => {
    expect(
      resolveSlotExpiry({ kind: 'driver', category: 'adr', field: 'adrExpiresAt', raw: undefined, hasFile: false }),
    ).toBeNull();
    expect(
      extensionsOf(() =>
        resolveSlotExpiry({ kind: 'driver', category: 'adr', field: 'adrExpiresAt', raw: '2027-01-01', hasFile: false }),
      ),
    ).toMatchObject({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED', field: 'adrExpiresAt' });
  });
});

describe('documentLifecycleToDto', () => {
  const NOW = new Date('2026-10-29T11:00:00.000Z');
  const base = {
    expiresAt: new Date('2026-10-29T00:00:00.000Z'),
    reviewedAt: null,
    rejectReason: null,
    uploadedBy: { id: 'u-1', login: 'op', name: null },
  };

  it('maps the columns and computes the severity for approved files only', () => {
    expect(documentLifecycleToDto({ ...base, status: 'approved' }, NOW)).toEqual({
      expiresAt: '2026-10-29',
      status: 'approved',
      reviewedAt: null,
      rejectReason: null,
      expirySeverity: 'critical',
      uploadedBy: { id: 'u-1', login: 'op', name: null },
    });
    expect(documentLifecycleToDto({ ...base, status: 'pending' }, NOW).expirySeverity).toBeNull();
  });

  it('carries the verifier decision of a rejected file', () => {
    const reviewedAt = new Date('2026-10-28T08:00:00.000Z');
    expect(
      documentLifecycleToDto(
        { ...base, status: 'rejected', reviewedAt, rejectReason: 'Nieczytelny' },
        NOW,
      ),
    ).toMatchObject({
      status: 'rejected',
      reviewedAt: '2026-10-28T08:00:00.000Z',
      rejectReason: 'Nieczytelny',
      expirySeverity: null,
    });
  });
});
