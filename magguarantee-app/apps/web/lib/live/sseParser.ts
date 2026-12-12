// Incremental parser of `text/event-stream` frames (docs/35 п. 10, the WHATWG
// «Server-sent events» interpretation rules). The live client reads the stream
// with `fetch`, not `EventSource`, so it parses the frames itself.
//
// Feed it DECODED text (`TextDecoder#decode(chunk, { stream: true })`) in
// whatever pieces the network delivers; it returns the messages completed by
// that piece. Handled per spec:
//   * a frame or a line split across chunks;
//   * `\n`, `\r\n` and a bare `\r` as line ends — including `\r` at the end of
//     one chunk and `\n` at the start of the next (one line end, not two);
//   * comment lines (`: ping`) — ignored;
//   * several `data:` lines in one frame — joined with `\n`;
//   * `field:value` and `field: value` (one leading space is dropped);
//   * a frame with no `data:` is not dispatched; `event` defaults to `message`;
//   * a leading BOM.
// `id:` and `retry:` are ignored: the stream has no replay (docs/35 п. 12) and
// the client owns its reconnect timing. A frame cut off by the end of the
// stream is never dispatched (the caller simply stops pushing).

export interface SseMessage {
  /** The `event:` name, `message` when the frame had none. */
  event: string;
  /** The `data:` lines joined with `\n`. */
  data: string;
}

export interface SseParser {
  /** Parses the next piece of decoded text; returns the messages it completed. */
  push(text: string): SseMessage[];
}

const BOM = 0xfeff;

export function createSseParser(): SseParser {
  /** Text after the last line end — an incomplete line. */
  let buffer = '';
  /** The previous piece ended with `\r`: a `\n` opening the next one belongs to it. */
  let pendingCr = false;
  let atStreamStart = true;
  let eventType = '';
  let data = '';
  let hasData = false;

  function dispatch(out: SseMessage[]): void {
    if (hasData) out.push({ event: eventType || 'message', data });
    eventType = '';
    data = '';
    hasData = false;
  }

  function processLine(line: string, out: SseMessage[]): void {
    if (line === '') {
      dispatch(out);
      return;
    }
    if (line.charCodeAt(0) === 0x3a /* ':' */) return; // comment
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.charCodeAt(0) === 0x20 /* ' ' */) value = value.slice(1);
    if (field === 'event') {
      eventType = value;
    } else if (field === 'data') {
      data = hasData ? `${data}\n${value}` : value;
      hasData = true;
    }
    // `id`, `retry` and unknown fields: ignored (see the header).
  }

  return {
    push(text: string): SseMessage[] {
      const out: SseMessage[] = [];
      if (text.length === 0) return out;
      let piece = text;
      if (atStreamStart) {
        atStreamStart = false;
        if (piece.charCodeAt(0) === BOM) piece = piece.slice(1);
      }
      if (pendingCr) {
        pendingCr = false;
        if (piece.charCodeAt(0) === 0x0a /* '\n' */) piece = piece.slice(1);
      }
      buffer += piece;

      let lineStart = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer.charCodeAt(i);
        if (ch !== 0x0a && ch !== 0x0d) continue;
        processLine(buffer.slice(lineStart, i), out);
        if (ch === 0x0d) {
          if (i + 1 < buffer.length) {
            if (buffer.charCodeAt(i + 1) === 0x0a) i += 1;
          } else {
            pendingCr = true;
          }
        }
        lineStart = i + 1;
      }
      buffer = buffer.slice(lineStart);
      return out;
    },
  };
}
