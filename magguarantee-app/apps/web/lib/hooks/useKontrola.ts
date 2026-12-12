'use client';

// TanStack Query hook of the opiekun «Kontrola» (docs/31 §4, docs/14 §20;
// 2026-11-04) — `GET /opiekun/kontrola`.
//
// Three consumers, one cache family under `OPIEKUN_KEY`:
//   • `<KontrolaStrip>` on the «Przewoźnicy» landing and the alarm dot of the
//     «Kontrola» tab in `<OpiekaTabsNav>` — both read the UNFILTERED scope of
//     the current week (`KONTROLA_SCOPE_QUERY`), i.e. the SAME key, so the
//     strip and the dot never disagree and the tab costs no extra request;
//   • `KontrolaView` — the filtered view (`carrier` / `planista` / `opiekun` /
//     `week` from the URL). Without filters its key IS the scope key.
//
// `placeholderData: keepPreviousData` — switching a filter keeps the previous
// numbers on screen until the new ones arrive: the page does not collapse to
// skeletons, and a tile that stays in alarm across the switch does not
// restart its blink (docs/14 §20.5 «перезапуск — только монтаж и переход»).

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { KontrolaQuery } from '@magguarantee/shared';

import { getOpiekunKontrola } from '@/lib/api/opiekun';

import { OPIEKUN_KEY } from './useOpiekunFleet';

export const KONTROLA_KEY = [...OPIEKUN_KEY, 'kontrola'] as const;

/** The whole scope, the current ISO week — the strip and the tab dot. */
export const KONTROLA_SCOPE_QUERY: KontrolaQuery = Object.freeze({});

/** Drops absent keys so `{ carrier: undefined }` and `{}` share one cache entry. */
function normalizeQuery(query: KontrolaQuery): KontrolaQuery {
  const out: KontrolaQuery = {};
  if (query.carrier) out.carrier = query.carrier;
  if (query.planista) out.planista = query.planista;
  if (query.opiekun) out.opiekun = query.opiekun;
  if (query.week) out.week = query.week;
  return out;
}

export function useKontrola(
  query: KontrolaQuery = KONTROLA_SCOPE_QUERY,
  options: { enabled?: boolean } = {},
) {
  const normalized = normalizeQuery(query);
  return useQuery({
    queryKey: [...KONTROLA_KEY, normalized],
    queryFn: () => getOpiekunKontrola(normalized),
    enabled: options.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}
