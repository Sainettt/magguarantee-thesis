'use client';

// `?open={id}` on a delegations list: open that trip's card once, read it
// alone when the list does not carry it, and drop the param when the card
// closes or the trip cannot be read — a reload or «back» must not pop it open
// again. Used by the carrier list (docs/14 §22.7, «Pokaż wyjazd») and by the
// eksport / weryfikator boards (docs/35 stage 6 — the Web Push click target).
// The decisions are the pure functions of `lib/delegations/openParam.ts`.

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import type { DelegationDto } from '@magguarantee/shared';

import {
  OPEN_DELEGATION_PARAM,
  hrefWithoutOpenParam,
  openParamFetchId,
  parseOpenDelegationParam,
  resolveOpenParam,
} from '@/lib/delegations/openParam';

import { useDelegation } from './useDelegations';

interface Options {
  /** The list on screen; `undefined` until it answered. */
  items: readonly DelegationDto[] | undefined;
  /** The list query finished (success or error) — only then is a single read worth it. */
  listSettled: boolean;
  /** Opens the card. Called once per id. */
  onOpen: (delegation: DelegationDto) => void;
}

export interface UseOpenDelegationParamResult {
  /** The URL carries `?open` (valid or not). */
  hasOpenParam: boolean;
  /** `router.replace` without `open` (scroll kept) — call when the card closes. */
  clearOpenParam: () => void;
}

export function useOpenDelegationParam({
  items,
  listSettled,
  onOpen,
}: Options): UseOpenDelegationParamResult {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  const raw = searchParams.get(OPEN_DELEGATION_PARAM);
  const openId = parseOpenDelegationParam(raw);
  const single = useDelegation(openParamFetchId({ openId, items, listSettled }));
  const resolution = resolveOpenParam({
    raw,
    openId,
    items,
    single: { data: single.data, isError: single.isError },
  });
  const target = resolution.kind === 'open' ? resolution.target : null;
  const drop = resolution.kind === 'drop';

  const clearOpenParam = useCallback(() => {
    router.replace(hrefWithoutOpenParam(pathname, searchParams.toString()), {
      scroll: false,
    });
  }, [router, pathname, searchParams]);

  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);

  // Once per id — a list refetch (live updates) must not pop the card open again.
  const openedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openId) {
      openedForRef.current = null;
      return;
    }
    if (!target || openedForRef.current === openId) return;
    openedForRef.current = openId;
    onOpenRef.current(target);
  }, [openId, target]);

  // A malformed id, or one the api does not return (deleted, not visible): drop it.
  useEffect(() => {
    if (drop) clearOpenParam();
  }, [drop, clearOpenParam]);

  return { hasOpenParam: raw !== null, clearOpenParam };
}
