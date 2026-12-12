'use client';

// Runs one live-updates client for the life of the mount (docs/35 stage 3).
// Mounted by <LiveUpdatesGate> only for a signed-in user holding
// `live.subscribe`, keyed by the user id: a logout, a user switch or a revoked
// permission unmounts it, and the cleanup aborts the stream at once instead of
// letting it live on the still-valid access token for up to 15 min.
//
// Loaded with `next/dynamic` so the client and its topic table (which imports
// every domain's query keys) stay out of the login and carrier bundles.

import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { fetchWithRefresh } from '@/lib/api/client';
import { documentVisibility } from '@/lib/live/documentVisibility';
import { createLiveClient } from '@/lib/live/liveClient';
import { registerLiveClient } from '@/lib/live/registry';
import { getTabId } from '@/lib/live/tabId';

export function LiveStream(): null {
  const queryClient = useQueryClient();

  useEffect(() => {
    const client = createLiveClient({
      fetch: fetchWithRefresh,
      queryClient,
      tabId: getTabId(),
      visibility: documentVisibility(document),
    });
    const unregister = registerLiveClient(client);
    client.start();
    // StrictMode's dev double mount lands here first: `stop()` aborts the
    // request without arming a reconnect, the second mount starts a new one.
    return () => {
      unregister();
      client.stop();
    };
  }, [queryClient]);

  return null;
}
