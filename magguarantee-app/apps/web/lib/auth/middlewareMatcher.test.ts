// docs/35 stage 6 — the middleware matcher. `/sw.js` (the Web Push service
// worker) must bypass the auth gate: a redirect on the script fetch breaks SW
// updates, and a background update check with an expired access token would
// make the middleware refresh the session with no tab open. Pages, the
// role panels and the login flow still go through it.
//
// Two checks: Next's own matcher compiler (`unstable_doesMiddlewareMatch`)
// against the exported `config`, and the source text — Next reads the matcher
// statically at build time, so a non-literal value would be ignored there even
// if the import above still worked.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';

import { config } from '../../middleware';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function matches(path: string): boolean {
  return unstable_doesMiddlewareMatch({ config, url: `http://localhost:3000${path}` });
}

describe('middleware matcher', () => {
  it('skips the service worker script', () => {
    expect(matches('/sw.js')).toBe(false);
  });

  it.each([
    '/',
    '/login',
    '/login/verify',
    '/eksport/delegations',
    '/eksport/delegations?open=33333333-3333-4333-8333-333333333333',
    '/weryfikator/km',
    '/carrier/claims',
    '/employee',
  ])('runs on page %s', (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each(['/sw.json', '/sw.jsx', '/sw.js/extra', '/eksport/sw.js', '/swajs'])(
    'only the exact /sw.js is skipped — %s still runs',
    (path) => {
      expect(matches(path)).toBe(true);
    },
  );

  it.each(['/_next/static/chunks/main.js', '/_next/image', '/favicon.ico', '/logo.png'])(
    'still skips %s',
    (path) => {
      expect(matches(path)).toBe(false);
    },
  );

  it('the matcher is a string literal in middleware.ts (read statically by Next)', () => {
    const source = readFileSync(resolve(WEB_ROOT, 'middleware.ts'), 'utf8');
    const literal = /matcher:\s*\[\s*'([^']+)'\s*\]/.exec(source)?.[1];
    expect(literal).toBeDefined();
    // The file's escaped `\\.` is `\.` at run time.
    expect(literal?.replace(/\\\\/g, '\\')).toBe(config.matcher[0]);
    expect(literal).toContain('sw\\\\.js$');
  });
});
