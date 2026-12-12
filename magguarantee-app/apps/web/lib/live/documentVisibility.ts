// `VisibilitySource` over the Page Visibility API — the browser side of the
// live client's «only a visible tab holds a stream» rule (docs/35 п. 29).

import type { VisibilitySource } from './liveClient';

type VisibilityDocument = Pick<
  Document,
  'visibilityState' | 'addEventListener' | 'removeEventListener'
>;

export function documentVisibility(doc: VisibilityDocument): VisibilitySource {
  return {
    isVisible: () => doc.visibilityState !== 'hidden',
    subscribe(listener) {
      doc.addEventListener('visibilitychange', listener);
      return () => doc.removeEventListener('visibilitychange', listener);
    },
  };
}
