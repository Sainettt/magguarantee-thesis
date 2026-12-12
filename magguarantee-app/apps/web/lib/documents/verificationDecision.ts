// «Zatwierdź» / «Odrzuć» of the verification queue (docs/14 §19.4 C.6, C.7;
// docs/13 «Document verification»): which refusal an api error is, and the
// reject-reason form schema. React-free — `verificationDecision.test.ts`.
//
// The web localises by `extensions.code`, never by the Polish `detail`. Each
// kind maps onto ONE place in the UI:
//   * `stale`          — 409 `DOCUMENT_NOT_PENDING` (another verifier decided
//                        first, or the file was approved at upload) or 404 (the
//                        file / its entity was deleted): `errors.stale` — a toast
//                        on the row, the inline `role="alert"` in the dialog —
//                        and the queue is refreshed;
//   * `reasonTooShort` — 422 `DOCUMENT_REJECT_REASON_REQUIRED`: under the field
//                        (the form refuses it first, this is the safety net);
//   * `generic`        — network, 5xx, anything else: `common.errorGeneric`
//                        toast; the dialog stays open with the text kept.

import { z } from 'zod';
import {
  DOCUMENT_NOT_PENDING,
  DOCUMENT_REJECT_REASON_MAX,
  DOCUMENT_REJECT_REASON_MIN,
  DOCUMENT_REJECT_REASON_REQUIRED,
} from '@magguarantee/shared';

import { ApiResponseError } from '@/lib/api/client';
import { problemCode } from '@/lib/api/problemCode';

export { DOCUMENT_REJECT_REASON_MAX, DOCUMENT_REJECT_REASON_MIN };

export type VerificationDecisionError = 'stale' | 'reasonTooShort' | 'generic';

export function verificationDecisionError(err: unknown): VerificationDecisionError {
  const code = problemCode(err);
  if (code === DOCUMENT_NOT_PENDING) return 'stale';
  if (code === DOCUMENT_REJECT_REASON_REQUIRED) return 'reasonTooShort';
  if (err instanceof ApiResponseError && (err.status === 409 || err.status === 404)) {
    return 'stale';
  }
  return 'generic';
}

/**
 * «Powód odrzucenia» — required, at least {@link DOCUMENT_REJECT_REASON_MIN}
 * characters after trimming (C.7). The upper bound is the textarea's
 * `maxLength={DOCUMENT_REJECT_REASON_MAX}` (the trimmed text can only be
 * shorter), so it has no message of its own. A form-side schema rather than
 * the shared `RejectDocumentSchema`: that one carries the api's Polish
 * fallback message, the form needs the localised one.
 */
export function rejectReasonFormSchema(msgs: { tooShort: string }) {
  return z.object({
    reason: z.string().superRefine((value, ctx) => {
      if (value.trim().length < DOCUMENT_REJECT_REASON_MIN) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: msgs.tooShort });
      }
    }),
  });
}
export type RejectReasonFormValues = z.infer<ReturnType<typeof rejectReasonFormSchema>>;
