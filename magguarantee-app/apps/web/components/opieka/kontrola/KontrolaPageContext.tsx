'use client';

// Page state of `/employee/opieka/kontrola` shared by its sections (docs/14
// §20.3) — one context instead of threading the same dozen props through every
// section and its table body. Provided by `KontrolaView`, which owns the URL
// (`router.replace`), the local search box and the single Kontrola query.

import { createContext, useContext } from 'react';
import type { KontrolaResponse } from '@magguarantee/shared';

import type { KontrolaAnchor } from '@/lib/kontrola/url';
import type { QueryErrorProps } from '@/lib/query/queryErrorProps';

export interface KontrolaPageState {
  data: KontrolaResponse | undefined;
  isLoading: boolean;
  /** The query failure; `hasData` = stale data is still on screen. */
  error: QueryErrorProps & { hasData: boolean };
  /** The local search box (plate / side no. / carrier). */
  search: string;
  /** URL filters or the search narrow the view → filtered-empty, not calm. */
  hasFilters: boolean;
  clearFilters: () => void;
  /** `?planista=` (id / `none`), `null` = all. */
  planista: string | null;
  setPlanista: (value: string | null) => void;
  /** Monday `YYYY-MM-DD` of the A6 / «Planiści» week. */
  weekStart: string;
  setWeekStart: (monday: string) => void;
  /** A comparison A4–A6 cell: filter by the carrier and go to its section. */
  focusCarrierSection: (carrierId: string, anchor: KontrolaAnchor) => void;
  /** Admin view — the «Opiekun» column and filter (п. 15). */
  isAdmin: boolean;
}

const KontrolaPageContext = createContext<KontrolaPageState | null>(null);

export const KontrolaPageProvider = KontrolaPageContext.Provider;

export function useKontrolaPage(): KontrolaPageState {
  const ctx = useContext(KontrolaPageContext);
  if (!ctx) throw new Error('useKontrolaPage outside <KontrolaPageProvider>');
  return ctx;
}
