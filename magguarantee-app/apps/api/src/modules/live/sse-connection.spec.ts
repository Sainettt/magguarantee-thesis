// The SSE writer of `GET /live/stream` (docs/35 §4.1, decisions 11, 14) against
// a fake response: frame format, heartbeat, close at the token's `exp`,
// cleanup on client close, end on bus completion, and "nothing throws once the
// headers are out".

import { EventEmitter } from 'node:events';

import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';

import type { LiveEvent } from './live-event-bus';
import { LIVE_HEARTBEAT_MS } from './live.constants';
import { SSE_PING_FRAME, SseConnection, sseFrame, type SseResponse } from './sse-connection';

const T0 = new Date('2026-11-10T10:00:00.000Z').getTime();

class FakeResponse extends EventEmitter implements SseResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  flushed = false;
  chunks: string[] = [];
  writableEnded = false;
  destroyed = false;
  failWrites = false;

  status(code: number): this {
    this.statusCode = code;
    return this;
  }
  setHeader(name: string, value: string): this {
    this.headers[name] = value;
    return this;
  }
  flushHeaders(): void {
    this.flushed = true;
  }
  write(chunk: string): boolean {
    if (this.failWrites) throw new Error('EPIPE');
    if (this.writableEnded) throw new Error('write after end');
    this.chunks.push(chunk);
    return true;
  }
  end(): this {
    this.writableEnded = true;
    this.emit('close');
    return this;
  }
  /** The client went away. */
  disconnect(): void {
    this.destroyed = true;
    this.emit('close');
  }
  body(): string {
    return this.chunks.join('');
  }
}

function open(opts: { closeInMs?: number; res?: FakeResponse; events?: Subject<LiveEvent> } = {}): {
  res: FakeResponse;
  bus: Subject<LiveEvent>;
  conn: SseConnection;
  logger: Logger;
} {
  const res = opts.res ?? new FakeResponse();
  const bus = opts.events ?? new Subject<LiveEvent>();
  const logger = new Logger('LiveStreamSpec');
  const conn = SseConnection.open({
    res,
    events: bus.asObservable(),
    closeAtMs: T0 + (opts.closeInMs ?? 15 * 60_000),
    logger,
    userId: 'u-1',
    now: () => T0,
  });
  return { res, bus, conn, logger };
}

describe('SseConnection', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ now: T0 });
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('flushes 200 + the SSE headers at once, then the ready frame', () => {
    const { res } = open();

    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    expect(res.flushed).toBe(true);
    expect(res.body()).toBe('event: ready\ndata: {}\n\n');
  });

  it('every bus event becomes one invalidate frame with JSON {topics, origin}', () => {
    const { res, bus } = open();
    res.chunks.length = 0;

    bus.next({ topics: ['delegation', 'vehicle'], origin: '0f8fad5b-d9cb-469f-a165-70867728950e' });
    bus.next({ topics: ['user'], origin: null });

    expect(res.chunks).toEqual([
      'event: invalidate\ndata: {"topics":["delegation","vehicle"],"origin":"0f8fad5b-d9cb-469f-a165-70867728950e"}\n\n',
      'event: invalidate\ndata: {"topics":["user"],"origin":null}\n\n',
    ]);
  });

  it('the data line is JSON.stringify, so hostile text stays inside one data line', () => {
    const { res, bus } = open();
    res.chunks.length = 0;
    const origin = 'x"\n\nevent: ready\ndata: {}';

    bus.next({ topics: ['claim'], origin });

    const [frame] = res.chunks;
    expect(frame?.split('\n\n')).toEqual([`event: invalidate\ndata: ${JSON.stringify({ topics: ['claim'], origin })}`, '']);
    expect(JSON.parse(frame?.split('\n')[1]?.slice('data: '.length) ?? '')).toEqual({ topics: ['claim'], origin });
  });

  it('sends a `: ping` comment every 25 s', () => {
    const { res } = open();
    res.chunks.length = 0;

    jest.advanceTimersByTime(LIVE_HEARTBEAT_MS - 1);
    expect(res.chunks).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(res.chunks).toEqual([SSE_PING_FRAME]);
    jest.advanceTimersByTime(2 * LIVE_HEARTBEAT_MS);
    expect(res.chunks).toEqual([SSE_PING_FRAME, SSE_PING_FRAME, SSE_PING_FRAME]);
    expect(SSE_PING_FRAME).toBe(': ping\n\n');
  });

  it('ends the response at the access token exp and stops writing', () => {
    const { res, bus, conn } = open({ closeInMs: 60_000 });

    jest.advanceTimersByTime(59_999);
    expect(res.writableEnded).toBe(false);
    jest.advanceTimersByTime(1);

    expect(res.writableEnded).toBe(true);
    expect(conn.isClosed).toBe(true);
    const before = res.chunks.length;
    bus.next({ topics: ['delegation'], origin: null });
    jest.advanceTimersByTime(LIVE_HEARTBEAT_MS * 4);
    expect(res.chunks).toHaveLength(before);
    expect(bus.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('an already expired token (exp in the past) ends the stream right after the ready frame', () => {
    const { res } = open({ closeInMs: -5_000 });

    expect(res.body()).toBe('event: ready\ndata: {}\n\n');
    jest.advanceTimersByTime(0);
    expect(res.writableEnded).toBe(true);
  });

  it('client close: unsubscribes from the bus and clears every timer; later events write nothing', () => {
    const { res, bus, conn } = open();
    expect(bus.observed).toBe(true);
    expect(jest.getTimerCount()).toBe(2);

    res.disconnect();

    expect(conn.isClosed).toBe(true);
    expect(bus.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    const before = res.chunks.length;
    bus.next({ topics: ['claim'], origin: null });
    expect(res.chunks).toHaveLength(before);
    expect(res.writableEnded).toBe(false);
  });

  it('bus completion (application shutdown) ends the response and clears the timers', () => {
    const { res, bus } = open();

    bus.complete();

    expect(res.writableEnded).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a bus that is already complete ends the stream at once', () => {
    const events = new Subject<LiveEvent>();
    events.complete();

    const { res } = open({ events });

    expect(res.writableEnded).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a client gone before the handler ran: no frames, no timers, no subscription', () => {
    const res = new FakeResponse();
    res.destroyed = true;

    const { bus } = open({ res });

    expect(res.chunks).toEqual([]);
    expect(bus.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a throwing write ends the stream with a WARN — nothing escapes', () => {
    const { res, bus, conn } = open();
    res.failWrites = true;

    expect(() => bus.next({ topics: ['delegation'], origin: null })).not.toThrow();
    expect(() => jest.advanceTimersByTime(LIVE_HEARTBEAT_MS)).not.toThrow();

    expect(conn.isClosed).toBe(true);
    expect(res.writableEnded).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'live stream: write failed', userId: 'u-1', errorMessage: 'EPIPE' }),
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a response error event is handled (no unhandled error), the stream is disposed', () => {
    const { res, bus } = open();

    expect(() => res.emit('error', new Error('ECONNRESET'))).not.toThrow();

    expect(bus.observed).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ msg: 'live stream: response error' }));
  });

  it('close() is idempotent', () => {
    const { res, conn } = open();
    const end = jest.spyOn(res, 'end');

    conn.close('shutdown');
    conn.close('shutdown');
    res.disconnect();

    expect(end).toHaveBeenCalledTimes(1);
  });

  it('sseFrame builds `event:` + `data:` + blank line', () => {
    expect(sseFrame('ready', '{}')).toBe('event: ready\ndata: {}\n\n');
  });
});
