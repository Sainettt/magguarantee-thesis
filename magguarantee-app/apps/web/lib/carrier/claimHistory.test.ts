// docs/14 §27.8 (docs/42 §6.1 п. 11, stage 7; amounts — owner decision
// 2026-12-11, §27.27) — the claim's history strip: Złożony → Weryfikacja
// (→ Autoryzacja) → Zaakceptowany / Odrzucony (→ Reklamacja → its decision),
// dates from the stage-2 columns, «w toku» by the status, date-less steps for
// legacy rows (never `statusChangedAt`), no «Wypłacono»; each reached step
// carries its `claimMoneyChain` row, «Razem» only after UZNANA.

import { describe, expect, it } from 'vitest';

import { claimMoneyChain } from './claimMoneyChain';
import {
  claimHistorySteps,
  claimHistoryTotal,
  type ClaimHistorySource,
  type ClaimHistoryStep,
} from './claimHistory';

const CREATED = '2026-11-02T08:15:00.000Z';
const VERIFIED = '2026-11-04T10:00:00.000Z';
const DECIDED = '2026-11-05T12:30:00.000Z';
const REK_SUBMITTED = '2026-11-06T09:00:00.000Z';
const REK_DECIDED = '2026-11-09T14:45:00.000Z';

const claim = (over: Partial<ClaimHistorySource> = {}): ClaimHistorySource => ({
  status: 'NA_WERYFIKACJI',
  statusBeforeReklamacja: null,
  origPaymentEur: 1000,
  paymentEur: 1000,
  amountApproved: null,
  createdAt: CREATED,
  verifiedAt: null,
  decidedAt: null,
  decidedFromAuthorization: false,
  reklamacjaSubmitted: false,
  reklamacjaSubmittedAt: null,
  reklamacjaDecidedAt: null,
  reklamacjaResolution: null,
  reklamacjaAmount: null,
  ...over,
});

const kinds = (steps: ClaimHistoryStep[]) => steps.map((s) => s.kind);
const step = (steps: ClaimHistoryStep[], kind: ClaimHistoryStep['kind']) => {
  const found = steps.find((s) => s.kind === kind);
  if (!found) throw new Error(kind);
  return found;
};
const currents = (steps: ClaimHistoryStep[]) => steps.filter((s) => s.current).map((s) => s.kind);
/** `[step, money key, amount]` of every step that shows an amount. */
const amounts = (steps: ClaimHistoryStep[]) =>
  steps.flatMap((s) => (s.money ? [[s.kind, s.money.key, s.money.amount] as const] : []));

describe('claimHistorySteps — in verification', () => {
  const steps = claimHistorySteps(claim());

  it('Złożony → Weryfikacja (w toku) → Decyzja (— oczekuje); no Autoryzacja, no Reklamacja', () => {
    expect(kinds(steps)).toEqual(['submitted', 'verification', 'decision']);
    expect(step(steps, 'submitted')).toEqual({
      kind: 'submitted',
      labelKey: 'submitted',
      lines: [{ kind: 'date', at: CREATED }],
      dot: 'success',
      current: false,
      reached: true,
      money: { key: 'requested', amount: 1000, final: true, tone: 'pending' },
    });
    expect(step(steps, 'verification')).toMatchObject({
      lines: [{ kind: 'inProgress' }],
      dot: 'warning',
      current: true,
      money: null,
    });
    expect(step(steps, 'decision')).toEqual({
      kind: 'decision',
      labelKey: 'decision',
      lines: [{ kind: 'pending' }],
      dot: 'pending',
      current: false,
      reached: false,
      money: null,
    });
  });

  it('«w toku» comes from the status — a verifier checkpoint does not end the step', () => {
    const checked = claimHistorySteps(claim({ verifiedAt: VERIFIED }));
    expect(step(checked, 'verification').lines).toEqual([{ kind: 'inProgress' }]);
    expect(step(checked, 'verification').money).toBeNull();
    expect(currents(checked)).toEqual(['verification']);
  });
});

describe('claimHistorySteps — awaiting authorisation (Y4)', () => {
  const steps = claimHistorySteps(
    claim({ status: 'OCZEKUJE_NA_AUTORYZACJE', verifiedAt: VERIFIED, paymentEur: 1200 }),
  );

  it('Weryfikacja done with its date and «Po weryfikacji», Autoryzacja in progress, Decyzja pending', () => {
    expect(kinds(steps)).toEqual(['submitted', 'verification', 'authorisation', 'decision']);
    expect(step(steps, 'verification')).toMatchObject({
      lines: [{ kind: 'date', at: VERIFIED }],
      dot: 'success',
      current: false,
      money: { key: 'afterVerification', amount: 1200, final: true },
    });
    expect(step(steps, 'authorisation')).toMatchObject({
      labelKey: 'authorisation',
      lines: [{ kind: 'inProgress' }],
      dot: 'warning',
      current: true,
      money: null,
    });
    expect(step(steps, 'decision')).toMatchObject({ dot: 'pending', money: null });
    expect(currents(steps)).toEqual(['authorisation']);
  });
});

describe('claimHistorySteps — decided', () => {
  it('accepted: «Zaakceptowany» on `decidedAt`, green, «Zatwierdzono» final; no step in progress', () => {
    const steps = claimHistorySteps(
      claim({ status: 'ZAAKCEPTOWANO', verifiedAt: VERIFIED, decidedAt: DECIDED, paymentEur: 800, amountApproved: 300 }),
    );
    expect(kinds(steps)).toEqual(['submitted', 'verification', 'decision']);
    expect(step(steps, 'decision')).toEqual({
      kind: 'decision',
      labelKey: 'accepted',
      lines: [{ kind: 'date', at: DECIDED }],
      dot: 'success',
      current: false,
      reached: true,
      money: { key: 'approved', amount: 300, final: true, tone: 'approved' },
    });
    expect(amounts(steps)).toEqual([
      ['submitted', 'requested', 1000],
      ['verification', 'afterVerification', 800],
      ['decision', 'approved', 300],
    ]);
    expect(currents(steps)).toEqual([]);
    expect(claimHistoryTotal(claim({ status: 'ZAAKCEPTOWANO', amountApproved: 300 }))).toBeNull();
  });

  it('rejected: «Odrzucony», red, «Zatwierdzono 0» whatever `amountApproved` says', () => {
    const steps = claimHistorySteps(
      claim({ status: 'ODRZUCONO', verifiedAt: VERIFIED, decidedAt: DECIDED, amountApproved: 450 }),
    );
    expect(step(steps, 'decision')).toMatchObject({
      labelKey: 'rejected',
      dot: 'danger',
      money: { key: 'approved', amount: 0, final: true, tone: 'rejected' },
    });
  });

  it('decided out of «Czeka na autoryzację»: the Autoryzacja step stays, dated by the decision, no amount', () => {
    const steps = claimHistorySteps(
      claim({
        status: 'ZAAKCEPTOWANO',
        verifiedAt: VERIFIED,
        decidedAt: DECIDED,
        decidedFromAuthorization: true,
        amountApproved: 900,
      }),
    );
    expect(kinds(steps)).toEqual(['submitted', 'verification', 'authorisation', 'decision']);
    expect(step(steps, 'authorisation')).toMatchObject({
      lines: [{ kind: 'date', at: DECIDED }],
      dot: 'success',
      current: false,
      money: null,
    });
  });

  it('no «Wypłacono» step, ever', () => {
    const steps = claimHistorySteps(
      claim({
        status: 'ZAAKCEPTOWANO',
        decidedAt: DECIDED,
        amountApproved: 300,
        reklamacjaSubmitted: true,
        reklamacjaSubmittedAt: REK_SUBMITTED,
        reklamacjaDecidedAt: REK_DECIDED,
        reklamacjaResolution: 'UZNANA',
        reklamacjaAmount: 100,
      }),
    );
    expect(kinds(steps)).not.toContain('paid');
    expect(steps.map((s) => s.labelKey)).toEqual([
      'submitted',
      'verification',
      'accepted',
      'reklamacja',
      'reklamacjaUpheld',
    ]);
  });
});

describe('claimHistorySteps — reklamacja: step 4 (filed) + step 5 (its decision)', () => {
  it('in progress: the verdict before it; step 4 one date, done; step 5 «w toku», current, no amount', () => {
    const steps = claimHistorySteps(
      claim({
        status: 'REKLAMACJA',
        statusBeforeReklamacja: 'ODRZUCONO',
        verifiedAt: VERIFIED,
        decidedAt: DECIDED,
        reklamacjaSubmitted: true,
        reklamacjaSubmittedAt: REK_SUBMITTED,
        reklamacjaAmount: 500,
      }),
    );
    expect(kinds(steps)).toEqual([
      'submitted',
      'verification',
      'decision',
      'reklamacja',
      'reklamacjaDecision',
    ]);
    expect(step(steps, 'verification').lines).toEqual([{ kind: 'date', at: VERIFIED }]);
    expect(step(steps, 'decision')).toMatchObject({
      labelKey: 'rejected',
      lines: [{ kind: 'date', at: DECIDED }],
      money: { key: 'approved', amount: 0, final: false },
    });
    expect(step(steps, 'reklamacja')).toEqual({
      kind: 'reklamacja',
      labelKey: 'reklamacja',
      lines: [{ kind: 'date', at: REK_SUBMITTED }],
      dot: 'success',
      current: false,
      reached: true,
      money: { key: 'reklamacja', amount: 500, final: true, tone: 'pending' },
    });
    expect(step(steps, 'reklamacjaDecision')).toEqual({
      kind: 'reklamacjaDecision',
      labelKey: 'reklamacjaDecision',
      lines: [{ kind: 'inProgress' }],
      dot: 'warning',
      current: true,
      reached: true,
      money: null,
    });
    expect(currents(steps)).toEqual(['reklamacjaDecision']);
  });

  it('upheld: «Reklamacja uznana» on its date, green, «Zatwierdzono w reklamacji», then «Razem»', () => {
    const source = claim({
      status: 'ZAAKCEPTOWANO',
      decidedAt: DECIDED,
      amountApproved: 700,
      reklamacjaSubmitted: true,
      reklamacjaSubmittedAt: REK_SUBMITTED,
      reklamacjaDecidedAt: REK_DECIDED,
      reklamacjaResolution: 'UZNANA',
      reklamacjaAmount: 200,
    });
    const steps = claimHistorySteps(source);
    expect(step(steps, 'reklamacjaDecision')).toEqual({
      kind: 'reklamacjaDecision',
      labelKey: 'reklamacjaUpheld',
      lines: [{ kind: 'date', at: REK_DECIDED }],
      dot: 'success',
      current: false,
      reached: true,
      // Not final — «Razem» under the strip is the last amount.
      money: { key: 'approvedInReklamacja', amount: 200, final: false, tone: 'approved' },
    });
    expect(currents(steps)).toEqual([]);
    expect(claimHistoryTotal(source)).toEqual({ key: 'total', amount: 900, final: true, tone: 'approved' });
  });

  it('rejected: «Reklamacja odrzucona», red, «Zatwierdzono w reklamacji 0» final; no «Razem»', () => {
    const source = claim({
      status: 'ODRZUCONO',
      decidedAt: DECIDED,
      reklamacjaSubmitted: true,
      reklamacjaSubmittedAt: REK_SUBMITTED,
      reklamacjaDecidedAt: REK_DECIDED,
      reklamacjaResolution: 'ODRZUCONA',
      reklamacjaAmount: 1000,
    });
    const steps = claimHistorySteps(source);
    expect(step(steps, 'reklamacja')).toMatchObject({
      lines: [{ kind: 'date', at: REK_SUBMITTED }],
      dot: 'success',
    });
    expect(step(steps, 'reklamacjaDecision')).toMatchObject({
      labelKey: 'reklamacjaRejected',
      lines: [{ kind: 'date', at: REK_DECIDED }],
      dot: 'danger',
      current: false,
      money: { key: 'approvedInReklamacja', amount: 0, final: true, tone: 'rejected' },
    });
    expect(claimHistoryTotal(source)).toBeNull();
  });

  it('a legacy row without `statusBeforeReklamacja`: the verdict by `amountApproved`', () => {
    const base = {
      status: 'REKLAMACJA' as const,
      statusBeforeReklamacja: null,
      reklamacjaSubmitted: true,
      reklamacjaSubmittedAt: REK_SUBMITTED,
    };
    expect(
      step(claimHistorySteps(claim({ ...base, amountApproved: 120 })), 'decision').labelKey,
    ).toBe('accepted');
    expect(step(claimHistorySteps(claim({ ...base, amountApproved: null })), 'decision').labelKey).toBe(
      'rejected',
    );
  });

  it('not filed → no Reklamacja steps', () => {
    const steps = claimHistorySteps(claim({ status: 'ZAAKCEPTOWANO', decidedAt: DECIDED }));
    expect(kinds(steps)).not.toContain('reklamacja');
    expect(kinds(steps)).not.toContain('reklamacjaDecision');
  });
});

describe('claimHistorySteps — legacy rows: steps without a date, never `statusChangedAt`', () => {
  it('no `verifiedAt` / `decidedAt` after the decision → the steps without a date line', () => {
    const steps = claimHistorySteps(
      claim({ status: 'ZAAKCEPTOWANO', amountApproved: 300, decidedFromAuthorization: true }),
    );
    expect(step(steps, 'verification')).toMatchObject({ lines: [], dot: 'success' });
    expect(step(steps, 'authorisation')).toMatchObject({ lines: [], dot: 'success' });
    expect(step(steps, 'decision')).toMatchObject({ labelKey: 'accepted', lines: [] });
  });

  it('a reklamacja without its moments → both steps without a date', () => {
    const steps = claimHistorySteps(
      claim({
        status: 'ZAAKCEPTOWANO',
        amountApproved: 300,
        reklamacjaSubmitted: true,
        reklamacjaResolution: 'UZNANA',
        reklamacjaAmount: 50,
      }),
    );
    expect(step(steps, 'reklamacja').lines).toEqual([]);
    expect(step(steps, 'reklamacjaDecision').lines).toEqual([]);
  });

  it('no `origPaymentEur` → «Wnioskowano —», never `paymentEur`', () => {
    const steps = claimHistorySteps(claim({ origPaymentEur: null, paymentEur: 800 }));
    expect(step(steps, 'submitted').money).toMatchObject({ key: 'requested', amount: null });
  });

  it('`statusChangedAt` is not even read', () => {
    const steps = claimHistorySteps({
      ...claim({ status: 'ODRZUCONO' }),
      statusChangedAt: '2026-12-01T00:00:00.000Z',
    } as ClaimHistorySource);
    const dates = steps.flatMap((s) =>
      s.lines.flatMap((l) => ('at' in l && l.at ? [l.at] : [])),
    );
    expect(dates).toEqual([CREATED]);
  });
});

describe('the strip shows the whole chain — the same rows as the card and the CSV', () => {
  const CASES: Partial<ClaimHistorySource>[] = [
    {},
    { origPaymentEur: null },
    { status: 'OCZEKUJE_NA_AUTORYZACJE', paymentEur: 800 },
    { status: 'ZAAKCEPTOWANO', paymentEur: 800, amountApproved: 750 },
    { status: 'ODRZUCONO', origPaymentEur: 1340, paymentEur: 322.5 },
    { status: 'REKLAMACJA', statusBeforeReklamacja: 'ODRZUCONO', reklamacjaSubmitted: true, reklamacjaAmount: 300 },
    { status: 'ODRZUCONO', reklamacjaSubmitted: true, reklamacjaAmount: 300, reklamacjaResolution: 'UZNANA' },
    { status: 'ZAAKCEPTOWANO', amountApproved: 700, reklamacjaSubmitted: true, reklamacjaAmount: 300, reklamacjaResolution: 'ODRZUCONA' },
  ];

  it.each(CASES.map((over, i) => [i, over] as const))('case %i: steps + «Razem» = claimMoneyChain', (_i, over) => {
    const source = claim(over);
    const shown = [
      ...claimHistorySteps(source).flatMap((s) => (s.money ? [s.money] : [])),
      ...(claimHistoryTotal(source) ? [claimHistoryTotal(source)] : []),
    ];
    expect(shown).toEqual(claimMoneyChain(source));
  });
});
