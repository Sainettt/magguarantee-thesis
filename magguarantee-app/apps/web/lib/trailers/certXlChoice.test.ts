// docs/14 §19.15 — «Certyfikat XL» of the staff trailer form: Brak / Jest,
// ważny / Jest, nieważny over (`certXl`, `certXlValid`), against the REAL
// shared schemas the form validates with.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { zodResolver } from '@hookform/resolvers/zod';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import type { FieldValues, Resolver, ResolverOptions } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import {
  CreateTrailerFillModeSchema,
  CreateTrailerSchema,
  TRAILER_CERT_XL_STATES,
  TRAILER_CERT_XL_VALID_NOT_ALLOWED,
  TRAILER_CERT_XL_VALID_REQUIRED,
  UpdateTrailerObjectSchema,
  certXlValidProblem,
  trailerCreateRefine,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';

import {
  CERT_XL_CHOICES,
  CERT_XL_UNANSWERED,
  certXlChoiceOf,
  certXlCreateSeed,
  certXlPairOf,
  certXlSeedOf,
  certXlValidProblemOf,
  withCertXlChoice,
} from './certXlChoice';

const MESSAGE = 'Wybierz jedną z opcji.';
const OPTIONS = { shouldUseNativeValidation: false, fields: {} } as unknown as ResolverOptions<FieldValues>;

const CREATE = {
  carrierId: '00000000-0000-4000-8000-000000000001',
  plateNumber: 'NA 0001',
  trailerTypeId: '00000000-0000-4000-8000-000000000002',
  sideClearance: 0.5,
  belts: false,
  beams: false,
  slidingRoof: false,
  edscha: false,
  palletBox: false,
  multilock: false,
};

function run(resolver: Resolver<FieldValues>, values: FieldValues) {
  return Promise.resolve(resolver(values, undefined, OPTIONS));
}

describe('certXlChoiceOf / certXlPairOf — the table of §19.15.1', () => {
  it('each option writes its pair and reads back as itself', () => {
    expect(certXlPairOf('none')).toEqual({ certXl: false, certXlValid: null });
    expect(certXlPairOf('valid')).toEqual({ certXl: true, certXlValid: true });
    expect(certXlPairOf('invalid')).toEqual({ certXl: true, certXlValid: false });
    for (const choice of CERT_XL_CHOICES) {
      const pair = certXlPairOf(choice);
      expect(certXlChoiceOf(pair.certXl, pair.certXlValid)).toBe(choice);
    }
  });

  it('every pair an option writes is one the shared pair rule accepts', () => {
    for (const choice of CERT_XL_CHOICES) {
      const pair = certXlPairOf(choice);
      expect(certXlValidProblem(pair.certXl, pair.certXlValid)).toBeNull();
    }
  });

  it('no answer, or «Jest» without its answer → no option selected', () => {
    expect(certXlChoiceOf(null, null)).toBeUndefined();
    expect(certXlChoiceOf(undefined, undefined)).toBeUndefined();
    expect(certXlChoiceOf(true, null)).toBeUndefined();
    expect(certXlChoiceOf(true, undefined)).toBeUndefined();
  });

  it('the screen order is Brak · Jest, ważny · Jest, nieważny', () => {
    expect(CERT_XL_CHOICES).toEqual(['none', 'valid', 'invalid']);
  });
});

describe('seeds (§19.15.0 D4)', () => {
  it('create — «Brak»; in the data-fill mode — no option', () => {
    expect(certXlChoiceOf(certXlCreateSeed(false).certXl, certXlCreateSeed(false).certXlValid)).toBe('none');
    expect(certXlCreateSeed(true)).toEqual(CERT_XL_UNANSWERED);
  });

  it('edit — the stored state; `true` + `null` opens unanswered; a legacy `null` reads «Brak»', () => {
    expect(certXlSeedOf({ certXl: false, certXlValid: null })).toEqual(certXlPairOf('none'));
    expect(certXlSeedOf({ certXl: true, certXlValid: true })).toEqual(certXlPairOf('valid'));
    expect(certXlSeedOf({ certXl: true, certXlValid: false })).toEqual(certXlPairOf('invalid'));
    expect(certXlSeedOf({ certXl: true, certXlValid: null })).toEqual(CERT_XL_UNANSWERED);
    expect(certXlSeedOf({ certXl: null, certXlValid: null })).toEqual(certXlPairOf('none'));
  });
});

describe('withCertXlChoice — the resolver of the form', () => {
  const strictCreate = withCertXlChoice(zodResolver(CreateTrailerSchema) as Resolver<FieldValues>, {
    required: true,
    message: MESSAGE,
  });
  const fillCreate = withCertXlChoice(
    zodResolver(CreateTrailerFillModeSchema) as Resolver<FieldValues>,
    { required: false, message: MESSAGE },
  );
  const edit = withCertXlChoice(
    zodResolver(UpdateTrailerObjectSchema.passthrough().superRefine(trailerCreateRefine)) as Resolver<FieldValues>,
    { required: true, message: MESSAGE },
  );

  it.each(CERT_XL_CHOICES)('strict create, «%s» → passes with its pair', async (choice) => {
    const result = await run(strictCreate, { ...CREATE, ...certXlPairOf(choice) });
    expect(result.errors).toEqual({});
    expect(result.values).toMatchObject({ certXl: certXlPairOf(choice).certXl });
  });

  it('strict create without an answer → the group error, nothing substituted', async () => {
    const result = await run(strictCreate, { ...CREATE, ...CERT_XL_UNANSWERED });
    expect(result.values).toEqual({});
    expect(result.errors).toEqual({ certXl: { type: 'required', message: MESSAGE } });
  });

  it('the group error rides along with the other field errors', async () => {
    const result = await run(strictCreate, { ...CREATE, plateNumber: '', ...CERT_XL_UNANSWERED });
    expect(Object.keys(result.errors)).toEqual(['plateNumber', 'certXl']);
  });

  it('fill-mode create without an answer → passes, and no `certXl` reaches the values', async () => {
    const result = await run(fillCreate, { carrierId: CREATE.carrierId, plateNumber: 'NA 1', ...CERT_XL_UNANSWERED });
    expect(result.errors).toEqual({});
    expect(result.values).not.toHaveProperty('certXl');
  });

  it('fill-mode create with an answer → validated in full, as strict', async () => {
    const result = await run(fillCreate, { carrierId: CREATE.carrierId, plateNumber: 'NA 1', ...certXlPairOf('invalid') });
    expect(result.errors).toEqual({});
    expect(result.values).toMatchObject({ certXl: true, certXlValid: false });
  });

  it('edit of a stored `true` + `null` (opened unanswered) → the group error until a choice', async () => {
    const result = await run(edit, { plateNumber: 'NA 1', ...certXlSeedOf({ certXl: true, certXlValid: null }) });
    expect(result.errors).toHaveProperty('certXl.message', MESSAGE);
    const fixed = await run(edit, { plateNumber: 'NA 1', ...certXlPairOf('valid') });
    expect(fixed.errors).toEqual({});
  });

  it('edit: «Jest» without its answer (an old draft) is caught by the shared pair rule too', async () => {
    const result = await run(edit, { plateNumber: 'NA 1', certXl: true });
    expect(Object.keys(result.errors).sort()).toEqual(['certXl', 'certXlValid']);
  });
});

describe('certXlValidProblemOf', () => {
  const apiErr = (code: string) =>
    new ApiResponseError(422, 'detail', { extensions: { code, field: 'certXlValid' } });

  it('reads the two pair codes, nothing else', () => {
    expect(certXlValidProblemOf(apiErr(TRAILER_CERT_XL_VALID_REQUIRED))).toBe(TRAILER_CERT_XL_VALID_REQUIRED);
    expect(certXlValidProblemOf(apiErr(TRAILER_CERT_XL_VALID_NOT_ALLOWED))).toBe(
      TRAILER_CERT_XL_VALID_NOT_ALLOWED,
    );
    expect(certXlValidProblemOf(apiErr('TRAILER_STD_TYPE_MISSING'))).toBeNull();
    expect(certXlValidProblemOf(new Error('x'))).toBeNull();
  });
});

// ─── i18n (§19.15.6) and wiring ──────────────────────────

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

function translator(locale: 'pl' | 'en') {
  const messages = JSON.parse(read(`../../messages/${locale}.json`)) as AbstractIntlMessages;
  return createTranslator({ locale, messages, namespace: 'trailers.certXl' });
}

describe('trailers.certXl — both bundles', () => {
  it('PL: the owner\'s words', () => {
    const t = translator('pl');
    expect(t('none')).toBe('Brak');
    expect(t('valid')).toBe('Jest, ważny');
    expect(t('invalid')).toBe('Jest, nieważny');
    expect(t('present')).toBe('Jest');
    expect(t('chooseError')).toBe('Wybierz jedną z opcji.');
  });

  it.each(['pl', 'en'] as const)('%s: a label for every option, every card state and the error', (locale) => {
    const t = translator(locale);
    for (const key of [...CERT_XL_CHOICES, ...TRAILER_CERT_XL_STATES, 'chooseError']) {
      const text = t(key);
      expect(text).not.toBe('');
      expect(text).not.toContain('certXl');
    }
  });
});

describe('TrailerFormDialog / cards — the wiring of §19.15', () => {
  const form = read('../../app/(employee)/employee/trailers/TrailerFormDialog.tsx');

  it('the group is a <ChoiceRadioGroup> over the three options, stacked below `sm`', () => {
    expect(form).toContain('<ChoiceRadioGroup<CertXlChoice>');
    expect(form).toContain('options={CERT_XL_CHOICES.map((choice) => ({');
    expect(form).toContain('className="grid sm:inline-grid sm:grid-cols-3"');
    expect(form).toContain('labelledBy="trailer-certXl-label"');
    expect(form).not.toMatch(/register\('certXl'\)/);
  });

  it('a strict form (edit, or a create outside the mode) requires an option', () => {
    expect(form).toMatch(/withCertXlChoice\([\s\S]*?\{ required: isEdit \|\| !fillMode, message: t\('certXl\.chooseError'\) \}/);
  });

  it('the XL slot is file-only — no date state, no date part', () => {
    expect(form).toContain("const CERT_XL_RULE: DocumentExpiryRule = 'none';");
    expect(form).not.toMatch(/certXlExpiresAt|certXlDate|slotExpiryPart|slotExpiryIssue/);
  });

  it.each([
    '../../components/trailers/TrailerDetailModal.tsx',
    '../../components/fleet/FleetTrailerDetailModal.tsx',
  ])('%s: the row reads <CertXlValue>, the `certXlFile` badge after it', (file) => {
    expect(read(file)).toMatch(
      /value: markedAfter\(\s*'certXlFile',\s*<CertXlValue certXl=\{trailer\.certXl\} certXlValid=\{trailer\.certXlValid\} \/>,\s*\)/,
    );
  });

  it('the card value: «Jest, nieważny» is the danger badge, the rest plain text', () => {
    const src = read('../../components/trailers/CertXlValue.tsx');
    expect(src).toMatch(/if \(state === 'invalid'\) \{[\s\S]*?<Badge variant="danger" className="gap-1">/);
    expect(src).toContain('return <span>{t(state)}</span>;');
  });
});
