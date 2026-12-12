'use client';

// Who gets a live stream: a signed-in user holding `live.subscribe` (every
// staff role; never a carrier — docs/35 п. 2; revocable per user, docs/25).
// `useCan` is false while `/auth/me` loads, for an anonymous visitor and for a
// carrier, so none of them opens a stream.
//
// Only rendered off the login pages (<LiveUpdates> decides that BEFORE this
// component calls `useAuth`).

import dynamic from 'next/dynamic';

import { useAuth } from '@/lib/hooks/useAuth';
import { useCan } from '@/lib/hooks/useCan';

const LiveStream = dynamic(() => import('./LiveStream').then((m) => m.LiveStream), {
  ssr: false,
});

export function LiveUpdatesGate() {
  const { user } = useAuth();
  const canSubscribe = useCan('live.subscribe');
  if (!user || !canSubscribe) return null;
  // Keyed by the user: another account in the same tab gets a fresh client.
  return <LiveStream key={user.id} />;
}
