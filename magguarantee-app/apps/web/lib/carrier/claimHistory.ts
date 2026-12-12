// The history strip of the carrier's claim page (docs/14 §27.8, docs/42 §6.1
// п. 11, stage 7; amounts as a chain — owner decision 2026-12-11, §27.27):
// the steps, their dates and dots, which step is current, and the amount each
// step carries. <ClaimHistoryStrip> draws it; the rules live here,
// unit-tested (`claimHistory.test.ts`).
//
// | # | Step                                   | Shown                                  | Date                                   | Dot                         | Amount (`claimMoneyChain` key) |
// |---|----------------------------------------|----------------------------------------|----------------------------------------|-----------------------------|--------------------------------|
// | 1 | Złożony                                | always                                 | `createdAt`                            | success                     | requested                      |
// | 2 | Weryfikacja                            | always                                 | «w toku» while NA_WERYFIKACJI (by the STATUS), then `verifiedAt` | warning + current / success | afterVerification (once past NA_WERYFIKACJI) |
// | 2a| Autoryzacja                            | while OCZEKUJE_NA_AUTORYZACJE, or `decidedFromAuthorization` | «w toku» while waiting, then `decidedAt` | warning + current / success | —                      |
// | 3 | Zaakceptowany / Odrzucony              | always; undecided — «Decyzja» «— oczekuje» | `decidedAt` (the FIRST decision)   | success / danger / border   | approved (once decided)        |
// | 4 | Reklamacja                             | only once filed (`reklamacjaSubmitted`) | `reklamacjaSubmittedAt` — one line    | success (filing is a fact)  | reklamacja                     |
// | 5 | Decyzja w reklamacji / Reklamacja uznana / odrzucona | only once filed           | «w toku» while waiting, then `reklamacjaDecidedAt` | warning + current / success / danger | approvedInReklamacja (once decided) |
//
// «Razem zatwierdzono» is not a step (no date, no event): `claimHistoryTotal`,
// a line under the strip, only after an UZNANA reklamacja.
//
// The verdict of step 3 is `decisionVerdict` — the status; while a
// reklamacja runs (`REKLAMACJA`) `statusBeforeReklamacja`, else approved iff
// `amountApproved` is set — the same one the money chain uses
// (`lib/carrier/claimMoneyChain.ts`), so the step and its amount agree.
//
// Legacy rows: a step whose date column is null (`verifiedAt` reset by a
// recalc, `decidedAt` / `reklamacja*At` never back-filled) shows WITHOUT a
// date — never `statusChangedAt`, which a reklamacja re-stamps. There is no
// «Wypłacono» step (п. 11: payouts are not tracked).

import type { ClaimDto } from '@magguarantee/shared';

import {
  claimMoneyChain,
  claimMoneyRow,
  type ClaimMoneyKey,
  type ClaimMoneyRow,
} from '@/lib/carrier/claimMoneyChain';
import { decisionVerdict } from '@/lib/claims/claimNotes';

export type ClaimHistoryStepKind =
  | 'submitted'
  | 'verification'
  | 'authorisation'
  | 'decision'
  | 'reklamacja'
  | 'reklamacjaDecision';

/** `bg-success` · `bg-danger` · `bg-warning` · `bg-border` (not reached). */
export type ClaimHistoryDot = 'success' | 'danger' | 'warning' | 'pending';

/** A line under the step's label. */
export type ClaimHistoryLine =
  /** A moment (`formatDateTime`). */
  | { kind: 'date'; at: string }
  /** «w toku». */
  | { kind: 'inProgress' }
  /** «— oczekuje». */
  | { kind: 'pending' };

/** Keys under `carrier.claims.history`. */
export type ClaimHistoryLabelKey =
  | 'submitted'
  | 'verification'
  | 'authorisation'
  | 'decision'
  | 'accepted'
  | 'rejected'
  | 'reklamacja'
  | 'reklamacjaDecision'
  | 'reklamacjaUpheld'
  | 'reklamacjaRejected';

export interface ClaimHistoryStep {
  kind: ClaimHistoryStepKind;
  labelKey: ClaimHistoryLabelKey;
  /** Zero or more lines; a legacy step without its date has none. */
  lines: ClaimHistoryLine[];
  dot: ClaimHistoryDot;
  /** The step in progress — `aria-current="step"`. At most one. */
  current: boolean;
  /** Not reached yet — the label in `text-text-sub`. */
  reached: boolean;
  /** The step's amount (a `claimMoneyChain` row), or `null` — not reached / no amount. */
  money: ClaimMoneyRow | null;
}

export type ClaimHistorySource = Pick<
  ClaimDto,
  | 'status'
  | 'statusBeforeReklamacja'
  | 'origPaymentEur'
  | 'paymentEur'
  | 'amountApproved'
  | 'createdAt'
  | 'verifiedAt'
  | 'decidedAt'
  | 'decidedFromAuthorization'
  | 'reklamacjaSubmitted'
  | 'reklamacjaSubmittedAt'
  | 'reklamacjaDecidedAt'
  | 'reklamacjaResolution'
  | 'reklamacjaAmount'
>;

/** Which chain row each step carries (§27.8); 2a «Autoryzacja» carries none. */
export const STEP_MONEY_KEY: Record<ClaimHistoryStepKind, ClaimMoneyKey | null> = {
  submitted: 'requested',
  verification: 'afterVerification',
  authorisation: null,
  decision: 'approved',
  reklamacja: 'reklamacja',
  reklamacjaDecision: 'approvedInReklamacja',
};

const dated = (at: string | null): ClaimHistoryLine[] => (at ? [{ kind: 'date', at }] : []);

export function claimHistorySteps(claim: ClaimHistorySource): ClaimHistoryStep[] {
  const chain = claimMoneyChain(claim);
  const steps: Omit<ClaimHistoryStep, 'money'>[] = [];

  // 1 — Złożony.
  steps.push({
    kind: 'submitted',
    labelKey: 'submitted',
    lines: dated(claim.createdAt),
    dot: 'success',
    current: false,
    reached: true,
  });

  // 2 — Weryfikacja: «w toku» is the STATUS, not a missing `verifiedAt`.
  const verifying = claim.status === 'NA_WERYFIKACJI';
  steps.push({
    kind: 'verification',
    labelKey: 'verification',
    lines: verifying ? [{ kind: 'inProgress' }] : dated(claim.verifiedAt),
    dot: verifying ? 'warning' : 'success',
    current: verifying,
    reached: true,
  });

  // 2a — Autoryzacja: only on the way through OCZEKUJE_NA_AUTORYZACJE.
  const authorising = claim.status === 'OCZEKUJE_NA_AUTORYZACJE';
  if (authorising || claim.decidedFromAuthorization) {
    steps.push({
      kind: 'authorisation',
      labelKey: 'authorisation',
      lines: authorising ? [{ kind: 'inProgress' }] : dated(claim.decidedAt),
      dot: authorising ? 'warning' : 'success',
      current: authorising,
      reached: true,
    });
  }

  // 3 — the decision (the first one; a reklamacja does not move it).
  const verdict = decisionVerdict(claim);
  if (verdict === null) {
    steps.push({
      kind: 'decision',
      labelKey: 'decision',
      lines: [{ kind: 'pending' }],
      dot: 'pending',
      current: false,
      reached: false,
    });
  } else {
    const accepted = verdict === 'ZAAKCEPTOWANO';
    steps.push({
      kind: 'decision',
      labelKey: accepted ? 'accepted' : 'rejected',
      lines: dated(claim.decidedAt),
      dot: accepted ? 'success' : 'danger',
      current: false,
      reached: true,
    });
  }

  if (claim.reklamacjaSubmitted) {
    // 4 — Reklamacja filed: one date line, a fact.
    steps.push({
      kind: 'reklamacja',
      labelKey: 'reklamacja',
      lines: dated(claim.reklamacjaSubmittedAt),
      dot: 'success',
      current: false,
      reached: true,
    });

    // 5 — the reklamacja's decision: «w toku» while it waits.
    const resolution = claim.reklamacjaResolution;
    if (resolution === null) {
      steps.push({
        kind: 'reklamacjaDecision',
        labelKey: 'reklamacjaDecision',
        lines: [{ kind: 'inProgress' }],
        dot: 'warning',
        current: true,
        reached: true,
      });
    } else {
      const upheld = resolution === 'UZNANA';
      steps.push({
        kind: 'reklamacjaDecision',
        labelKey: upheld ? 'reklamacjaUpheld' : 'reklamacjaRejected',
        lines: dated(claim.reklamacjaDecidedAt),
        dot: upheld ? 'success' : 'danger',
        current: false,
        reached: true,
      });
    }
  }

  return steps.map((step) => {
    const key = STEP_MONEY_KEY[step.kind];
    return { ...step, money: key ? claimMoneyRow(chain, key) : null };
  });
}

/** «Razem zatwierdzono» under the strip — only after an UZNANA reklamacja. */
export function claimHistoryTotal(claim: ClaimHistorySource): ClaimMoneyRow | null {
  return claimMoneyRow(claimMoneyChain(claim), 'total');
}
