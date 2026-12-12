// Live updates over SSE (docs/35 §4.1–4.3, stage 2).
//
// The stream `GET /api/v1/live/stream` carries a SIGNAL, not data (decision 6):
// `invalidate` = "something in these topics changed, re-read what you show".
// One list for both sides — the api declares topics on mutating routes
// (`@LiveTopic`) and publishes them from crons; the web maps each topic to its
// query keys (`apps/web/lib/live/topics.ts`, docs/35 §4.3).
//
// Runtime-dependency-free on purpose (no zod, no imports): the web bundle and
// the api both import it.

/**
 * Every topic, one per data domain a staff screen shows. Adding one is a
 * change of the contract with the web: extend docs/35 §4.3 and the web table.
 */
export const LIVE_TOPICS = [
  // wyjazdy (and everything derived from them: fleet boards, vehicle status,
  // km report, guarantee board, Kontrola, dashboard)
  'delegation',
  // wnioski
  'claim',
  // daily km (km board, Frame import, explanations)
  'vehicle_km',
  // vehicles, trailers, GPS devices
  'vehicle',
  // planista transfer requests (docs/29)
  'planner_transfer',
  // carriers, drivers, carrier / fleet documents
  'carrier',
  // the document verification queue (docs/30)
  'document_verification',
  // guarantee watchdog episodes (docs/31, plan §5)
  'guarantee',
  // users, teams, SSO mapping and grants
  'user',
  // admin reference settings: week limits, Kontrola thresholds, trailer types
  'settings',
] as const;

export type LiveTopic = (typeof LIVE_TOPICS)[number];

const KNOWN_LIVE_TOPICS: ReadonlySet<string> = new Set<string>(LIVE_TOPICS);

/** True for a string from {@link LIVE_TOPICS}. */
export function isLiveTopic(value: string): value is LiveTopic {
  return KNOWN_LIVE_TOPICS.has(value);
}

/** SSE `event:` names of the stream, in the order a client sees them. */
export const LIVE_STREAM_EVENTS = {
  /** Sent once, right after the headers: `data: {}`. */
  ready: 'ready',
  /** `data:` is a {@link LiveInvalidateData} JSON object. */
  invalidate: 'invalidate',
} as const;

/**
 * The tab id request header (decision 13): the uuid of the browser tab that
 * made a mutation. The api echoes it as `origin` so the author tab can skip its
 * own echo. Anything that is not uuid-shaped becomes `origin: null`.
 */
export const LIVE_TAB_ID_HEADER = 'X-Tab-Id';

/** The `data:` of an `invalidate` frame. */
export interface LiveInvalidateData {
  topics: LiveTopic[];
  /** `X-Tab-Id` of the request that caused it; `null` for a cron or a request without a uuid-shaped header. */
  origin: string | null;
}
