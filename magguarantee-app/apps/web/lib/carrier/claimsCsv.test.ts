// docs/14 §27.7.2 (docs/42 §6.1 п. 12, §7.3, stage 7; decisions 2–3, §27.26)
// and the owner decision 2026-12-11 (§27.27.5) — the CSV of «Wnioski»:
// PL-Excel format in both languages, the fifteen columns, the money columns
// from `claimMoneyChain` («Kwota zatwierdzona» = the decision only, rejected
// 0,00), «Razem zatwierdzono» for every decided claim, quoting and the
// formula-injection guard, the Warsaw days, every page of the current filters.

import { describe, expect, it } from 'vitest';
import type { ClaimStatus } from '@magguarantee/shared';

import type { Paginated } from '@/lib/api/query';
import { parseCarrierClaimsFilters } from '@/lib/carrier/listUrl';

import { claimMoneyChain } from './claimMoneyChain';
import {
  buildClaimsCsv,
  CLAIMS_CSV_COLUMNS,
  claimsCsvFileName,
  claimsCsvQuery,
  csvCalendarDay,
  csvField,
  csvInstantDay,
  csvKm,
  csvMoney,
  csvReklamacjaResult,
  csvText,
  csvTotalApproved,
  fetchAllPages,
  type ClaimsCsvLabels,
  type ClaimsCsvRow,
} from './claimsCsv';

const STATUS_PL: Record<ClaimStatus, string> = {
  NA_WERYFIKACJI: 'Weryfikacja',
  ZAAKCEPTOWANO: 'Zaakceptowano',
  ODRZUCONO: 'Odrzucono',
  REKLAMACJA: 'Reklamacja',
  OCZEKUJE_NA_AUTORYZACJE: 'Czeka na autoryzację',
};

const LABELS: ClaimsCsvLabels = {
  headers: {
    number: 'Numer',
    vehicle: 'Ciągnik',
    periodFrom: 'Okres od',
    periodTo: 'Okres do',
    mileage: 'Przebieg km',
    guarantee: 'Gwarancja km',
    status: 'Status',
    amountRequested: 'Kwota wnioskowana EUR',
    amountAfterVerification: 'Kwota po weryfikacji EUR',
    amountApproved: 'Kwota zatwierdzona EUR',
    reklamacjaAmount: 'Reklamacja EUR',
    reklamacjaResult: 'Reklamacja — wynik',
    total: 'Razem zatwierdzono EUR',
    submittedAt: 'Data złożenia',
    decidedAt: 'Data decyzji',
  },
  status: (s) => STATUS_PL[s],
  reklamacjaResult: (r) => ({ pending: 'w toku', UZNANA: 'uznana', ODRZUCONA: 'odrzucona' })[r],
};

/** The cells of the money columns 8–13 (0-based 7–12). */
const moneyCells = (line: string | undefined) => line?.split(';').slice(7, 13);

const row = (over: Partial<ClaimsCsvRow> = {}): ClaimsCsvRow => ({
  nrZgl: 'GWA/012/12/26',
  vehiclePlate: 'WGM1234',
  vehicleSideNumber: '117',
  dateStart: '2026-11-02T00:00:00.000Z',
  dateEnd: '2026-11-08T00:00:00.000Z',
  mileage: 3241.5,
  kmGuaranteed: 4200,
  status: 'ZAAKCEPTOWANO',
  origPaymentEur: 479.25,
  paymentEur: 460,
  amountApproved: 450,
  reklamacjaSubmitted: false,
  reklamacjaResolution: null,
  reklamacjaAmount: null,
  createdAt: '2026-11-09T07:30:00.000Z',
  decidedAt: '2026-11-12T23:30:00.000Z',
  ...over,
});

const lines = (csv: string) => csv.replace(/^﻿/, '').split('\r\n');

describe('buildClaimsCsv — the file', () => {
  it('BOM, `;`, CRLF, the header in column order, one line per claim', () => {
    const csv = buildClaimsCsv([row(), row({ nrZgl: 'GWA/013/12/26' })], LABELS);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    const [header, first, second, tail] = lines(csv);
    expect(header).toBe(
      'Numer;Ciągnik;Okres od;Okres do;Przebieg km;Gwarancja km;Status;Kwota wnioskowana EUR;Kwota po weryfikacji EUR;Kwota zatwierdzona EUR;Reklamacja EUR;Reklamacja — wynik;Razem zatwierdzono EUR;Data złożenia;Data decyzji',
    );
    // 13.11 — the decision at 23:30 UTC is the next Warsaw day.
    expect(first).toBe(
      'GWA/012/12/26;WGM1234 · 117;02.11.2026;08.11.2026;3241,5;4200;Zaakceptowano;479,25;460,00;450,00;;;450,00;09.11.2026;13.11.2026',
    );
    expect(second?.startsWith('GWA/013/12/26;')).toBe(true);
    expect(tail).toBe('');
    expect(CLAIMS_CSV_COLUMNS).toHaveLength(15);
  });

  it('a header-only file for no claims (the button prevents it — decision 2)', () => {
    expect(lines(buildClaimsCsv([], LABELS))).toHaveLength(2);
  });

  it('the vehicle: plate first; without a side number the plate alone', () => {
    expect(lines(buildClaimsCsv([row({ vehicleSideNumber: null })], LABELS))[1]).toContain(
      ';WGM1234;',
    );
  });

  it('status — the carrier label, «Czeka na autoryzację» its own value (Y4)', () => {
    const csv = buildClaimsCsv(
      [
        row({ status: 'NA_WERYFIKACJI', amountApproved: null, decidedAt: null }),
        row({ status: 'OCZEKUJE_NA_AUTORYZACJE', amountApproved: null, decidedAt: null }),
      ],
      LABELS,
    );
    const [, verifying, awaiting] = lines(csv);
    expect(verifying?.split(';')[6]).toBe('Weryfikacja');
    expect(awaiting?.split(';')[6]).toBe('Czeka na autoryzację');
    // In verification: only the request; no «po weryfikacji» yet.
    expect(moneyCells(verifying)).toEqual(['479,25', '', '', '', '', '']);
    // Undecided: «po weryfikacji», no decision, no total, no decision date.
    expect(moneyCells(awaiting)).toEqual(['479,25', '460,00', '', '', '', '']);
    expect(awaiting?.split(';').slice(13)).toEqual(['09.11.2026', '']);
  });

  it('«Kwota wnioskowana» is `origPaymentEur` — empty when null, never `paymentEur`', () => {
    const csv = buildClaimsCsv([row({ origPaymentEur: null })], LABELS);
    expect(lines(csv)[1]?.split(';')[7]).toBe('');
  });

  it('the headers follow the UI language through the labels', () => {
    const en = buildClaimsCsv([row()], {
      ...LABELS,
      headers: { ...LABELS.headers, number: 'Number', vehicle: 'Tractor' },
      status: () => 'Accepted',
    });
    expect(lines(en)[0]?.startsWith('Number;Tractor;')).toBe(true);
    expect(lines(en)[1]?.split(';')[6]).toBe('Accepted');
    // Numbers and dates stay PL-Excel in EN too (decision 3).
    expect(lines(en)[1]?.split(';')[4]).toBe('3241,5');
    expect(lines(en)[1]?.split(';')[2]).toBe('02.11.2026');
  });
});

describe('the money columns — the chain (§27.27.5)', () => {
  it('the seed claim GWA/001/09/26 (ODRZUCONO): 1340,00 / 322,50 / 0,00 / empty / empty / 0,00', () => {
    const csv = buildClaimsCsv(
      [row({ status: 'ODRZUCONO', origPaymentEur: 1340, paymentEur: 322.5, amountApproved: null })],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])).toEqual(['1340,00', '322,50', '0,00', '', '', '0,00']);
  });

  it('«Kwota zatwierdzona» is the decision only: rejected 0,00 whatever `amountApproved` says; accepted without it — empty', () => {
    const csv = buildClaimsCsv(
      [
        row({ status: 'ODRZUCONO', amountApproved: 300 }),
        row({ status: 'ZAAKCEPTOWANO', amountApproved: null }),
      ],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])?.[2]).toBe('0,00');
    expect(moneyCells(lines(csv)[2])?.slice(2)).toEqual(['', '', '', '']);
  });

  it('UZNANA after an accepted claim: the decision stays 322,50; reklamacja 500,00 «uznana»; total 822,50', () => {
    const csv = buildClaimsCsv(
      [
        row({
          amountApproved: 322.5,
          reklamacjaSubmitted: true,
          reklamacjaResolution: 'UZNANA',
          reklamacjaAmount: 500,
        }),
      ],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])).toEqual(['479,25', '460,00', '322,50', '500,00', 'uznana', '822,50']);
  });

  it('UZNANA after a rejected claim: 0,00 + 500,00 → 500,00', () => {
    const csv = buildClaimsCsv(
      [
        row({
          status: 'ODRZUCONO',
          amountApproved: null,
          reklamacjaSubmitted: true,
          reklamacjaResolution: 'UZNANA',
          reklamacjaAmount: 500,
        }),
      ],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])?.slice(2)).toEqual(['0,00', '500,00', 'uznana', '500,00']);
  });

  it('ODRZUCONA adds nothing; a reklamacja in progress (list item, `decisionVerdict` fallback) — «w toku»', () => {
    const csv = buildClaimsCsv(
      [
        row({
          amountApproved: 322.5,
          reklamacjaSubmitted: true,
          reklamacjaResolution: 'ODRZUCONA',
          reklamacjaAmount: 500,
        }),
        row({ status: 'REKLAMACJA', amountApproved: 322.5, reklamacjaSubmitted: true, reklamacjaAmount: 100 }),
        row({ status: 'REKLAMACJA', amountApproved: null, reklamacjaSubmitted: true, reklamacjaAmount: 479.25 }),
      ],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])?.slice(2)).toEqual(['322,50', '500,00', 'odrzucona', '322,50']);
    expect(moneyCells(lines(csv)[2])?.slice(2)).toEqual(['322,50', '100,00', 'w toku', '322,50']);
    expect(moneyCells(lines(csv)[3])?.slice(2)).toEqual(['0,00', '479,25', 'w toku', '0,00']);
  });

  it('a legacy row: no `origPaymentEur` → empty, never `paymentEur`; UZNANA without its amount → total empty', () => {
    const csv = buildClaimsCsv(
      [
        row({ origPaymentEur: null }),
        row({ reklamacjaSubmitted: true, reklamacjaResolution: 'UZNANA', reklamacjaAmount: null }),
      ],
      LABELS,
    );
    expect(moneyCells(lines(csv)[1])?.[0]).toBe('');
    expect(moneyCells(lines(csv)[2])?.slice(2)).toEqual(['450,00', '', 'uznana', '']);
  });

  it('the outcome cell is a guarded text cell', () => {
    const csv = buildClaimsCsv(
      [row({ reklamacjaSubmitted: true, reklamacjaAmount: 10 })],
      { ...LABELS, reklamacjaResult: () => '=in progress' },
    );
    expect(moneyCells(lines(csv)[1])?.[4]).toBe("'=in progress");
  });

  it('csvTotalApproved — the chain total, else the decision alone, else empty', () => {
    const chain = (over: Partial<ClaimsCsvRow>) => claimMoneyChain(row(over));
    expect(csvTotalApproved(chain({ status: 'NA_WERYFIKACJI', amountApproved: null }))).toBeNull();
    expect(csvTotalApproved(chain({ status: 'ODRZUCONO' }))).toBe(0);
    expect(
      csvTotalApproved(
        chain({ amountApproved: 100, reklamacjaSubmitted: true, reklamacjaResolution: 'UZNANA', reklamacjaAmount: 50 }),
      ),
    ).toBe(150);
  });

  it('csvReklamacjaResult — empty without a reklamacja', () => {
    expect(csvReklamacjaResult({ reklamacjaSubmitted: false, reklamacjaResolution: null })).toBeNull();
    expect(csvReklamacjaResult({ reklamacjaSubmitted: true, reklamacjaResolution: null })).toBe('pending');
    expect(csvReklamacjaResult({ reklamacjaSubmitted: true, reklamacjaResolution: 'ODRZUCONA' })).toBe('ODRZUCONA');
  });

  it('the same figures as the card and the claim page — the chain rows', () => {
    const r = row({
      status: 'ODRZUCONO',
      origPaymentEur: 1340,
      paymentEur: 322.5,
      amountApproved: null,
      reklamacjaSubmitted: true,
      reklamacjaResolution: 'UZNANA',
      reklamacjaAmount: 322.5,
    });
    const chain = claimMoneyChain(r);
    const cells = moneyCells(lines(buildClaimsCsv([r], LABELS))[1]);
    const byKey = Object.fromEntries(chain.map((c) => [c.key, csvMoney(c.amount)]));
    expect(cells).toEqual([
      byKey.requested,
      byKey.afterVerification,
      byKey.approved,
      byKey.reklamacja,
      'uznana',
      byKey.total,
    ]);
  });
});

describe('cells', () => {
  it('money: two decimals, comma, no grouping', () => {
    expect(csvMoney(1234567.5)).toBe('1234567,50');
    expect(csvMoney(0)).toBe('0,00');
    expect(csvMoney(0.005)).toBe('0,01');
    expect(csvMoney(null)).toBe('');
    expect(csvMoney(Number.NaN)).toBe('');
  });

  it('km: one decimal at most, none on a whole number, no grouping', () => {
    expect(csvKm(12500)).toBe('12500');
    expect(csvKm(3241.5)).toBe('3241,5');
    expect(csvKm(3241.04)).toBe('3241');
    expect(csvKm(0)).toBe('0');
    expect(csvKm(-0.04)).toBe('0');
    expect(csvKm(null)).toBe('');
  });

  it('calendar days: the ISO date as is (no time zone shift)', () => {
    expect(csvCalendarDay('2026-11-02T00:00:00.000Z')).toBe('02.11.2026');
    expect(csvCalendarDay('2026-12-31')).toBe('31.12.2026');
    expect(csvCalendarDay(null)).toBe('');
    expect(csvCalendarDay('garbage')).toBe('');
  });

  it('instants: the Europe/Warsaw day (CET and CEST)', () => {
    expect(csvInstantDay('2026-11-12T22:59:00.000Z')).toBe('12.11.2026');
    expect(csvInstantDay('2026-11-12T23:00:00.000Z')).toBe('13.11.2026');
    expect(csvInstantDay('2026-07-14T22:00:00.000Z')).toBe('15.07.2026');
    expect(csvInstantDay(null)).toBe('');
    expect(csvInstantDay('not a date')).toBe('');
  });

  it('quoting: `;`, `"` and line breaks', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a;b')).toBe('"a;b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('one\ntwo')).toBe('"one\ntwo"');
    expect(csvField('one\r\ntwo')).toBe('"one\r\ntwo"');
  });

  it('formula injection: a leading = + - @ (tab, CR) gets a quote mark', () => {
    expect(csvText('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvText('+48 600')).toBe("'+48 600");
    expect(csvText('-5')).toBe("'-5");
    expect(csvText('@cmd')).toBe("'@cmd");
    expect(csvText('\t=1')).toBe("'\t=1");
    expect(csvText('=A1;B1')).toBe('"\'=A1;B1"');
    expect(csvText('GWA/012/12/26')).toBe('GWA/012/12/26');
    expect(csvText('a=b')).toBe('a=b');
  });

  it('a hostile number or plate never reaches Excel as a formula', () => {
    const csv = buildClaimsCsv([row({ nrZgl: '=HYPERLINK("x")', vehiclePlate: '@WGM' })], LABELS);
    const cells = lines(csv)[1]?.split(';') ?? [];
    expect(cells[0]).toBe('"\'=HYPERLINK(""x"")"');
    expect(cells[1]).toBe("'@WGM · 117");
  });
});

describe('the file name and the query', () => {
  it('wnioski-{RRRR-MM-DD}.csv — today in Warsaw', () => {
    expect(claimsCsvFileName(new Date('2026-12-11T10:00:00.000Z'))).toBe('wnioski-2026-12-11.csv');
    expect(claimsCsvFileName(new Date('2026-12-31T23:30:00.000Z'))).toBe('wnioski-2027-01-01.csv');
  });

  it('the current address filters and order, 200 a page', () => {
    const filters = parseCarrierClaimsFilters(
      new URLSearchParams(
        'q=WGM&status=ZAAKCEPTOWANO&vehicle=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa&from=2026-11-01&to=2026-11-30&sort=oldest',
      ),
    );
    expect(claimsCsvQuery(filters)).toEqual({
      limit: 200,
      q: 'WGM',
      status: 'ZAAKCEPTOWANO',
      vehicleId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      from: '2026-11-01',
      to: '2026-11-30',
      sort: 'oldest',
    });
    expect(claimsCsvQuery(parseCarrierClaimsFilters(new URLSearchParams('')))).toEqual({ limit: 200 });
  });
});

describe('fetchAllPages — every page of the filter', () => {
  const pages: Record<string, Paginated<number>> = {
    first: { items: [1, 2], nextCursor: 'c2' },
    c2: { items: [3, 4], nextCursor: 'c3' },
    c3: { items: [5], nextCursor: null },
  };

  it('follows `nextCursor` until null, in order', async () => {
    const asked: (string | undefined)[] = [];
    const items = await fetchAllPages(async (cursor) => {
      asked.push(cursor);
      const page = pages[cursor ?? 'first'];
      if (!page) throw new Error(String(cursor));
      return page;
    });
    expect(items).toEqual([1, 2, 3, 4, 5]);
    expect(asked).toEqual([undefined, 'c2', 'c3']);
  });

  it('one page — one request', async () => {
    let calls = 0;
    const items = await fetchAllPages(async () => {
      calls += 1;
      return { items: ['a'], nextCursor: null };
    });
    expect(items).toEqual(['a']);
    expect(calls).toBe(1);
  });

  it('a failed page fails the export (the page toasts)', async () => {
    await expect(
      fetchAllPages(async (cursor) => {
        if (cursor === 'c2') throw new Error('500');
        return pages.first as Paginated<number>;
      }),
    ).rejects.toThrow('500');
  });

  it('a repeating cursor or too many pages throws instead of looping', async () => {
    await expect(fetchAllPages(async () => ({ items: [1], nextCursor: 'same' }))).rejects.toThrow(
      /repeats/,
    );
    let n = 0;
    await expect(
      fetchAllPages(async () => ({ items: [n], nextCursor: `c${(n += 1)}` }), 3),
    ).rejects.toThrow(/too many/);
  });
});
