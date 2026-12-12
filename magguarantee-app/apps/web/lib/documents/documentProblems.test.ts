import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE } from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

import {
  carrierDocumentRequiredProblem,
  documentExpiryProblem,
  isAttachmentRemoveForbidden,
  isRegistryKindMismatch,
  problemDetail,
  registryDetailsProblem,
} from './documentProblems';

const problem = (extensions: Record<string, unknown>): ApiResponseError =>
  new ApiResponseError(422, 'refused', { extensions });

describe('documentExpiryProblem', () => {
  it('reads the code and the date field of a slot refusal', () => {
    expect(
      documentExpiryProblem(
        problem({ code: 'DOCUMENT_EXPIRY_REQUIRED', category: 'adr', field: 'adrExpiresAt' }),
      ),
    ).toEqual({ code: 'DOCUMENT_EXPIRY_REQUIRED', field: 'adrExpiresAt' });
    expect(
      documentExpiryProblem(
        problem({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED', category: 'insurance', field: 'insuranceExpiresAt' }),
      ),
    ).toEqual({ code: 'DOCUMENT_EXPIRY_NOT_ALLOWED', field: 'insuranceExpiresAt' });
  });

  it('a Zod-refine refusal has no field', () => {
    expect(documentExpiryProblem(problem({ code: 'DOCUMENT_EXPIRY_REQUIRED' }))).toEqual({
      code: 'DOCUMENT_EXPIRY_REQUIRED',
      field: null,
    });
  });

  it('anything else is not an expiry problem', () => {
    expect(documentExpiryProblem(problem({ code: 'CARRIER_DOCUMENT_REQUIRED' }))).toBeNull();
    expect(documentExpiryProblem(new Error('boom'))).toBeNull();
    expect(documentExpiryProblem(new ApiResponseError(500, 'x'))).toBeNull();
  });
});

describe('carrierDocumentRequiredProblem', () => {
  it('lists the known missing categories', () => {
    expect(
      carrierDocumentRequiredProblem(
        problem({ code: 'CARRIER_DOCUMENT_REQUIRED', categories: ['insurance', 'krs', 'bogus', 'cabotage_de_insurance'] }),
      ),
    ).toEqual(['insurance', 'krs', 'cabotage_de_insurance']);
  });

  it('is null for other codes', () => {
    expect(carrierDocumentRequiredProblem(problem({ code: 'DOCUMENT_EXPIRY_REQUIRED' }))).toBeNull();
  });
});

describe('isRegistryKindMismatch', () => {
  it('matches only CARRIER_REGISTRY_KIND_MISMATCH', () => {
    expect(isRegistryKindMismatch(problem({ code: 'CARRIER_REGISTRY_KIND_MISMATCH', registryKind: null }))).toBe(true);
    expect(isRegistryKindMismatch(problem({ code: 'CARRIER_DOCUMENT_REQUIRED' }))).toBe(false);
  });
});

describe('registryDetailsProblem (docs/40)', () => {
  it('reads both codes — the service shape `{ code, fields }` and the Zod shape `{ code }`', () => {
    expect(
      registryDetailsProblem(problem({ code: 'CARRIER_REGISTRY_DETAILS_REQUIRED', fields: ['registryCountry'] })),
    ).toBe('required');
    expect(registryDetailsProblem(problem({ code: 'CARRIER_REGISTRY_DETAILS_REQUIRED' }))).toBe('required');
    expect(
      registryDetailsProblem(problem({ code: 'CARRIER_REGISTRY_DETAILS_NOT_ALLOWED', fields: ['registryDetails'] })),
    ).toBe('notAllowed');
  });

  it('is null for anything else', () => {
    expect(registryDetailsProblem(problem({ code: 'CARRIER_REGISTRY_KIND_MISMATCH' }))).toBeNull();
    expect(registryDetailsProblem(new Error('boom'))).toBeNull();
  });

  it('problemDetail — the api detail verbatim, or null', () => {
    expect(problemDetail(new ApiResponseError(422, 'x', { detail: 'Podaj kraj.' }))).toBe('Podaj kraj.');
    expect(problemDetail(new ApiResponseError(422, 'x', {}))).toBeNull();
    expect(problemDetail(new Error('boom'))).toBeNull();
  });
});

describe('isAttachmentRemoveForbidden', () => {
  it('matches only the 403 ATTACHMENT_REMOVE_FORBIDDEN of the fleet PATCH', () => {
    const forbidden = new ApiResponseError(403, ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE, {
      extensions: { code: 'ATTACHMENT_REMOVE_FORBIDDEN' },
    });
    expect(isAttachmentRemoveForbidden(forbidden)).toBe(true);
    // Matched by the code, never the text — the pre-2026-11-12 wording still
    // matches (a stale api build during a rollout).
    const legacyText = new ApiResponseError(403, 'Usuwanie plików wymaga uprawnienia administratora.', {
      extensions: { code: 'ATTACHMENT_REMOVE_FORBIDDEN' },
    });
    expect(isAttachmentRemoveForbidden(legacyText)).toBe(true);
    // A bare 403 (no code) is the generic «forbidden», not this refusal.
    expect(isAttachmentRemoveForbidden(new ApiResponseError(403, 'Forbidden'))).toBe(false);
    expect(isAttachmentRemoveForbidden(problem({ code: 'DOCUMENT_EXPIRY_REQUIRED' }))).toBe(false);
    expect(isAttachmentRemoveForbidden(new Error('boom'))).toBe(false);
  });

  it('the PL form line (`fileUpload.removeForbidden`) is the shared fallback text — no «administrator» since 2026-11-12', () => {
    const file = fileURLToPath(new URL('../../messages/pl.json', import.meta.url));
    const pl = JSON.parse(readFileSync(file, 'utf8')) as { fileUpload: Record<string, unknown> };
    expect(ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE).toBe('Brak uprawnień do usuwania plików.');
    expect(pl.fileUpload.removeForbidden).toBe(ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE);
  });
});
