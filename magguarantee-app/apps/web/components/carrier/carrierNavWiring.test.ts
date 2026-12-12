// docs/14 §27.2 / §27.4 / §27.15.4 (docs/42 stage 4) — the wiring of the two
// carrier navs that the pure `carrierTabsConfig.test.ts` cannot see (no DOM in
// the web tests — the sources are read): one at a time by breakpoint, lucide
// icons and the refresh spinner, the phone bar's layers, «Więcej» as a
// disclosure over the project <Popover>, the keyboard hide.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
/** Comments out, whitespace squashed — a pin does not depend on wrapping. */
const flat = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\s+/g, ' ');

describe('<CarrierTabs> — the strip from md', () => {
  const src = flat('./CarrierTabs.tsx');

  it('hidden below md; sections, active rule and counts from useCarrierTabs', () => {
    expect(src).toContain(
      'className="hidden md:block sticky top-16 z-20 bg-card/90 backdrop-blur border-b border-border"',
    );
    expect(src).toContain('const { pathname, tabs, badges, labelOf, badgeAriaOf } = useCarrierTabs();');
    expect(src).toContain('const active = isCarrierTabActive(tab, pathname);');
    expect(src).not.toMatch(/emoji|isNew|isList|claims\/new/);
  });

  it('a lucide icon h-4 w-4; the spinner of the same size replaces it while refreshing (§14)', () => {
    expect(src).toContain('<RefreshCw className="h-4 w-4 shrink-0 animate-spin" aria-hidden />');
    expect(src).toContain('<Icon className="h-4 w-4 shrink-0" aria-hidden />');
    expect(src).toContain('onClick={active ? onActiveNavClick : undefined}');
  });

  it('the Porozumienie count: §12.3.1 pill, its words in the accessible name', () => {
    expect(src).toContain('aria-label={badgeAriaOf(tab)}');
    expect(src).toContain('<NavCountBadge badge={badge} className="ml-1" />');
    const badge = flat('./NavCountBadge.tsx');
    expect(badge).toContain(
      "'inline-flex items-center justify-center min-w-[18px] h-[18px] px-1', 'rounded-full text-[11px] font-bold text-white', badge.tone === 'danger' ? 'bg-danger' : 'bg-warning',",
    );
    expect(badge).toContain('aria-hidden');
  });
});

describe('<CarrierBottomNav> — the phone bar (§27.4)', () => {
  const src = flat('./CarrierBottomNav.tsx');

  it('fixed to the bottom below md, z-30, the safe area; as many equal items as there are', () => {
    expect(src).toContain(
      "'fixed inset-x-0 bottom-0 z-30 md:hidden border-t border-border bg-card/95 backdrop-blur', 'pb-[env(safe-area-inset-bottom)] motion-safe:transition-transform duration-200', keyboardOpen && 'translate-y-full',",
    );
    expect(src).toContain('<ul className="grid grid-flow-col auto-cols-fr">');
    expect(src).not.toContain('grid-cols-5');
    expect(src).toContain('aria-label={t(\'tabs.ariaLabel\')}');
  });

  it('the keyboard hides it from sight, the tab order and the accessibility tree', () => {
    expect(src).toContain('const keyboardOpen = useKeyboardOpen();');
    expect(src).toContain('aria-hidden={keyboardOpen || undefined} inert={keyboardOpen || undefined}');
  });

  it('items: 56 px links with aria-current, the active one brand with a top line', () => {
    expect(src).toContain("'relative flex w-full min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-semibold leading-tight");
    expect(src).toContain(
      "'text-brand before:absolute before:inset-x-3 before:top-0 before:h-0.5 before:rounded-full before:bg-brand'",
    );
    expect(src).toContain("aria-current={active ? 'page' : undefined}");
    expect(src).toContain('<Icon className="h-5 w-5 shrink-0" aria-hidden />');
    expect(src).toContain("const ITEM_BADGE = 'absolute top-1.5 left-1/2 ml-2';");
  });

  it('«Więcej»: a disclosure button over the project Popover, upward at the end', () => {
    expect(src).toContain("import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/Popover';");
    expect(src).toContain('aria-expanded={open} aria-controls={open ? listId : undefined}');
    expect(src).toContain('<ul id={listId}');
    expect(src).toContain('<PopoverContent align="end"');
    expect(src).toContain("moreCount ? t('nav.moreAriaCount', { count: moreCount.count }) : t('nav.moreAria')");
    expect(src).not.toMatch(/role="menu"|role="menuitem"/);
  });

  it('focus: the first link on open, the button on Escape / a pick; a route change closes', () => {
    expect(src).toContain('ref={index === 0 ? focusOnMount : undefined}');
    expect(src).toContain("else close(reason === 'escape');");
    expect(src).toContain('if (active) onActiveNavClick(e); close(true);');
    expect(src).toContain('useEffect(() => { setOpen(false); }, [pathname]);');
  });

  it('the shell mounts it after <main>', () => {
    const shell = flat('./CarrierShell.tsx');
    expect(shell.indexOf('<CarrierBottomNav />')).toBeGreaterThan(shell.indexOf('</main>'));
  });
});
