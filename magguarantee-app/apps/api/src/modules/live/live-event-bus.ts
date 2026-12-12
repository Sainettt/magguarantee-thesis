import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Subject, type Observable } from 'rxjs';

import type { LiveInvalidateData, LiveTopic as LiveTopicName } from '@magguarantee/shared';

/**
 * One event on the bus = one `invalidate` frame on every open stream: "these
 * topics changed" (docs/35 decision 6 — a signal, never data). `origin` is the
 * `X-Tab-Id` of the request that caused it, `null` for a cron.
 */
export type LiveEvent = LiveInvalidateData;

/** What a publisher passes: topics, plus the tab id when it is an HTTP request. */
export interface LivePublishInput {
  topics: readonly LiveTopicName[];
  origin?: string | null;
}

/**
 * The live-update bus (docs/35 §4.2). Publishers: the global
 * `LiveTopicInterceptor` (successful mutating requests) and the crons.
 * Subscribers: the open `GET /live/stream` responses.
 *
 * Injected by the `LIVE_EVENT_BUS` token so a second implementation (Redis
 * pub/sub, once there is more than one api process — decision 7) replaces
 * {@link InMemoryLiveEventBus} without touching publishers or the stream.
 */
export interface LiveEventBus {
  /** Fire-and-forget; never throws. An empty topic list publishes nothing. */
  publish(event: LivePublishInput): void;
  /** Hot stream of events; completes when the application shuts down. */
  stream(): Observable<LiveEvent>;
}

/**
 * In-process bus — an RxJS `Subject` (decision 7: crons and BullMQ workers run
 * in the api process, so memory is enough).
 *
 * On module destroy the subject COMPLETES: every open stream sees `complete`
 * and ends its response, so `app.close()` is not held open by long-lived SSE
 * connections (the HTTP server only closes once they are gone).
 *
 * Subscribers must not throw from `next`: RxJS 7 reports such an error from a
 * timer (an uncaught exception), not to the publisher. The only subscriber,
 * `SseConnection`, catches everything itself.
 */
@Injectable()
export class InMemoryLiveEventBus implements LiveEventBus, OnModuleDestroy {
  private readonly subject = new Subject<LiveEvent>();
  private stopped = false;

  publish(event: LivePublishInput): void {
    // Nobody listening (no open stream, or after shutdown) → nothing to do.
    if (this.stopped || !this.subject.observed) return;
    const topics = [...new Set(event.topics)];
    if (topics.length === 0) return;
    this.subject.next({ topics, origin: event.origin ?? null });
  }

  stream(): Observable<LiveEvent> {
    return this.subject.asObservable();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.subject.complete();
  }
}
