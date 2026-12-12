import type { Logger } from '@nestjs/common';
import type { Observable, Subscription } from 'rxjs';

import { LIVE_STREAM_EVENTS } from '@magguarantee/shared';

import { describeError } from '../../common/ops-alert/redact';
import { LIVE_HEARTBEAT_MS, LIVE_STREAM_HEADERS } from './live.constants';
import type { LiveEvent } from './live-event-bus';

/** Longest delay `setTimeout` honours; a larger one fires at once (Node clamps to 1 ms). */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** The slice of an Express response the stream writes to (a plain object in specs). */
export interface SseResponse {
  readonly writableEnded: boolean;
  readonly destroyed: boolean;
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): unknown;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'error', listener: (err: unknown) => void): unknown;
}

/** Why a stream ended — for the debug line and the specs. */
export type SseCloseReason = 'client_closed' | 'token_expired' | 'shutdown' | 'error';

export interface SseConnectionOptions {
  res: SseResponse;
  /** The bus stream; each event becomes one `invalidate` frame, `complete` ends the response. */
  events: Observable<LiveEvent>;
  /** Epoch ms at which the server ends the stream — the access token's `exp` (decision 11). */
  closeAtMs: number;
  logger: Logger;
  /** For log lines only. */
  userId: string;
  now?: () => number;
  heartbeatMs?: number;
}

/** One SSE frame: `event:` + a single-line `data:` (JSON.stringify never emits a raw newline). */
export function sseFrame(event: string, data: string): string {
  return `event: ${event}\ndata: ${data}\n\n`;
}

/** The comment frame of the heartbeat (decision 14). */
export const SSE_PING_FRAME = ': ping\n\n';

/**
 * One open `GET /live/stream` response (docs/35 §4.1). Written raw (not
 * `@Sse()`) because the protocol needs a `: ping` comment frame.
 *
 *  - headers flushed at once, then `event: ready` / `data: {}`;
 *  - every bus event → `event: invalidate` / `data: {"topics":[…],"origin":…}`;
 *  - `: ping` every 25 s;
 *  - the server ends the response at the access token's `exp` (decision 11),
 *    and when the bus completes (application shutdown);
 *  - the response's `close` (client gone, or our own `end()`) unsubscribes and
 *    clears every timer.
 *
 * Nothing here throws once the headers are out: every write is guarded and a
 * failed write ends the stream. Cleanup keys on the RESPONSE `close`, not the
 * request's: on Node ≥ 16 `req` emits `close` as soon as its body has been
 * consumed (a GET with `Content-Length: 0` through body-parser), which would
 * drop a healthy stream at once.
 */
export class SseConnection {
  private closed = false;
  private heartbeat: NodeJS.Timeout | null = null;
  private expiry: NodeJS.Timeout | null = null;
  private subscription: Subscription | null = null;

  private constructor(private readonly opts: SseConnectionOptions) {}

  /** Writes the headers and the `ready` frame, then starts listening. */
  static open(opts: SseConnectionOptions): SseConnection {
    const connection = new SseConnection(opts);
    connection._start();
    return connection;
  }

  /** True once the stream ended (either side). */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Ends the stream from the server side. Idempotent; never throws. */
  close(reason: SseCloseReason): void {
    if (this.closed) return;
    this._dispose(reason);
    const { res } = this.opts;
    if (res.writableEnded || res.destroyed) return;
    try {
      res.end();
    } catch (err) {
      this._warn('live stream: ending the response failed', err);
    }
  }

  // ── internals ──────────────────────────────────────────

  private _start(): void {
    const { res } = this.opts;
    res.status(200);
    for (const [name, value] of Object.entries(LIVE_STREAM_HEADERS)) res.setHeader(name, value);
    res.flushHeaders();
    res.on('close', () => this._dispose('client_closed'));
    // A socket error must not become an unhandled 'error' event.
    res.on('error', (err) => {
      this._warn('live stream: response error', err);
      this._dispose('error');
    });
    // The client may have gone while the guards ran — then `close` is history.
    if (res.destroyed || res.writableEnded) {
      this._dispose('client_closed');
      return;
    }

    this._write(sseFrame(LIVE_STREAM_EVENTS.ready, '{}'));

    const now = this.opts.now ?? Date.now;
    const heartbeatMs = this.opts.heartbeatMs ?? LIVE_HEARTBEAT_MS;
    this.heartbeat = setInterval(() => this._write(SSE_PING_FRAME), heartbeatMs);
    this.heartbeat.unref();
    const untilExpiry = Math.min(Math.max(this.opts.closeAtMs - now(), 0), MAX_TIMER_DELAY_MS);
    this.expiry = setTimeout(() => this.close('token_expired'), untilExpiry);
    this.expiry.unref();

    // Subscribed last: a bus that is already shut down completes synchronously
    // and the close above must find the timers to clear.
    this.subscription = this.opts.events.subscribe({
      next: (event) => this._write(sseFrame(LIVE_STREAM_EVENTS.invalidate, invalidateData(event))),
      complete: () => this.close('shutdown'),
      error: (err: unknown) => {
        this._warn('live stream: bus error', err);
        this.close('error');
      },
    });
    if (this.closed) this.subscription.unsubscribe();
  }

  private _write(chunk: string): void {
    const { res } = this.opts;
    if (this.closed || res.writableEnded || res.destroyed) return;
    try {
      res.write(chunk);
    } catch (err) {
      this._warn('live stream: write failed', err);
      this.close('error');
    }
  }

  private _dispose(reason: SseCloseReason): void {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.expiry) clearTimeout(this.expiry);
    this.heartbeat = null;
    this.expiry = null;
    this.subscription?.unsubscribe();
    this.subscription = null;
    // DEBUG only: pino-http already logs one line per stream when it ends.
    this.opts.logger.debug({ msg: 'live stream closed', reason, userId: this.opts.userId });
  }

  private _warn(msg: string, err: unknown): void {
    this.opts.logger.warn({ msg, userId: this.opts.userId, ...describeError(err) });
  }
}

/** `{"topics":[…],"origin":…}` — built by JSON.stringify of a fresh object, never by concatenation. */
function invalidateData(event: LiveEvent): string {
  return JSON.stringify({ topics: event.topics, origin: event.origin });
}
