'use client';

// TanStack Query hook for /fleet/my (carrier panel — Phase 3). Backs every
// dropdown on the new-claim and new-delegation forms. The fleet rarely
// changes during a session so the staleTime is generous.
//
// `includeInactive` is opt-in: the new-claim form passes it because a
// wniosek may legitimately reference a vehicle that's now deactivated but
// was active during the past period being claimed. Other consumers (new
// delegation, fleet read-only lists) stick with the active-only default.

import { useQuery } from '@tanstack/react-query';

import { getMyFleet, type GetMyFleetOptions } from '@/lib/api/fleet';

export const MY_FLEET_KEY = ['fleet', 'my'] as const;

export interface UseMyFleetOptions extends GetMyFleetOptions {
  /**
   * Re-read on EVERY window focus, even while fresh. The new-wyjazd form
   * (docs/14 §19.13.2 BR5): a record can get a «Do uzupełnienia» mark while
   * the form is open, and the carrier has no live stream to learn it
   * (`lib/live/topics.ts`) — so coming back to the tab is the moment to look.
   */
  refetchOnEveryFocus?: boolean;
}

export function useMyFleet(opts: UseMyFleetOptions = {}) {
  const { includeInactive = false, refetchOnEveryFocus = false } = opts;
  return useQuery({
    queryKey: [...MY_FLEET_KEY, { includeInactive }] as const,
    queryFn: () => getMyFleet({ includeInactive }),
    staleTime: 5 * 60_000,
    ...(refetchOnEveryFocus ? { refetchOnWindowFocus: 'always' as const } : {}),
  });
}
