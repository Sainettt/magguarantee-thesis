// What of a subscription may reach a log line or the DB (docs/35 decisions 34, 36).

import { endpointHost, sanitizeUserAgent } from './push-endpoint';

describe('endpointHost', () => {
  it('is the host only — no path, no token', () => {
    expect(endpointHost('https://fcm.googleapis.com/fcm/send/cXk1:APA91bH-secret')).toBe('fcm.googleapis.com');
    expect(endpointHost('https://wns2-par02p.notify.windows.com/w/?token=BQYAAA%2bsecret')).toBe(
      'wns2-par02p.notify.windows.com',
    );
  });

  it('an unparseable value becomes a marker, never the value itself', () => {
    expect(endpointHost('not a url secret-ish')).toBe('invalid');
  });
});

describe('sanitizeUserAgent', () => {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

  it('keeps a normal User-Agent as is', () => {
    expect(sanitizeUserAgent(UA)).toBe(UA);
  });

  it('absent, not a string, blank → null', () => {
    expect(sanitizeUserAgent(undefined)).toBeNull();
    expect(sanitizeUserAgent(['a', 'b'])).toBeNull();
    expect(sanitizeUserAgent('   ')).toBeNull();
    expect(sanitizeUserAgent('\u0000\u0007')).toBeNull();
  });

  it('strips C0 / DEL / C1 control characters (a header byte 0x85 arrives as U+0085)', () => {
    expect(sanitizeUserAgent('Mozilla\u0000/5.0\r\n\tX\u007f\u0085Y')).toBe('Mozilla/5.0XY');
  });

  it('cuts to 512 code points (the DB CHECK), never splitting a surrogate pair', () => {
    expect(sanitizeUserAgent('a'.repeat(600))).toHaveLength(512);
    const emoji = '😀'.repeat(600);
    const out = sanitizeUserAgent(emoji) ?? '';
    expect(Array.from(out)).toHaveLength(512);
    expect(out).toBe('😀'.repeat(512));
  });

  it('exactly 512 code points pass untouched', () => {
    expect(sanitizeUserAgent('b'.repeat(512))).toBe('b'.repeat(512));
  });
});
