// The carrier's claim money as a CHAIN (docs/14 §27.27.1, owner decision
// 2026-12-11): «this much I asked for, this much was left after the check,
// this was the decision, this the reklamacja, this its decision». ONE model
// for the three places that show a claim's money — the history strip of the
// claim page (<ClaimHistoryStrip>), the list card (<ClaimCard>) and the CSV
// (`claimsCsv.ts`) — so they can never disagree.
//
// | key                  | label                       | row present when                   | amount                                              | tone if last |
// |----------------------|-----------------------------|------------------------------------|-----------------------------------------------------|--------------|
// | requested            | Wnioskowano                 | always                             | `origPaymentEur`; null → «—» (NEVER `paymentEur`)   | pending      |
// | afterVerification    | Po weryfikacji              | status ≠ NA_WERYFIKACJI            | `paymentEur`                                        | pending      |
// | approved             | Zatwierdzono                | a verdict (`decisionVerdict`)      | accepted → `amountApproved` (null → «—»); rejected → 0 | approved / rejected |
// | reklamacja           | Kwota reklamacji            | `reklamacjaSubmitted`              | `reklamacjaAmount` (null → «—»)                     | pending      |
// | approvedInReklamacja | Zatwierdzono w reklamacji   | filed and `reklamacjaResolution` set | UZNANA → `reklamacjaAmount`; ODRZUCONA → 0        | approved / rejected |
// | total                | Razem zatwierdzono          | filed and UZNANA only              | `approved` + `reklamacjaAmount`; any null → «—»     | approved     |
//
// `final` is set on exactly the last row: its value is bold and in its tone;
// every other value is plain `text-text`; «—» is never bold nor coloured.
//
// The verdict of `approved` is `decisionVerdict` — the status, while a
// reklamacja runs `statusBeforeReklamacja`, and without it (a list item never
// carries it, a legacy row may not) approved iff `amountApproved` is set
// (docs/14 §27.27.11 O2). A rejected claim's decision is 0 whatever a stale
// `amountApproved` says. An uznana reklamacja pays exactly `reklamacjaAmount`
// and does not touch `amountApproved`.
//
// `lib/claims/money.ts` is imported as it is (`MONEY_TONE_TEXT`). Pure,
// framework-free, unit-tested (`claimMoneyChain.test.ts`).

import type { ClaimListItem, ClaimStatus } from '@magguarantee/shared';

import { decisionVerdict } from '@/lib/claims/claimNotes';
import { MONEY_TONE_TEXT, type MoneyTone } from '@/lib/claims/money';

/** The rows in chain order; each a key under `carrier.claims.amounts`. */
export const CLAIM_MONEY_KEYS = [
  'requested',
  'afterVerification',
  'approved',
  'reklamacja',
  'approvedInReklamacja',
  'total',
] as const;
export type ClaimMoneyKey = (typeof CLAIM_MONEY_KEYS)[number];

export interface ClaimMoneyRow {
  key: ClaimMoneyKey;
  /** `null` — unknown (a legacy row): «—», never a guess. */
  amount: number | null;
  /** The last row of the chain — bold and in its tone. Exactly one. */
  final: boolean;
  /** The tone the value takes when it is the last one. */
  tone: MoneyTone;
}

/**
 * The fields of the chain, common to `ClaimDto` and `ClaimListItem`;
 * `statusBeforeReklamacja` only on the detail (`null` / absent on the list).
 */
export type ClaimMoneySource = Pick<
  ClaimListItem,
  | 'status'
  | 'origPaymentEur'
  | 'paymentEur'
  | 'amountApproved'
  | 'reklamacjaSubmitted'
  | 'reklamacjaAmount'
  | 'reklamacjaResolution'
> & {
  statusBeforeReklamacja?: ClaimStatus | null;
};

type Draft = Omit<ClaimMoneyRow, 'final'>;

/** The money of one claim, in chain order; `final` on the last row. */
export function claimMoneyChain(claim: ClaimMoneySource): ClaimMoneyRow[] {
  const rows: Draft[] = [];

  rows.push({ key: 'requested', amount: claim.origPaymentEur, tone: 'pending' });

  if (claim.status !== 'NA_WERYFIKACJI') {
    rows.push({ key: 'afterVerification', amount: claim.paymentEur, tone: 'pending' });
  }

  const verdict = decisionVerdict({
    status: claim.status,
    statusBeforeReklamacja: claim.statusBeforeReklamacja ?? null,
    amountApproved: claim.amountApproved,
  });
  // `null` without a verdict too — then an uznana reklamacja has no total.
  let decision: number | null = null;
  if (verdict !== null) {
    const accepted = verdict === 'ZAAKCEPTOWANO';
    decision = accepted ? claim.amountApproved : 0;
    rows.push({ key: 'approved', amount: decision, tone: accepted ? 'approved' : 'rejected' });
  }

  if (claim.reklamacjaSubmitted) {
    rows.push({ key: 'reklamacja', amount: claim.reklamacjaAmount, tone: 'pending' });

    const resolution = claim.reklamacjaResolution;
    if (resolution !== null) {
      const upheld = resolution === 'UZNANA';
      rows.push({
        key: 'approvedInReklamacja',
        amount: upheld ? claim.reklamacjaAmount : 0,
        tone: upheld ? 'approved' : 'rejected',
      });
      if (upheld) {
        // An unknown addend (a legacy null) — «—», no invented sum.
        const reklamacja = claim.reklamacjaAmount;
        rows.push({
          key: 'total',
          amount: decision !== null && reklamacja !== null ? roundCents(decision + reklamacja) : null,
          tone: 'approved',
        });
      }
    }
  }

  return rows.map((row, i) => ({ ...row, final: i === rows.length - 1 }));
}

/** The row of a key, or `null` when the chain has none. */
export function claimMoneyRow(rows: readonly ClaimMoneyRow[], key: ClaimMoneyKey): ClaimMoneyRow | null {
  return rows.find((row) => row.key === key) ?? null;
}

/** Sums of `Decimal(12,2)` values stay on the cent (0.1 + 0.2 ≠ 0.3). */
function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

const PL_EUR = new Intl.NumberFormat('pl-PL', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** «1 340,00 €» (pl-PL in both UI languages, like every amount); `null` → «—». */
export function formatClaimMoney(amount: number | null): string {
  return amount === null || !Number.isFinite(amount) ? '—' : `${PL_EUR.format(amount)} €`;
}

/**
 * Weight and colour of a value (§27.27.1): «—» is muted and never bold or
 * coloured; the final value is bold in its tone (`MONEY_TONE_TEXT`); the rest
 * are plain. The size is the caller's (strip, card, «Razem»).
 */
export function claimMoneyValueClass(row: Pick<ClaimMoneyRow, 'amount' | 'final' | 'tone'>): string {
  if (row.amount === null) return 'font-normal text-text-sub';
  if (row.final) return `font-bold ${MONEY_TONE_TEXT[row.tone]}`;
  return 'font-normal text-text';
}
