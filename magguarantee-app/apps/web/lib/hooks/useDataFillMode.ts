'use client';

// `useDataFillMode` — is «Tryb uzupełniania danych» in force (docs/37 §4.2,
// docs/14 §19.12.1). ONE hook for the staff banner and the four create forms.
//
//   - Asked only by a creator: `carriers.write` or `fleet.write` (admin and
//     opiekun by role) — the route's own gate. Nobody else sends the request
//     and everybody else reads «off».
//   - Fresh: the live topic `settings` invalidates `DATA_FILL_MODE_KEY`
//     (`lib/live/topics.ts`), a window focus refetches, `staleTime` 60 s.
//   - The lazy auto-off (§4.1, no event at midnight) is applied on every
//     render over the answer (`dataFillModeView` + shared `businessTodayIso`).
//   - Loading, no right, or a failed read → off (D8): no banner, strict forms.
//   - `refresh()` — the forms' «re-read the mode» after a 400 / 422 (§19.12.5);
//     resolves to the FRESH `active` (`false` when the read fails).

import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { businessTodayIso } from '@magguarantee/shared';

import { getDataFillModeStatus } from '@/lib/api/settings';
import { SUPPRESS_GLOBAL_ERROR } from '@/lib/query/globalErrors';
import {
  dataFillModeView,
  type DataFillModeView,
} from '@/lib/settings/dataFillMode';

import { useCan } from './useCan';

export const DATA_FILL_MODE_KEY = ['dataFillMode'] as const;

/** The creators' rights — any of them reads the mode (the api's gate). */
const CREATOR_RIGHTS = ['carriers.write', 'fleet.write'] as const;

export interface DataFillModeState extends DataFillModeView {
  /**
   * The api answered and the last read did not fail — `active: false` is then
   * a real «off», not «not known yet» (the banner drops its «hidden» token
   * only on a real off).
   */
  known: boolean;
  /** Re-reads the mode now; the fresh `active` (`false` on a failed read). */
  refresh: () => Promise<boolean>;
}

export function useDataFillMode(): DataFillModeState {
  const canCreate = useCan(CREATOR_RIGHTS);
  const query = useQuery({
    queryKey: DATA_FILL_MODE_KEY,
    queryFn: getDataFillModeStatus,
    enabled: canCreate,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    // A failed read is «off» (§19.12.5) — no toast, the user just works
    // under the usual rules.
    meta: SUPPRESS_GLOBAL_ERROR,
  });
  const { refetch } = query;

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!canCreate) return false;
    const result = await refetch();
    return dataFillModeView(result.data, result.isError, businessTodayIso()).active;
  }, [canCreate, refetch]);

  const view = canCreate
    ? dataFillModeView(query.data, query.isError, businessTodayIso())
    : dataFillModeView(undefined, false, businessTodayIso());
  const known = canCreate && query.data !== undefined && !query.isError;
  return { ...view, known, refresh };
}
