// «Certyfikat XL» of the staff trailer form — three options over the stored
// pair (`certXl`, `certXlValid`), docs/14 §19.15.1 (owner decisions
// 2026-11-23). Pure — `certXlChoice.test.ts`.
//
//   option «Brak»            `none`    → certXl false, certXlValid null
//   option «Jest, ważny»     `valid`   → certXl true,  certXlValid true
//   option «Jest, nieważny»  `invalid` → certXl true,  certXlValid false
//   no option selected       undefined → neither key is sent
//
// The form holds «no answer» as `certXl: null` (not `undefined`): the group is
// a <Controller>, and react-hook-form's `useWatch` falls back to the value it
// saw at MOUNT for an `undefined` form value — the strict default «Brak» would
// then show while the form holds no answer (the same trap as «Certyfikat L»,
// `PENDING_FORM_EMPTY`). The resolver wrapper below drops that `null` before
// the shared schemas, which take `certXl` as an optional boolean.
//
// A stored `certXl: true` with `certXlValid: null` (the DB CHECK forbids it
// after the 2026-11-23 migration; `trailerCertXlState` → `present`) opens with
// no option selected — a guess is never shown as data (§19.15.1).

import type { FieldError, FieldErrors, FieldValues, Resolver } from 'react-hook-form';
import {
  TRAILER_CERT_XL_VALID_NOT_ALLOWED,
  TRAILER_CERT_XL_VALID_REQUIRED,
  trailerCertXlState,
  type TrailerCertXlValidProblem,
} from '@magguarantee/shared';

import { problemCode } from '@/lib/api/problemCode';

/** The three options, in screen order (§19.15.2). */
export const CERT_XL_CHOICES = ['none', 'valid', 'invalid'] as const;
export type CertXlChoice = (typeof CERT_XL_CHOICES)[number];

/** The form pair of an option. */
export interface CertXlFormPair {
  certXl: boolean | null;
  certXlValid: boolean | null;
}

/** The option a form pair shows; `undefined` — none selected. */
export function certXlChoiceOf(
  certXl: boolean | null | undefined,
  certXlValid: boolean | null | undefined,
): CertXlChoice | undefined {
  if (certXl === false) return 'none';
  if (certXl !== true) return undefined;
  if (certXlValid === true) return 'valid';
  if (certXlValid === false) return 'invalid';
  return undefined;
}

/** The pair an option writes into the form (and, cleaned of `null`, the body). */
export function certXlPairOf(choice: CertXlChoice): CertXlFormPair {
  switch (choice) {
    case 'none':
      return { certXl: false, certXlValid: null };
    case 'valid':
      return { certXl: true, certXlValid: true };
    case 'invalid':
      return { certXl: true, certXlValid: false };
  }
}

/** The pair of «no option selected». */
export const CERT_XL_UNANSWERED: CertXlFormPair = { certXl: null, certXlValid: null };

/**
 * The edit's seed from the stored trailer: its state, and `present` (true
 * without an answer) opens unanswered. A legacy `certXl: null` reads «Brak».
 */
export function certXlSeedOf(trailer: {
  certXl: boolean | null | undefined;
  certXlValid: boolean | null | undefined;
}): CertXlFormPair {
  const state = trailerCertXlState(trailer);
  return state === 'present' ? CERT_XL_UNANSWERED : certXlPairOf(state);
}

/** The create's seed: «Brak» (§19.15.0 D4); in «Tryb uzupełniania danych» — no option. */
export function certXlCreateSeed(fillMode: boolean): CertXlFormPair {
  return fillMode ? CERT_XL_UNANSWERED : certXlPairOf('none');
}

/**
 * The form's resolver with the «Certyfikat XL» group: an unanswered `certXl`
 * (`null`) is dropped before `base`; when the form is strict (`required` — not
 * a create in the data-fill mode, §19.15.2) an unanswered group, or a `true`
 * without its answer, is an error on `certXl` with `message`
 * (`trailers.certXl.chooseError`). Nothing is substituted («Brak» is never
 * assumed).
 */
export function withCertXlChoice<T extends FieldValues>(
  base: Resolver<T>,
  opts: { required: boolean; message: string },
): Resolver<T> {
  return async (values, context, options) => {
    const answered = certXlChoiceOf(values.certXl, values.certXlValid) !== undefined;
    let input = values;
    if (values.certXl === null) {
      const rest: Record<string, unknown> = { ...values };
      delete rest.certXl;
      input = rest as T;
    }
    const result = await base(input, context, options);
    if (!opts.required || answered) return result;
    const error: FieldError = { type: 'required', message: opts.message };
    return {
      values: {},
      errors: { ...result.errors, certXl: error } as FieldErrors<T>,
    };
  };
}

/**
 * 422 `TRAILER_CERT_XL_VALID_REQUIRED` / `TRAILER_CERT_XL_VALID_NOT_ALLOWED`
 * (`extensions.field` = `certXlValid`) of a trailer save, or `null`. The form
 * puts either on the radio group.
 */
export function certXlValidProblemOf(err: unknown): TrailerCertXlValidProblem | null {
  const code = problemCode(err);
  return code === TRAILER_CERT_XL_VALID_REQUIRED || code === TRAILER_CERT_XL_VALID_NOT_ALLOWED
    ? code
    : null;
}
