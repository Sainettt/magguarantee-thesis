// What of a subscription may leave the push module (docs/35 decision 36).
//
// The endpoint URL is a credential — together with the keys it lets anyone
// push to that browser — so logs carry its HOST only («which push service»).
// The User-Agent comes from the request header, never the body (decision 34).

import { PUSH_USER_AGENT_MAX } from './push.constants';

/** Host of an endpoint for a log line; `invalid` when it does not parse (never the raw value). */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    // Not swallowed: stored endpoints passed the shared Zod allowlist, so this
    // branch is unreachable; the caller logs the marker instead of the value.
    return 'invalid';
  }
}

// C0 controls, DEL and C1 controls. Node decodes header bytes as latin1, so a
// raw byte 0x80–0x9F arrives as U+0080–U+009F.
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;

/**
 * The `User-Agent` to store: control characters stripped, trimmed, cut to
 * {@link PUSH_USER_AGENT_MAX} code points (the DB CHECK counts characters).
 * Absent, not a string or blank → `null`.
 */
export function sanitizeUserAgent(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(CONTROL_CHARS_RE, '').trim();
  if (cleaned === '') return null;
  const codePoints = Array.from(cleaned);
  return codePoints.length > PUSH_USER_AGENT_MAX
    ? codePoints.slice(0, PUSH_USER_AGENT_MAX).join('').trimEnd()
    : cleaned;
}
