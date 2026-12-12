// docs/14 §27.3 (docs/42 stage 4) — one width for the carrier portal: every
// page under `app/(carrier)` that renders anything renders <CarrierPage> and
// keeps no outer `mx-auto max-w-*` of its own; the two shared bodies it wraps
// (<CarrierFleetPanel>, <KmBoardScreen>) do not frame themselves there; the
// shell pads `<main>` for the phone bar. No DOM in the web tests — the
// sources are read.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** Comments out — a note may mention anything. */
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const code = (path: string) => strip(readFileSync(here(path), 'utf8'));

const CARRIER_APP = here('../../app/(carrier)/');

function pagesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name === 'page.tsx') out.push(path);
    }
  };
  walk(dir);
  return out.sort();
}

const pages = pagesUnder(CARRIER_APP).map((abs) => ({
  path: relative(CARRIER_APP, abs).split(sep).join('/'),
  src: strip(readFileSync(abs, 'utf8')),
}));
/** A page that renders markup (not a bare `redirect(…)`). */
const renders = (src: string) => /return\s*\(?\s*</.test(src);
/** A class string with both `mx-auto` and a `max-w-*` — an outer page frame. */
const OWN_FRAME = /\bmx-auto\b[^"'`]*\bmax-w-|\bmax-w-[^"'`]*\bmx-auto\b/;

describe('the carrier portal frame (§27.3)', () => {
  it('<CarrierPage>: 2xl, the gutters of the tabs, py-6 → md:py-8; no hooks', () => {
    const src = code('./CarrierPage.tsx');
    expect(src).toContain(
      "'mx-auto w-full max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 py-6 md:py-8'",
    );
    expect(src).not.toMatch(/'use client'|\buse[A-Z]\w*\(/);
  });

  it('the bare redirects are exactly the old fleet sub-routes (`/carrier` is «Start» since stage 5)', () => {
    expect(pages.filter((p) => !renders(p.src)).map((p) => p.path)).toEqual([
      'carrier/fleet/drivers/page.tsx',
      'carrier/fleet/trailers/page.tsx',
      'carrier/fleet/vehicles/page.tsx',
    ]);
  });

  it('every other page renders <CarrierPage> and has no outer frame of its own', () => {
    const rendering = pages.filter((p) => renders(p.src));
    expect(rendering.length).toBeGreaterThanOrEqual(10);
    expect(rendering.map((p) => p.path)).toContain('carrier/company/page.tsx');
    for (const page of rendering) {
      expect(page.src, page.path).toContain("from '@/components/carrier/CarrierPage'");
      expect(page.src, page.path).toMatch(/<CarrierPage[\s>]/);
      expect(page.src, page.path).not.toMatch(OWN_FRAME);
    }
  });

  it('the narrow columns are pressed left (no mx-auto): reading 5xl, form 3xl', () => {
    const page = (path: string) => pages.find((p) => p.path === path)?.src ?? '';
    expect(page('carrier/claims/page.tsx')).toContain('<div className="max-w-5xl">');
    expect(page('carrier/porozumienie/page.tsx')).toContain('<div className="max-w-5xl space-y-10">');
    expect(page('carrier/delegations/new/page.tsx')).toContain('<div className="max-w-3xl">');
    // The claim detail: each of its four returns.
    expect(page('carrier/claims/[nrZgl]/page.tsx').match(/<CarrierPage>\s*<div className="max-w-5xl">/g)).toHaveLength(4);
    expect(page('carrier/dokumenty/page.tsx')).toContain('<CarrierPage className="space-y-6">');
    // «Start» is full width (§27.3): the frame only, no column.
    const start = page('carrier/page.tsx');
    expect(start).toMatch(/<CarrierPage>\s*<CarrierStart \/>/);
    expect(start).not.toMatch(/max-w-/);
    // «Moja firma» (stage 7) — the reading column, its `h1` first, for the
    // carrier and for the admin preview alike.
    const company = page('carrier/company/page.tsx');
    expect(company).toMatch(/<CarrierPage>\s*<div className="max-w-5xl">\s*<h1 /);
    expect(company.match(/<CarrierPage>/g)).toHaveLength(1);
    expect(company).toContain('<MyCompanyView />');
    expect(company).toContain('<CarrierPreviewNotice />');
  });

  it('the shared bodies: the fleet panel has no frame; «Przebieg» opts out of the board frame', () => {
    expect(code('./CarrierFleetPanel.tsx')).not.toMatch(OWN_FRAME);
    const km = pages.find((p) => p.path === 'carrier/km/page.tsx')?.src ?? '';
    expect(km).toContain('framed={false}');
    expect(km).toMatch(/<CarrierPage>\s*<KmBoardScreen/);
    // The other five boards keep theirs — the default is the old frame.
    const board = code('../km/KmBoardScreen.tsx');
    expect(board).toContain('framed = true,');
    expect(board).toContain(
      "framed ? 'mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 py-8' : undefined",
    );
    expect(code('./CarrierShell.tsx')).toContain(
      '<main className="flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">',
    );
  });
});
