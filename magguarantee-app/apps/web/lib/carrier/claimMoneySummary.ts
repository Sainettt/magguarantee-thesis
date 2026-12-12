// The money tiles of the carrier portal (`<ClaimMoneySummary>`, docs/14
// §27.7.1, §27.5.3, docs/42 stage 5): where the Start tiles lead and the month
// in «Zaakceptowane — {miesiąc}».
//
// The month is the one the api counted (`GET /claims/summary`
// `accepted.month`, `YYYY-MM` of Europe/Warsaw, decision Y5), named in the
// interface language — the standalone form («grudzień», "December"). Before
// the answer lands the label uses today's Warsaw month, which is what the api
// will count.
//
// Pure, framework-free, unit-tested (`claimMoneySummary.test.ts`).

import { CARRIER_CLAIMS_PATH } from '@/lib/carrier/listUrl';
import { todayIso } from '@/lib/format/week';
import { intlLocaleTag } from '@/lib/format/weekLabel';

/**
 * «Czekają na decyzję» on Start — the whole list: the two waiting statuses
 * cannot be picked with one filter value (decision Y4).
 */
export const CLAIMS_PENDING_HREF = CARRIER_CLAIMS_PATH;

/** «Zaakceptowane — {miesiąc}» on Start — the list filtered to accepted claims. */
export const CLAIMS_ACCEPTED_HREF = `${CARRIER_CLAIMS_PATH}?status=ZAAKCEPTOWANO`;

const MONTH_KEY_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Today's Warsaw month, `YYYY-MM`. */
export function currentWarsawMonth(): string {
  return todayIso().slice(0, 7);
}

/** `2026-12` → «grudzień» (pl) / "December" (en); anything else is echoed. */
export function acceptedMonthLabel(month: string, locale: string): string {
  const match = MONTH_KEY_RE.exec(month);
  if (!match) return month;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return new Intl.DateTimeFormat(intlLocaleTag(locale), { month: 'long', timeZone: 'UTC' }).format(
    date,
  );
}
