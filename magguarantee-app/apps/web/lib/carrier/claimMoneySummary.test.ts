// docs/14 §27.7.1 / §27.5.3 (docs/42 stage 5) — the money tiles: the Start
// links land on a list the «Wnioski» page understands, and the month of
// «Zaakceptowane — {miesiąc}» is named in the interface language.

import { describe, expect, it } from 'vitest';

import { parseCarrierClaimsFilters } from './listUrl';
import {
  acceptedMonthLabel,
  CLAIMS_ACCEPTED_HREF,
  CLAIMS_PENDING_HREF,
  currentWarsawMonth,
} from './claimMoneySummary';

describe('claimMoneySummary — Start links', () => {
  it('«Czekają na decyzję» → the whole list (two statuses, one filter cannot hold both — Y4)', () => {
    expect(CLAIMS_PENDING_HREF).toBe('/carrier/claims');
  });

  it('«Zaakceptowane» → the list filtered to ZAAKCEPTOWANO, a value the page parses', () => {
    expect(CLAIMS_ACCEPTED_HREF).toBe('/carrier/claims?status=ZAAKCEPTOWANO');
    const query = new URLSearchParams(CLAIMS_ACCEPTED_HREF.split('?')[1]);
    expect(parseCarrierClaimsFilters(query).status).toBe('ZAAKCEPTOWANO');
  });
});

describe('claimMoneySummary — the month', () => {
  it('the standalone month name in the interface language', () => {
    expect(acceptedMonthLabel('2026-12', 'pl')).toBe('grudzień');
    expect(acceptedMonthLabel('2027-02', 'pl')).toBe('luty');
    expect(acceptedMonthLabel('2026-12', 'en')).toBe('December');
    expect(acceptedMonthLabel('2027-01', 'en')).toBe('January');
  });

  it('a month key that is not `YYYY-MM` is echoed', () => {
    expect(acceptedMonthLabel('2026-13', 'pl')).toBe('2026-13');
    expect(acceptedMonthLabel('garbage', 'en')).toBe('garbage');
  });

  it('the fallback before the answer: today’s Warsaw month as `YYYY-MM`', () => {
    expect(currentWarsawMonth()).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });
});
