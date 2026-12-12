// docs/14 §27.3 (docs/42 stage 4) — the shared <Header> gets a `width`: the
// default is the internal header byte for byte (`max-w-7xl`), `wide` is the
// carrier portal's one width — and only <CarrierShell> asks for it.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { HEADER_CONTAINER_CLASS } from './headerWidth';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out — a note may mention anything. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

describe('Header width', () => {
  it('default — the internal header, unchanged', () => {
    expect(HEADER_CONTAINER_CLASS.default).toBe(
      'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4',
    );
  });

  it('wide — the carrier portal: 2xl and the gutters of its tabs and pages', () => {
    expect(HEADER_CONTAINER_CLASS.wide).toBe(
      'mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 h-16 flex items-center justify-between gap-4',
    );
  });

  it('Header.tsx: `default` unless asked, the class from the map', () => {
    const src = code('./Header.tsx');
    expect(src).toContain("export function Header({ leftSlot, width = 'default' }: HeaderProps = {}) {");
    expect(src).toContain('<div className={HEADER_CONTAINER_CLASS[width]}>');
    expect(src).not.toContain('max-w-7xl');
  });

  it('only the carrier shell is wide; RoleShell and EmployeeShell pass no width', () => {
    expect(code('../carrier/CarrierShell.tsx')).toContain('<Header width="wide" />');
    expect(code('./RoleShell.tsx')).toContain('<Header />');
    for (const shell of ['./RoleShell.tsx', './EmployeeShell.tsx']) {
      expect(code(shell)).not.toMatch(/<Header\b[^>]*\bwidth=/);
    }
  });
});
