// The live clients mounted right now (one per tab in practice). Lets the
// logout flow stop the stream the moment logout STARTS: until `/auth/me` is
// cleared the mount stays up, and a stream ending meanwhile (the access
// token's `exp`) would reconnect and refresh with a cookie the logout is
// revoking. The mount (`components/live/LiveStream.tsx`) stops it again on
// unmount; `stop()` is idempotent.

interface Stoppable {
  stop(): void;
}

const active = new Set<Stoppable>();

/** Registers a running client; returns the unregister. */
export function registerLiveClient(client: Stoppable): () => void {
  active.add(client);
  return () => {
    active.delete(client);
  };
}

/** Stops every running live client (call before `POST /auth/logout`). */
export function stopLiveUpdates(): void {
  for (const client of [...active]) client.stop();
}
