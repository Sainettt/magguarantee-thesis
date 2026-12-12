// docs/31 §6.2 / §8 stage 11 (2026-11-05) — tripwire: the web no longer READS
// or SENDS `Vehicle.gpsMobilePhone` (the column was dropped by the stage-12
// contract migration; the api answers 400 if it is sent). Every GPS
// number comes from `vehicle.gpsDevice` and goes out as `gpsDeviceNumber`.
// Comments may still name the field (history); code may not.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOTS = ['app', 'components', 'lib'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** Drops block and line comments (good enough for a token search). */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

describe('web does not use `gpsMobilePhone` (docs/31 stage 11)', () => {
  const files = ROOTS.flatMap((r) => walk(join(WEB_ROOT, r)));

  it('walks the sources', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('no source file references it outside comments', () => {
    const offenders = files
      .filter((f) => code(readFileSync(f, 'utf8')).includes('gpsMobilePhone'))
      .map((f) => relative(WEB_ROOT, f));
    expect(offenders).toEqual([]);
  });
});
