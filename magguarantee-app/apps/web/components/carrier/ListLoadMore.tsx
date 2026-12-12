'use client';

// «Pokaż więcej» under the carrier lists «Wyjazdy» and «Wnioski» (docs/14
// §27.15.1, P4): appends the next cursor page of a `useInfiniteQuery` instead
// of a 50-row ceiling. `Button variant="outline"`, centred, full width on a
// phone; while the page loads — `Loader2` + `aria-busy`, a second press is
// ignored (not `disabled`: the button keeps the keyboard focus for the next
// press); no next page — the button is gone. After each
// page a polite live line says how many came: «Załadowano kolejne: {count}».
// The live region is always in the DOM (an announcement needs an existing
// region); the text is keyed on the announcement's `id`, so the same count
// twice in a row is read out again (`useLoadMoreAnnouncement`).

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/Button';
import type { LoadMoreAnnouncement } from '@/lib/hooks/useLoadMoreAnnouncement';

export interface ListLoadMoreProps {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  /** The announcement of the last appended page, `null` for none. */
  announcement: LoadMoreAnnouncement | null;
}

export function ListLoadMore({
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  announcement,
}: ListLoadMoreProps) {
  const t = useTranslations('carrier.list');
  return (
    <>
      {hasNextPage ? (
        <div className="mt-4 flex justify-center">
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            onClick={() => {
              if (!isFetchingNextPage) onLoadMore();
            }}
            aria-busy={isFetchingNextPage || undefined}
          >
            {isFetchingNextPage ? (
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            ) : null}
            {t('loadMore')}
          </Button>
        </div>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement ? <span key={announcement.id}>{announcement.text}</span> : null}
      </p>
    </>
  );
}
