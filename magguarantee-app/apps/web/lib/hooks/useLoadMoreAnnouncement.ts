'use client';

// «Pokaż więcej» of an infinite list (docs/14 §27.15.1) — fetches the next
// page and builds the polite announcement «Załadowano kolejne: {count}» from
// the page that came. The announcement belongs to the filters it was made
// under (`resetKey`): a filter change starts the list over and silences it.
// Every announcement gets a new `id`, so two equal texts in a row («… 50»,
// «… 50») are still read out (`<ListLoadMore>` keys the live text on it).

import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';

export interface LoadMoreAnnouncement {
  id: number;
  text: string;
}

interface InfiniteListSource {
  fetchNextPage: () => Promise<{
    isError: boolean;
    data?: { pages: readonly { items: readonly unknown[] }[] } | undefined;
  }>;
  isFetchingNextPage: boolean;
}

export function useLoadMoreAnnouncement(query: InfiniteListSource, resetKey: string) {
  const t = useTranslations('carrier.list');
  const [state, setState] = useState<(LoadMoreAnnouncement & { key: string }) | null>(null);
  const { fetchNextPage, isFetchingNextPage } = query;

  const loadMore = useCallback(async () => {
    if (isFetchingNextPage) return;
    const result = await fetchNextPage();
    if (result.isError) return;
    const pages = result.data?.pages ?? [];
    const count = pages[pages.length - 1]?.items.length ?? 0;
    setState((prev) => ({
      id: (prev?.id ?? 0) + 1,
      key: resetKey,
      text: t('loadedMore', { count }),
    }));
  }, [fetchNextPage, isFetchingNextPage, resetKey, t]);

  const announcement: LoadMoreAnnouncement | null =
    state && state.key === resetKey ? { id: state.id, text: state.text } : null;

  return { loadMore, announcement };
}
