import { describe, expect, it } from 'vitest';

import { ApiResponseError } from '@/lib/api/client';

import {
  explainDraftState,
  explainErrorKind,
  explanationAuthor,
} from './explanation';

function problem(status: number, code?: string): ApiResponseError {
  return new ApiResponseError(status, 'detail', {
    detail: 'detail',
    ...(code ? { extensions: { code } } : {}),
  });
}

const BY = { id: '00000000-0000-4000-8000-000000000001', login: 'jnowak' };

describe('explanationAuthor', () => {
  it('prefers the name, falls back to the login', () => {
    expect(explanationAuthor({ by: { ...BY, name: 'Jan Nowak' } })).toBe('Jan Nowak');
    expect(explanationAuthor({ by: { ...BY, name: null } })).toBe('jnowak');
    expect(explanationAuthor({ by: { ...BY, name: '  ' } })).toBe('jnowak');
  });

  it('is null for a deleted author', () => {
    expect(explanationAuthor({ by: null })).toBeNull();
  });
});

describe('explainErrorKind', () => {
  it('maps the two explanation codes', () => {
    expect(explainErrorKind(problem(403, 'DAILY_KM_EXPLAIN_FORBIDDEN'))).toBe('forbidden');
    expect(explainErrorKind(problem(422, 'DAILY_KM_NOT_RECORDED'))).toBe('notRecorded');
  });

  it('treats any other 403 (permission revoked) as forbidden', () => {
    expect(explainErrorKind(problem(403))).toBe('forbidden');
    expect(explainErrorKind(problem(403, 'PERMISSION_DENIED'))).toBe('forbidden');
  });

  it('leaves everything else to the generic message', () => {
    expect(explainErrorKind(problem(422, 'SOMETHING_ELSE'))).toBeUndefined();
    expect(explainErrorKind(problem(500))).toBeUndefined();
    expect(explainErrorKind(new Error('network'))).toBeUndefined();
    expect(explainErrorKind(null)).toBeUndefined();
  });
});

describe('explainDraftState', () => {
  it('cannot save an unchanged text (trim-insensitive)', () => {
    expect(explainDraftState('Czekał na załadunek', 'Czekał na załadunek  ')).toEqual({
      canSave: false,
      clears: false,
    });
  });

  it('cannot save an empty draft when there is no explanation', () => {
    expect(explainDraftState(null, '   ')).toEqual({ canSave: false, clears: true });
    expect(explainDraftState(undefined, '')).toEqual({ canSave: false, clears: true });
  });

  it('saves a new or changed text', () => {
    expect(explainDraftState(null, 'Awaria')).toEqual({ canSave: true, clears: false });
    expect(explainDraftState('Awaria', 'Awaria naczepy')).toEqual({
      canSave: true,
      clears: false,
    });
  });

  it('an emptied existing explanation saves as a clear', () => {
    expect(explainDraftState('Awaria', '')).toEqual({ canSave: true, clears: true });
  });
});
