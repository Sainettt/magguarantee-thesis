// docs/35 stage 3 — the SSE frame parser behind the live client.

import { describe, expect, it } from 'vitest';

import { createSseParser, type SseMessage } from './sseParser';

/** Feeds the pieces one by one and collects every message. */
function parse(...pieces: string[]): SseMessage[] {
  const parser = createSseParser();
  return pieces.flatMap((p) => parser.push(p));
}

const READY = 'event: ready\ndata: {}\n\n';
const INVALIDATE = 'event: invalidate\ndata: {"topics":["delegation"],"origin":null}\n\n';

describe('createSseParser', () => {
  it('parses the stream frames of docs/13 §Live updates', () => {
    expect(parse(`${READY}${INVALIDATE}: ping\n\n`)).toEqual([
      { event: 'ready', data: '{}' },
      { event: 'invalidate', data: '{"topics":["delegation"],"origin":null}' },
    ]);
  });

  it('assembles a frame split across chunks at every position', () => {
    const text = `${READY}${INVALIDATE}`;
    const expected = parse(text);
    for (let cut = 1; cut < text.length; cut += 1) {
      expect(parse(text.slice(0, cut), text.slice(cut))).toEqual(expected);
    }
  });

  it('survives one character per chunk', () => {
    expect(parse(...`${READY}${INVALIDATE}`.split(''))).toHaveLength(2);
  });

  it('accepts CRLF line ends, also with CR and LF in different chunks', () => {
    const crlf = `${READY}${INVALIDATE}`.replace(/\n/g, '\r\n');
    const expected = [
      { event: 'ready', data: '{}' },
      { event: 'invalidate', data: '{"topics":["delegation"],"origin":null}' },
    ];
    expect(parse(crlf)).toEqual(expected);
    for (let cut = 1; cut < crlf.length; cut += 1) {
      expect(parse(crlf.slice(0, cut), crlf.slice(cut))).toEqual(expected);
    }
  });

  it('accepts a bare CR as a line end', () => {
    expect(parse('event: ready\rdata: {}\r\r')).toEqual([{ event: 'ready', data: '{}' }]);
  });

  it('does not count an empty chunk between CR and LF as a line', () => {
    expect(parse('event: ready\r', '', '\ndata: {}\r', '\n\r\n')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
  });

  it('ignores comment lines, alone or inside a frame', () => {
    expect(parse(': ping\n\n')).toEqual([]);
    expect(parse(': hello\nevent: ready\n: mid\ndata: {}\n\n')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
  });

  it('joins several data lines with a newline', () => {
    expect(parse('event: x\ndata: a\ndata:b\ndata\n\n')).toEqual([
      { event: 'x', data: 'a\nb\n' },
    ]);
  });

  it('drops exactly one leading space of a value', () => {
    expect(parse('data:  two\n\n')).toEqual([{ event: 'message', data: ' two' }]);
  });

  it('defaults the event name to `message` and resets it after each frame', () => {
    expect(parse('event: ready\ndata: 1\n\ndata: 2\n\n')).toEqual([
      { event: 'ready', data: '1' },
      { event: 'message', data: '2' },
    ]);
  });

  it('does not dispatch a frame without data', () => {
    expect(parse('event: ready\n\n')).toEqual([]);
    // …and its event name does not leak into the next frame.
    expect(parse('event: ready\n\ndata: x\n\n')).toEqual([{ event: 'message', data: 'x' }]);
  });

  it('ignores id, retry and unknown fields', () => {
    expect(parse('id: 7\nretry: 10\nfoo: bar\nevent: ready\ndata: {}\n\n')).toEqual([
      { event: 'ready', data: '{}' },
    ]);
  });

  it('passes unknown event names through (the client ignores them)', () => {
    expect(parse('event: future\ndata: {}\n\n')).toEqual([{ event: 'future', data: '{}' }]);
  });

  it('holds back a frame until its blank line arrives', () => {
    const parser = createSseParser();
    expect(parser.push('event: ready\ndata: {}\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ event: 'ready', data: '{}' }]);
  });

  it('strips a leading BOM only at the start of the stream', () => {
    expect(parse('﻿event: ready\ndata: {}\n\n')).toEqual([{ event: 'ready', data: '{}' }]);
    expect(parse('﻿', 'data: x\n\n')).toEqual([{ event: 'message', data: 'x' }]);
  });
});
