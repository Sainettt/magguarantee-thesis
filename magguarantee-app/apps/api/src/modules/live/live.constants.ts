// Constants of the live-update stream (docs/35 §4.1–4.2, stage 2). The topic
// list, the SSE event names and the `X-Tab-Id` header name are shared with the
// web and live in `@magguarantee/shared` (`constants/live.ts`).

/** DI token of the `LiveEventBus` (docs/35 §4.2). */
export const LIVE_EVENT_BUS = Symbol('LiveEventBus');

/**
 * Reflector key shared by `@LiveTopic(...)` and `@NoLiveTopic()`. A topic list
 * means "publish these on success"; the empty list is the `@NoLiveTopic`
 * sentinel. One key, so a handler-level decorator overrides a class-level one.
 */
export const LIVE_TOPICS_METADATA_KEY = 'liveTopics';

/** `: ping` comment frame interval — keeps idle proxies from cutting the stream (decision 14). */
export const LIVE_HEARTBEAT_MS = 25_000;

/**
 * Lifetime of a stream whose access token carried no `exp`. `AuthService`
 * always mints one, so this is a bound for the impossible case, equal to the
 * default `JWT_ACCESS_TTL` (15 min): permissions are checked only on connect
 * (decision 11), so no stream may live unbounded.
 */
export const LIVE_STREAM_FALLBACK_LIFETIME_MS = 15 * 60_000;

/**
 * Response headers of the stream. `no-transform` keeps intermediaries from
 * compressing / buffering; `X-Accel-Buffering: no` switches off nginx response
 * buffering (prod has a corporate nginx in front of Caddy).
 */
export const LIVE_STREAM_HEADERS: Readonly<Record<string, string>> = {
  // SSE is UTF-8 by definition (WHATWG HTML §9.2), no charset parameter needed.
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
  Connection: 'keep-alive',
};

/** `X-Tab-Id` must look like a uuid to become `origin` (decision 13); anything else → `null`. */
export const LIVE_TAB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
