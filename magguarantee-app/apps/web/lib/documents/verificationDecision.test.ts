// docs/14 §19.4 C.6 / C.7, docs/13 «Document verification» — which refusal an
// approve / reject error is, and the reject-reason rule (≥ 3 after trim).

import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_NOT_PENDING,
  DOCUMENT_REJECT_REASON_MAX as SHARED_MAX,
  DOCUMENT_REJECT_REASON_MIN as SHARED_MIN,
  DOCUMENT_REJECT_REASON_REQUIRED,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

import {
  DOCUMENT_REJECT_REASON_MAX,
  DOCUMENT_REJECT_REASON_MIN,
  rejectReasonFormSchema,
  verificationDecisionError,
} from './verificationDecision';

const problem = (status: number, extensions?: Record<string, unknown>) =>
  new ApiResponseError(status, 'detail', extensions ? { extensions } : {});

describe('verificationDecisionError', () => {
  it.each([
    ['409 DOCUMENT_NOT_PENDING (status known)', problem(409, { code: DOCUMENT_NOT_PENDING, status: 'approved' }), 'stale'],
    ['409 DOCUMENT_NOT_PENDING (lost race, no status)', problem(409, { code: DOCUMENT_NOT_PENDING }), 'stale'],
    ['409 without a code', problem(409), 'stale'],
    ['404 — the file or its entity was deleted', problem(404), 'stale'],
    ['422 DOCUMENT_REJECT_REASON_REQUIRED', problem(422, { code: DOCUMENT_REJECT_REASON_REQUIRED }), 'reasonTooShort'],
    ['422 with another code', problem(422, { code: 'SOMETHING_ELSE' }), 'generic'],
    ['400 shape error', problem(400), 'generic'],
    ['403 (right revoked mid-session)', problem(403), 'generic'],
    ['500', problem(500), 'generic'],
    ['503', problem(503), 'generic'],
    ['network (fetch TypeError)', new TypeError('Failed to fetch'), 'generic'],
    ['anything else', new Error('boom'), 'generic'],
  ] as const)('%s → %s', (_name, err, kind) => {
    expect(verificationDecisionError(err)).toBe(kind);
  });
});

describe('rejectReasonFormSchema (C.7)', () => {
  const schema = rejectReasonFormSchema({ tooShort: 'too short' });
  const errorOf = (reason: string) => {
    const r = schema.safeParse({ reason });
    return r.success ? null : r.error.issues[0]?.message;
  };

  it('uses the shared bounds', () => {
    expect(DOCUMENT_REJECT_REASON_MIN).toBe(SHARED_MIN);
    expect(DOCUMENT_REJECT_REASON_MAX).toBe(SHARED_MAX);
    expect([DOCUMENT_REJECT_REASON_MIN, DOCUMENT_REJECT_REASON_MAX]).toEqual([3, 500]);
  });

  it.each(['', '   ', 'ab', '  ab  ', '\n a \n'])('%j is refused with the localised message', (reason) => {
    expect(errorOf(reason)).toBe('too short');
  });

  it.each(['abc', '  abc  ', 'Nieczytelny skan', 'x'.repeat(DOCUMENT_REJECT_REASON_MAX)])(
    '%j is accepted (≥ 3 after trim)',
    (reason) => {
      expect(errorOf(reason)).toBeNull();
    },
  );
});
