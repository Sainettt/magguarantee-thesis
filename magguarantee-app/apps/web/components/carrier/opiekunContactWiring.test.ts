// docs/14 §27.13 (docs/42 stage 7, decision Y6) — «Skontaktuj się z
// opiekunem» is the carrier's REAL opiekun everywhere in the portal:
// <ContactOpiekunLink> under each block whose text ends with it, never the
// shared `opiekun@example.com` box; none in toasts, hints under a field,
// picker lines or badge titles. The shared components take it only as an
// OPT-IN prop, so the internal screens render exactly as before. No DOM in
// the web tests — the sources are read.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** Comments out — a note may mention anything. */
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const code = (path: string) => strip(readFileSync(here(path), 'utf8'));

function sourcesUnder(dir: string): { path: string; src: string }[] {
  const out: { path: string; src: string }[] = [];
  const walk = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.ts$/.test(name)) {
        out.push({ path, src: strip(readFileSync(path, 'utf8')) });
      }
    }
  };
  walk(dir);
  return out;
}

const LINK = '<ContactOpiekunLink';
const count = (src: string, needle: string) => src.split(needle).length - 1;

describe('no shared opiekun box in the portal (Y6)', () => {
  it('no `opiekun@example.com` in app/(carrier), components/carrier, the guarantee / delegation notices', () => {
    const files = [
      ...sourcesUnder(here('../../app/(carrier)/')),
      ...sourcesUnder(here('./')),
      ...sourcesUnder(here('../guarantee/')),
      ...sourcesUnder(here('../delegations/')),
    ];
    expect(files.length).toBeGreaterThan(20);
    for (const { path, src } of files) {
      expect(src, path).not.toContain('opiekun@example.com');
    }
  });
});

describe('<ContactOpiekunLink> placements (§27.13)', () => {
  it('Flota: the header and the three empty states — not the «no match for the filter» one', () => {
    const src = code('./CarrierFleetPanel.tsx');
    expect(count(src, LINK)).toBe(4);
    expect(src).not.toMatch(/mailto:/);
    expect(src).not.toContain("t('contactOpiekunSubject')");
  });

  it('new trip: readiness, «czekają na przypisanie», «nie masz dostępnych» — next to «Wróć do listy»', () => {
    const src = code('../../app/(carrier)/carrier/delegations/new/page.tsx');
    expect(count(src, LINK)).toBe(3);
    for (const screen of ['tBlocked', 'tAwaiting', 'tUnavailable']) {
      const at = src.indexOf(`title={${screen}('title')}`);
      expect(at, screen).toBeGreaterThan(-1);
      const block = src.slice(at, at + 900);
      expect(block, screen).toContain(LINK);
      expect(block.indexOf(LINK), screen).toBeLessThan(block.indexOf("t('backToList')"));
    }
  });

  it('new claim: the gate screen, only for the codes that send to the opiekun', () => {
    const src = code('../../app/(carrier)/carrier/claims/new/page.tsx');
    expect(src).toContain('action={blockSendsToOpiekun(blockCode) ? <ContactOpiekunLink /> : undefined}');
    expect(count(src, LINK)).toBe(1);
  });

  it('reklamacja «braki danych»', () => {
    const src = code('./ReklamacjaSheet.tsx');
    expect(count(src, LINK)).toBe(1);
    const at = src.indexOf("title={t('dataIncomplete.title')}");
    expect(src.slice(at, at + 300)).toContain('action={<ContactOpiekunLink />}');
  });

  it('«Załadowany» — cannot cancel', () => {
    const src = code('../guarantee/LateDelegationDialog.tsx');
    expect(count(src, LINK)).toBe(1);
    const at = src.indexOf("{t('loaded')}");
    expect(src.slice(at, at + 120)).toContain(LINK);
  });

  it('`allDisabledBody`: the claim page and the live preview pass the opt-in slot', () => {
    for (const path of [
      '../../app/(carrier)/carrier/claims/[nrZgl]/page.tsx',
      './LivePreviewPanel.tsx',
    ]) {
      expect(code(path), path).toMatch(/<BreakdownTable[^>]*allDisabledAction=\{<ContactOpiekunLink \/>\}/);
    }
  });

  it('auto-cancelled trip: the carrier «Wyjazdy» card passes the opt-in slot', () => {
    expect(code('../../app/(carrier)/carrier/delegations/page.tsx')).toMatch(
      /<DelegationDetailModal[^>]*carrierContact=\{<ContactOpiekunLink \/>\}/,
    );
  });
});

describe('internal screens unchanged — the shared slots are opt-in', () => {
  it('BreakdownTable: the slot is the empty state action, undefined unless passed', () => {
    const src = code('./BreakdownTable.tsx');
    expect(src).toContain('allDisabledAction?: ReactNode;');
    expect(src).toContain('action={allDisabledAction}');
    expect(src).not.toContain(LINK);
  });

  it('ClaimModal passes no slot', () => {
    const src = code('../claims/ClaimModal.tsx');
    expect(src).not.toContain('allDisabledAction');
    expect(src).not.toContain('ContactOpiekunLink');
  });

  it('DelegationGuaranteeNotice: the slot only under the carrier note', () => {
    const src = code('../delegations/DelegationGuaranteeNotice.tsx');
    expect(src).toContain("after={hint === 'carrier' ? carrierContact : undefined}");
    expect(src).not.toContain(LINK);
    expect(code('../delegations/DelegationDetailModal.tsx')).not.toContain(LINK);
  });

  it('no internal caller of DelegationDetailModal passes `carrierContact`', () => {
    const files = [
      ...sourcesUnder(here('../../app/')),
      ...sourcesUnder(here('../')),
    ].filter(({ src }) => src.includes('<DelegationDetailModal'));
    const passing = files
      .filter(({ src }) => src.includes('carrierContact='))
      .map(({ path }) => path.split(/[\\/]/).slice(-4).join('/'));
    expect(passing).toEqual(['(carrier)/carrier/delegations/page.tsx']);
  });
});

describe('no link where §27.13 says no', () => {
  it('toasts, hints under the pickers, badges and the awaiting text stay text', () => {
    for (const path of [
      '../fleet/RecordUnavailableBadge.tsx',
      '../ui/SearchSelect.tsx',
      '../ui/FileUpload.tsx',
      '../documents/DocumentUploadFooter.tsx',
    ]) {
      expect(code(path), path).not.toContain(LINK);
    }
    const newTrip = code('../../app/(carrier)/carrier/delegations/new/page.tsx');
    for (const hint of ["tForm('someAwaitingHint')", "tForm('noGpsHint')", "tVehicles('awaitingAssignmentMessage')"]) {
      const at = newTrip.indexOf(hint);
      if (at === -1) continue;
      expect(newTrip.slice(Math.max(0, at - 200), at + 200), hint).not.toContain(LINK);
    }
  });
});
