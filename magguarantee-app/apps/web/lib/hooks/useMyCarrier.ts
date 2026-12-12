'use client';

// `GET /carriers/me` — the carrier's OWN company («Moja firma», docs/14
// §27.12, docs/42 stage 2). One cached read for the whole portal: stage 3
// takes `pendingFields` from it (the «Wniosek» column of «Wyjazdy»: a blocked
// carrier gets «czeka na uzupełnienie danych w myfloat» instead of «Złóż
// wniosek»); stage 7's `useMyOpiekun` reads `opiekun` from the same query.
//
// Enabled only for a real przewoznik (`canReadMyCarrier`): an admin previewing
// the carrier shell would get 403 — the query stays idle for him, `data`
// stays `undefined`, nothing is toasted.
//
// The key sits under `CARRIERS_KEY` (['carriers', 'me']), so the live
// `carrier` topic and every carrier / fleet mutation that drops CARRIERS_KEY
// refresh the marks too.

import { useQuery } from '@tanstack/react-query';

import { getMyCarrier } from '@/lib/api/carriers';
import { canReadMyCarrier } from '@/lib/auth/myCarrier';
import { useAuth } from '@/lib/hooks/useAuth';
import { CARRIERS_KEY } from '@/lib/hooks/useCarriers';

export const MY_CARRIER_KEY = [...CARRIERS_KEY, 'me'] as const;

export function useMyCarrier() {
  const { user } = useAuth();
  return useQuery({
    queryKey: MY_CARRIER_KEY,
    queryFn: getMyCarrier,
    enabled: canReadMyCarrier(user),
    staleTime: 5 * 60_000,
  });
}
