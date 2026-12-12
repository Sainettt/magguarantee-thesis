// docs/14 §27.27.1 (owner decision 2026-12-11) — the carrier's claim money as a
// chain: Wnioskowano → Po weryfikacji → Zatwierdzono → Kwota reklamacji →
// Zatwierdzono w reklamacji → Razem zatwierdzono. Every status, legacy nulls,
// «—» never bold, a rejection is 0 whatever `amountApproved` says, a reklamacja
// with and without `statusBeforeReklamacja`, UZNANA / ODRZUCONA after an
// accepted and a rejected claim, exactly one `final`.

import { describe, expect, it } from 'vitest';

import {
  CLAIM_MONEY_KEYS,
  claimMoneyChain,
  claimMoneyRow,
  claimMoneyValueClass,
  formatClaimMoney,
  type ClaimMoneyRow,
  type ClaimMoneySource,
} from './claimMoneyChain';

const claim = (over: Partial<ClaimMoneySource> = {}): ClaimMoneySource => ({
  status: 'NA_WERYFIKACJI',
  origPaymentEur: 1000,
  paymentEur: 1000,
  amountApproved: null,
  reklamacjaSubmitted: false,
  reklamacjaAmount: null,
  reklamacjaResolution: null,
  ...over,
});

/** `[key, amount]` of each row, in order. */
const pairs = (rows: ClaimMoneyRow[]) => rows.map((r) => [r.key, r.amount] as const);
const last = (rows: ClaimMoneyRow[]) => rows[rows.length - 1];
const finals = (rows: ClaimMoneyRow[]) => rows.filter((r) => r.final).map((r) => r.key);

describe('claimMoneyChain — undecided', () => {
  it('NA_WERYFIKACJI: only «Wnioskowano», final, neutral', () => {
    expect(claimMoneyChain(claim({ paymentEur: 800 }))).toEqual([
      { key: 'requested', amount: 1000, final: true, tone: 'pending' },
    ]);
  });

  it('OCZEKUJE_NA_AUTORYZACJE: «Wnioskowano» → «Po weryfikacji» (paymentEur), the latter final', () => {
    const rows = claimMoneyChain(claim({ status: 'OCZEKUJE_NA_AUTORYZACJE', paymentEur: 800 }));
    expect(pairs(rows)).toEqual([
      ['requested', 1000],
      ['afterVerification', 800],
    ]);
    expect(last(rows)).toMatchObject({ final: true, tone: 'pending' });
  });

  it('a legacy row without `origPaymentEur`: «—», never `paymentEur`', () => {
    const rows = claimMoneyChain(claim({ origPaymentEur: null, paymentEur: 800 }));
    expect(rows).toEqual([{ key: 'requested', amount: null, final: true, tone: 'pending' }]);
    const decided = claimMoneyChain(
      claim({ status: 'ZAAKCEPTOWANO', origPaymentEur: null, paymentEur: 800, amountApproved: 800 }),
    );
    expect(claimMoneyRow(decided, 'requested')?.amount).toBeNull();
  });
});

describe('claimMoneyChain — decided', () => {
  it('ZAAKCEPTOWANO with a correction: 1000 → 800 → 750, the decision final and green', () => {
    const rows = claimMoneyChain(claim({ status: 'ZAAKCEPTOWANO', paymentEur: 800, amountApproved: 750 }));
    expect(pairs(rows)).toEqual([
      ['requested', 1000],
      ['afterVerification', 800],
      ['approved', 750],
    ]);
    expect(last(rows)).toMatchObject({ key: 'approved', final: true, tone: 'approved' });
  });

  it('ZAAKCEPTOWANO without `amountApproved` (legacy): «Zatwierdzono —»', () => {
    const rows = claimMoneyChain(claim({ status: 'ZAAKCEPTOWANO', amountApproved: null }));
    expect(claimMoneyRow(rows, 'approved')).toEqual({
      key: 'approved',
      amount: null,
      final: true,
      tone: 'approved',
    });
  });

  it('the seed claim GWA/001/09/26 (ODRZUCONO): 1340 → 322,50 → 0, final red', () => {
    const rows = claimMoneyChain(
      claim({ status: 'ODRZUCONO', origPaymentEur: 1340, paymentEur: 322.5, amountApproved: null }),
    );
    expect(rows).toEqual([
      { key: 'requested', amount: 1340, final: false, tone: 'pending' },
      { key: 'afterVerification', amount: 322.5, final: false, tone: 'pending' },
      { key: 'approved', amount: 0, final: true, tone: 'rejected' },
    ]);
  });

  it('ODRZUCONO is 0 whatever a stale `amountApproved` says', () => {
    const rows = claimMoneyChain(claim({ status: 'ODRZUCONO', amountApproved: 500 }));
    expect(claimMoneyRow(rows, 'approved')?.amount).toBe(0);
  });
});

describe('claimMoneyChain — a reklamacja in progress', () => {
  it('after ZAAKCEPTOWANO (statusBeforeReklamacja): the decision, then «Kwota reklamacji» final, neutral', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'REKLAMACJA',
        statusBeforeReklamacja: 'ZAAKCEPTOWANO',
        paymentEur: 800,
        amountApproved: 700,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 300,
      }),
    );
    expect(pairs(rows)).toEqual([
      ['requested', 1000],
      ['afterVerification', 800],
      ['approved', 700],
      ['reklamacja', 300],
    ]);
    expect(claimMoneyRow(rows, 'approved')).toMatchObject({ final: false, tone: 'approved' });
    expect(last(rows)).toMatchObject({ key: 'reklamacja', final: true, tone: 'pending' });
  });

  it('after ODRZUCONO (statusBeforeReklamacja): the decision is 0 even with a stale `amountApproved`', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'REKLAMACJA',
        statusBeforeReklamacja: 'ODRZUCONO',
        amountApproved: 400,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 1000,
      }),
    );
    expect(claimMoneyRow(rows, 'approved')).toMatchObject({ amount: 0, tone: 'rejected' });
  });

  it('without `statusBeforeReklamacja` (a list item, a legacy row): accepted iff `amountApproved` is set', () => {
    const base = { status: 'REKLAMACJA' as const, reklamacjaSubmitted: true, reklamacjaAmount: 200 };
    expect(claimMoneyRow(claimMoneyChain(claim({ ...base, amountApproved: 600 })), 'approved')).toMatchObject({
      amount: 600,
      tone: 'approved',
    });
    expect(claimMoneyRow(claimMoneyChain(claim({ ...base, amountApproved: null })), 'approved')).toMatchObject({
      amount: 0,
      tone: 'rejected',
    });
    // `null` and absent are the same thing.
    expect(claimMoneyChain(claim({ ...base, amountApproved: 600, statusBeforeReklamacja: null }))).toEqual(
      claimMoneyChain(claim({ ...base, amountApproved: 600 })),
    );
  });

  it('a reklamacja without its amount (legacy): «Kwota reklamacji —», not bold', () => {
    const rows = claimMoneyChain(
      claim({ status: 'REKLAMACJA', statusBeforeReklamacja: 'ODRZUCONO', reklamacjaSubmitted: true }),
    );
    const row = claimMoneyRow(rows, 'reklamacja');
    expect(row).toMatchObject({ amount: null, final: true });
    expect(claimMoneyValueClass(row as ClaimMoneyRow)).not.toContain('font-bold');
  });
});

describe('claimMoneyChain — the reklamacja decided', () => {
  it('UZNANA after ZAAKCEPTOWANO: 700 + 200 → «Razem 900», green, final', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'ZAAKCEPTOWANO',
        paymentEur: 1000,
        amountApproved: 700,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 200,
        reklamacjaResolution: 'UZNANA',
      }),
    );
    expect(pairs(rows)).toEqual([
      ['requested', 1000],
      ['afterVerification', 1000],
      ['approved', 700],
      ['reklamacja', 200],
      ['approvedInReklamacja', 200],
      ['total', 900],
    ]);
    expect(claimMoneyRow(rows, 'approvedInReklamacja')).toMatchObject({ final: false, tone: 'approved' });
    expect(last(rows)).toEqual({ key: 'total', amount: 900, final: true, tone: 'approved' });
  });

  it('UZNANA after ODRZUCONO: 0 + 322,50 → «Razem 322,50» (the §27.8 sketch)', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'ODRZUCONO',
        origPaymentEur: 1340,
        paymentEur: 322.5,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 322.5,
        reklamacjaResolution: 'UZNANA',
      }),
    );
    expect(pairs(rows)).toEqual([
      ['requested', 1340],
      ['afterVerification', 322.5],
      ['approved', 0],
      ['reklamacja', 322.5],
      ['approvedInReklamacja', 322.5],
      ['total', 322.5],
    ]);
    expect(claimMoneyRow(rows, 'approved')?.tone).toBe('rejected');
  });

  it('ODRZUCONA after ZAAKCEPTOWANO: «Zatwierdzono w reklamacji 0», final red, no «Razem»', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'ZAAKCEPTOWANO',
        amountApproved: 700,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 300,
        reklamacjaResolution: 'ODRZUCONA',
      }),
    );
    expect(claimMoneyRow(rows, 'total')).toBeNull();
    expect(last(rows)).toEqual({ key: 'approvedInReklamacja', amount: 0, final: true, tone: 'rejected' });
  });

  it('ODRZUCONA after ODRZUCONO: both zeros, no «Razem»', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'ODRZUCONO',
        reklamacjaSubmitted: true,
        reklamacjaAmount: 1000,
        reklamacjaResolution: 'ODRZUCONA',
      }),
    );
    expect(pairs(rows).slice(2)).toEqual([
      ['approved', 0],
      ['reklamacja', 1000],
      ['approvedInReklamacja', 0],
    ]);
    expect(claimMoneyRow(rows, 'total')).toBeNull();
  });

  it('«Razem» with an unknown addend is «—», never a guess', () => {
    const noApproved = claimMoneyChain(
      claim({
        status: 'ZAAKCEPTOWANO',
        amountApproved: null,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 200,
        reklamacjaResolution: 'UZNANA',
      }),
    );
    expect(claimMoneyRow(noApproved, 'total')).toMatchObject({ amount: null, final: true });
    const noReklamacja = claimMoneyChain(
      claim({
        status: 'ZAAKCEPTOWANO',
        amountApproved: 700,
        reklamacjaSubmitted: true,
        reklamacjaAmount: null,
        reklamacjaResolution: 'UZNANA',
      }),
    );
    expect(claimMoneyRow(noReklamacja, 'approvedInReklamacja')?.amount).toBeNull();
    expect(claimMoneyRow(noReklamacja, 'total')?.amount).toBeNull();
  });

  it('the total stays on the cent', () => {
    const rows = claimMoneyChain(
      claim({
        status: 'ZAAKCEPTOWANO',
        amountApproved: 0.1,
        reklamacjaSubmitted: true,
        reklamacjaAmount: 0.2,
        reklamacjaResolution: 'UZNANA',
      }),
    );
    expect(claimMoneyRow(rows, 'total')?.amount).toBe(0.3);
  });

  it('a resolution without a filed reklamacja (impossible data) draws no reklamacja rows', () => {
    const rows = claimMoneyChain(
      claim({ status: 'ZAAKCEPTOWANO', amountApproved: 700, reklamacjaResolution: 'UZNANA', reklamacjaAmount: 5 }),
    );
    expect(rows.map((r) => r.key)).toEqual(['requested', 'afterVerification', 'approved']);
  });
});

describe('claimMoneyChain — invariants', () => {
  const ALL: ClaimMoneySource[] = [];
  for (const status of ['NA_WERYFIKACJI', 'OCZEKUJE_NA_AUTORYZACJE', 'ZAAKCEPTOWANO', 'ODRZUCONO', 'REKLAMACJA'] as const) {
    for (const amountApproved of [null, 500]) {
      for (const origPaymentEur of [null, 1000]) {
        for (const rek of [null, 'pending', 'UZNANA', 'ODRZUCONA'] as const) {
          ALL.push(
            claim({
              status,
              amountApproved,
              origPaymentEur,
              reklamacjaSubmitted: rek !== null,
              reklamacjaAmount: rek !== null ? 250 : null,
              reklamacjaResolution: rek === 'UZNANA' || rek === 'ODRZUCONA' ? rek : null,
            }),
          );
        }
      }
    }
  }

  it('exactly one `final`, and it is the last row', () => {
    for (const c of ALL) {
      const rows = claimMoneyChain(c);
      expect(finals(rows)).toEqual([last(rows)?.key]);
    }
  });

  it('rows keep the chain order, each key at most once', () => {
    for (const c of ALL) {
      const keys = claimMoneyChain(c).map((r) => r.key);
      const order = keys.map((k) => CLAIM_MONEY_KEYS.indexOf(k));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('«Razem» only on UZNANA', () => {
    for (const c of ALL) {
      const hasTotal = claimMoneyRow(claimMoneyChain(c), 'total') !== null;
      expect(hasTotal).toBe(c.reklamacjaResolution === 'UZNANA');
    }
  });
});

describe('the value — weight, colour, format', () => {
  it('«—» is never bold nor coloured', () => {
    for (const tone of ['approved', 'rejected', 'pending'] as const) {
      for (const final of [true, false]) {
        const cls = claimMoneyValueClass({ amount: null, final, tone });
        expect(cls).not.toContain('font-bold');
        expect(cls).toContain('text-text-sub');
        expect(cls).not.toMatch(/success|danger/);
      }
    }
  });

  it('the final value is bold in its tone (MONEY_TONE_TEXT, with the dark pairs)', () => {
    expect(claimMoneyValueClass({ amount: 900, final: true, tone: 'approved' })).toBe(
      'font-bold text-success-dark dark:text-success',
    );
    expect(claimMoneyValueClass({ amount: 0, final: true, tone: 'rejected' })).toBe(
      'font-bold text-danger-dark dark:text-danger',
    );
    expect(claimMoneyValueClass({ amount: 1000, final: true, tone: 'pending' })).toBe('font-bold text-text');
  });

  it('every other value is plain, whatever its tone', () => {
    expect(claimMoneyValueClass({ amount: 0, final: false, tone: 'rejected' })).toBe('font-normal text-text');
  });

  it('«{amount} €» with two decimals, pl-PL; «—» for unknown', () => {
    expect(formatClaimMoney(322.5)).toBe('322,50 €');
    expect(formatClaimMoney(0)).toBe('0,00 €');
    expect(formatClaimMoney(12345.67)).toMatch(/^12\s345,67 €$/u);
    expect(formatClaimMoney(null)).toBe('—');
  });
});
