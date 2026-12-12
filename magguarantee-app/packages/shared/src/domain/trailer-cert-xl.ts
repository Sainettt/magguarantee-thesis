// Trailer «Certyfikat XL» — three states instead of Tak / Nie (owner decisions
// 2026-11-23; docs/14 §19.15, docs/12 «Trailer», migration
// 20261123120000_trailer_cert_xl_valid):
//
//   `certXl` NULL / false                  → «Brak» (NULL = not filled in)
//   `certXl` true,  `certXlValid` true     → «Jest, ważny»
//   `certXl` true,  `certXlValid` false    → «Jest, nieważny»
//
// The DB CHECK `trailer_cert_xl_valid_when_cert_xl` holds `certXlValid` set
// exactly when `certXl` is true — every write of `certXl` writes
// `certXlValid` in the same statement. «nieważny» is informational only: no
// «Do uzupełnienia» mark, no departure block, no alert. The certificate file
// (`cert_xl`) stays required for BOTH «Jest» options (the `certXlFile` mark
// keys on `certXl` alone) and has no expiry date since 2026-11-23
// (`DOCUMENT_EXPIRY_RULE.trailer.cert_xl` = `none`).
//
// A NEW `cert_xl` file that becomes approved (the verification queue, a staff
// upload) turns `certXlValid` to true when `certXl` is true — the api does it;
// a trailer PATCH that carries `certXlValid` keeps the sent value.
//
// Pure TypeScript — no Zod, Nest, Next or Prisma.

/**
 * 422 — `certXl` is (or stays) true and no `certXlValid` answer is given or
 * stored: «Jest» needs «ważny» or «nieważny». `extensions.code`; the issue /
 * `extensions.field` is `certXlValid`.
 */
export const TRAILER_CERT_XL_VALID_REQUIRED = 'TRAILER_CERT_XL_VALID_REQUIRED' as const;

/** Human fallback for {@link TRAILER_CERT_XL_VALID_REQUIRED} — the web localises by code. */
export const TRAILER_CERT_XL_VALID_REQUIRED_MESSAGE = 'Wybierz, czy certyfikat XL jest ważny.';

/**
 * 422 — a `certXlValid` answer (true / false) while `certXl` is (or becomes)
 * not true: «Brak» has no validity. `extensions.code`; field `certXlValid`.
 */
export const TRAILER_CERT_XL_VALID_NOT_ALLOWED = 'TRAILER_CERT_XL_VALID_NOT_ALLOWED' as const;

/** Human fallback for {@link TRAILER_CERT_XL_VALID_NOT_ALLOWED}. */
export const TRAILER_CERT_XL_VALID_NOT_ALLOWED_MESSAGE =
  'Ważność certyfikatu XL podaje się tylko, gdy naczepa ma certyfikat XL.';

/** The two rule codes of the (`certXl`, `certXlValid`) pair. */
export type TrailerCertXlValidProblem =
  | typeof TRAILER_CERT_XL_VALID_REQUIRED
  | typeof TRAILER_CERT_XL_VALID_NOT_ALLOWED;

/** Polish message per rule code. */
export const TRAILER_CERT_XL_VALID_MESSAGES: Readonly<Record<TrailerCertXlValidProblem, string>> = {
  [TRAILER_CERT_XL_VALID_REQUIRED]: TRAILER_CERT_XL_VALID_REQUIRED_MESSAGE,
  [TRAILER_CERT_XL_VALID_NOT_ALLOWED]: TRAILER_CERT_XL_VALID_NOT_ALLOWED_MESSAGE,
};

/**
 * What is wrong with a (`certXl`, `certXlValid`) pair as it would be STORED,
 * or `null` when it is legal:
 *  - `certXl` true without a boolean `certXlValid` (absent / `null`) →
 *    {@link TRAILER_CERT_XL_VALID_REQUIRED};
 *  - `certXl` false / `null` / absent with a boolean `certXlValid` →
 *    {@link TRAILER_CERT_XL_VALID_NOT_ALLOWED}. `null` / absent is fine.
 * Create checks the body; PATCH checks the body merged with the stored row.
 */
export function certXlValidProblem(
  certXl: boolean | null | undefined,
  certXlValid: boolean | null | undefined,
): TrailerCertXlValidProblem | null {
  const answered = typeof certXlValid === 'boolean';
  if (certXl === true) return answered ? null : TRAILER_CERT_XL_VALID_REQUIRED;
  return answered ? TRAILER_CERT_XL_VALID_NOT_ALLOWED : null;
}

/** The display states of the trailer row «Certyfikat XL» (docs/14 §19.15.1, §19.15.4). */
export const TRAILER_CERT_XL_STATES = ['none', 'valid', 'invalid', 'present'] as const;
export type TrailerCertXlState = (typeof TRAILER_CERT_XL_STATES)[number];

/**
 * The state a trailer shows: `none` («Brak» — `certXl` not true), `valid` /
 * `invalid` («Jest, ważny» / «Jest, nieważny»), `present` («Jest» — `certXl`
 * true without an answer; the CHECK forbids it in the DB, kept so a stale
 * client value is never guessed into one of the other two).
 */
export function trailerCertXlState(t: {
  certXl: boolean | null | undefined;
  certXlValid: boolean | null | undefined;
}): TrailerCertXlState {
  if (t.certXl !== true) return 'none';
  if (t.certXlValid === true) return 'valid';
  if (t.certXlValid === false) return 'invalid';
  return 'present';
}
