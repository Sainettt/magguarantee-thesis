'use client';

// `useMyOpiekun()` (docs/14 §27.13, docs/42 stage 7) — the carrier's opiekun
// for every «Skontaktuj się z opiekunem» of the portal (<ContactOpiekunLink>).
// A thin wrapper over `useMyCarrier()` (`GET /carriers/me`, one cached read for
// the whole portal, `MY_CARRIER_KEY`): no request of its own, and the same
// gate — idle for anyone but a carrier with an own company (`canReadMyCarrier`,
// so admin previewing the shell never asks and never sees a link).
//
// `null` while the read loads or after it failed, for a carrier without an
// opiekun (decision Y6 — no fallback address) and for a non-carrier.

import { useMemo } from 'react';

import { opiekunContactOf, type OpiekunContact } from '@/lib/carrier/opiekunContact';
import { useMyCarrier } from '@/lib/hooks/useMyCarrier';

export function useMyOpiekun(): OpiekunContact | null {
  const { data } = useMyCarrier();
  return useMemo(() => opiekunContactOf(data), [data]);
}
