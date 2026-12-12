// docs/14 §19.10.1 / §19.11.8 — the texts, hit-area recipe and handlers of
// <PendingDataBadge> and the marker <PendingCount>, over the real bundles.
//
// No DOM in the web tests (vitest.config.ts), so the components themselves are
// not rendered: their logic lives in `pendingDataBadgeModel.ts`, and the last
// block pins against the sources that the static face is still the plain
// <Badge> and the button face wires the model.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import {
  PENDING_BADGE_BUTTON_CLASS,
  PENDING_BADGE_CONTEXT_CLASS,
  PENDING_PREVIEW_CLASS,
  isPendingRowBadge,
  pendingBadgeButtonHandlers,
  pendingBadgeText,
  pendingCountLabel,
  pendingPreviewTexts,
  type PendingTranslate,
} from './pendingDataBadgeModel';

function load(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

function translator(locale: 'pl' | 'en'): PendingTranslate {
  return createTranslator({
    locale,
    messages: load(locale),
    onError: (error) => {
      throw error;
    },
  }) as PendingTranslate;
}

const pl = translator('pl');
const en = translator('en');

describe('static face (no onSelect) — unchanged from §19.10.1', () => {
  it('bare badge: no title, no aria-label (the visible text names it)', () => {
    expect(pendingBadgeText(pl, {})).toEqual({ title: undefined, ariaLabel: undefined });
  });

  it('row badge: title = aria-label = «Do uzupełnienia: {list}»', () => {
    const text = pendingBadgeText(pl, { entity: 'driver', pendingFields: ['phone', 'languages'] });
    expect(text).toEqual({
      title: 'Do uzupełnienia: Telefon, Języki komunikacji',
      ariaLabel: 'Do uzupełnienia: Telefon, Języki komunikacji',
    });
  });

  it('carrier row: own marks + fleet joined by « · »', () => {
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: ['nip'],
      pendingFleet: { vehicles: 2, trailers: 0, drivers: 1 },
    });
    expect(text?.title).toBe('Do uzupełnienia: NIP / Tax ID · Flota: 2 ciągn., 0 nacz., 1 kier.');
    expect(text?.ariaLabel).toBe(text?.title);
  });

  it('carrier row with fleet marks only: «Do uzupełnienia · Flota: …» (§19.10.8 W5)', () => {
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: [],
      pendingFleet: { vehicles: 0, trailers: 1, drivers: 0 },
    });
    expect(text?.title).toBe('Do uzupełnienia · Flota: 0 ciągn., 1 nacz., 0 kier.');
  });

  it('a row with nothing to complete renders nothing (also unknown keys only)', () => {
    expect(pendingBadgeText(pl, { entity: 'vehicle', pendingFields: [] })).toBeNull();
    expect(pendingBadgeText(pl, { entity: 'vehicle', pendingFields: null })).toBeNull();
    expect(pendingBadgeText(pl, { entity: 'vehicle', pendingFields: ['junk'] })).toBeNull();
    expect(
      pendingBadgeText(pl, {
        entity: 'carrier',
        pendingFields: [],
        pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
      }),
    ).toBeNull();
    // The button face hides the same way.
    expect(pendingBadgeText(pl, { entity: 'trailer', pendingFields: [], interactive: true })).toBeNull();
  });

  it('a bare badge stays bare even with fieldLabel / action (they only name the button)', () => {
    expect(pendingBadgeText(pl, { fieldLabel: 'Telefon', action: 'openFleet' })).toEqual({
      title: undefined,
      ariaLabel: undefined,
    });
  });

  it('row vs bare is decided by entity / pendingFleet', () => {
    expect(isPendingRowBadge({})).toBe(false);
    expect(isPendingRowBadge({ entity: 'driver' })).toBe(true);
    expect(isPendingRowBadge({ pendingFleet: null })).toBe(true);
  });
});

describe('button face — accessible names start with the visible text (§19.11.8)', () => {
  it('bare: «Do uzupełnienia — uzupełnij: {field}», no title', () => {
    expect(pendingBadgeText(pl, { interactive: true, fieldLabel: 'Telefon' })).toEqual({
      title: undefined,
      ariaLabel: 'Do uzupełnienia — uzupełnij: Telefon',
    });
    expect(pendingBadgeText(en, { interactive: true, fieldLabel: 'Phone' })?.ariaLabel).toBe(
      'To complete — fill in: Phone',
    );
  });

  it('bare without fieldLabel: no aria-label, the visible text still names it', () => {
    expect(pendingBadgeText(pl, { interactive: true })?.ariaLabel).toBeUndefined();
    expect(pendingBadgeText(pl, { interactive: true, fieldLabel: '' })?.ariaLabel).toBeUndefined();
  });

  it('row: «Do uzupełnienia: {list} — uzupełnij dane», title as on the static face', () => {
    const text = pendingBadgeText(pl, {
      entity: 'vehicle',
      pendingFields: ['type', 'rateDe'],
      interactive: true,
    });
    expect(text).toEqual({
      title: 'Do uzupełnienia: Typ, Stawka DE',
      ariaLabel: 'Do uzupełnienia: Typ, Stawka DE — uzupełnij dane',
    });
    expect(
      pendingBadgeText(en, { entity: 'vehicle', pendingFields: ['type'], interactive: true })?.ariaLabel,
    ).toBe('To complete: Type — fill in the data');
  });

  it('carrier row, case 1 (own marks, fill): names its own fields; the fleet stays in title', () => {
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: ['phone'],
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
      interactive: true,
    });
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Telefon — uzupełnij dane');
    expect(text?.title).toBe('Do uzupełnienia: Telefon · Flota: 1 ciągn., 0 nacz., 0 kier.');
  });

  it('carrier row, case 2 (openFleet): «Do uzupełnienia: {fleet} — pokaż flotę»', () => {
    const fleet = { vehicles: 0, trailers: 2, drivers: 1 };
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: [],
      pendingFleet: fleet,
      interactive: true,
      action: 'openFleet',
    });
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Flota: 0 ciągn., 2 nacz., 1 kier. — pokaż flotę');
    expect(text?.title).toBe('Do uzupełnienia · Flota: 0 ciągn., 2 nacz., 1 kier.');
    expect(
      pendingBadgeText(en, {
        entity: 'carrier',
        pendingFields: [],
        pendingFleet: fleet,
        interactive: true,
        action: 'openFleet',
      })?.ariaLabel,
    ).toBe('To complete: Fleet: 0 veh., 2 trl., 1 drv. — show the fleet');
  });

  it('a fleet-only row a host still opens with `fill` names the fleet, not an empty list', () => {
    const text = pendingBadgeText(pl, {
      entity: 'carrier',
      pendingFields: [],
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
      interactive: true,
    });
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Flota: 1 ciągn., 0 nacz., 0 kier. — uzupełnij dane');
  });

  it.each([pl, en])('every name begins with the visible badge text', (t) => {
    const visible = t('pendingData.badge');
    const names = [
      pendingBadgeText(t, { interactive: true, fieldLabel: 'X' }),
      pendingBadgeText(t, { entity: 'driver', pendingFields: ['phone'], interactive: true }),
      pendingBadgeText(t, {
        entity: 'carrier',
        pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
        interactive: true,
        action: 'openFleet',
      }),
    ].map((x) => x?.ariaLabel);
    for (const name of names) expect(name?.startsWith(visible)).toBe(true);
  });

  it('rowHint (for row names, stages 4 / 8) renders in both bundles', () => {
    expect(pl('pendingData.rowHint')).toBe(', do uzupełnienia');
    expect(en('pendingData.rowHint')).toBe(', to complete');
  });
});

describe('button face — sizing per context (§19.11.6 A, §19.11.8)', () => {
  it('card: h-7 and 44 px on mobile', () => {
    expect(PENDING_BADGE_CONTEXT_CLASS.card.split(' ')).toEqual(['h-7', 'max-sm:min-h-11']);
  });

  it('tableRow: the pill keeps its height, an invisible ≥44 px extension, no min-h', () => {
    const cls = PENDING_BADGE_CONTEXT_CLASS.tableRow.split(' ');
    expect(cls).toEqual(
      expect.arrayContaining([
        'relative',
        'h-auto',
        'after:absolute',
        'after:-inset-x-1',
        'after:-inset-y-3',
        "after:content-['']",
      ]),
    );
    expect(cls.some((c) => c.includes('min-h'))).toBe(false);
    expect(cls).not.toContain('h-7');
  });

  it('the chip-button recipe of §19.9.4', () => {
    expect(PENDING_BADGE_BUTTON_CLASS.split(' ')).toEqual(
      expect.arrayContaining([
        'cursor-pointer',
        'transition-colors',
        'hover:bg-warning/20',
        'focus-visible:outline-none',
        'focus-visible:ring-[3px]',
        'focus-visible:ring-brand/25',
      ]),
    );
  });
});

describe('button face — handlers', () => {
  class FakeEvent {
    propagationStopped = false;
    defaultPrevented = false;
    constructor(readonly key?: string) {}
    stopPropagation(): void {
      this.propagationStopped = true;
    }
    preventDefault(): void {
      this.defaultPrevented = true;
    }
  }

  it('click: calls onSelect once and stops the row', () => {
    const onSelect = vi.fn();
    const e = new FakeEvent();
    pendingBadgeButtonHandlers(onSelect).onClick(e);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(e.propagationStopped).toBe(true);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each(['Enter', ' '])('%j keydown: stops the row, leaves the click to the browser', (key) => {
    const onSelect = vi.fn();
    const e = new FakeEvent(key);
    pendingBadgeButtonHandlers(onSelect).onKeyDown(e);
    expect(e.propagationStopped).toBe(true);
    expect(e.defaultPrevented).toBe(false);
    // The browser's click (not the keydown) calls onSelect — no double call.
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('a DataTable row around it: click / Enter / Space open the form, never the row', () => {
    const onSelect = vi.fn();
    const onRowClick = vi.fn();
    const badge = pendingBadgeButtonHandlers(onSelect);
    // DataTable's <tr> handlers, reached only if the badge lets the event bubble.
    const rowKeyDown = (e: FakeEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onRowClick();
      }
    };
    const clickBadge = () => {
      const e = new FakeEvent();
      badge.onClick(e);
      if (!e.propagationStopped) onRowClick();
    };
    const pressBadge = (key: string) => {
      const e = new FakeEvent(key);
      badge.onKeyDown(e);
      if (!e.propagationStopped) rowKeyDown(e);
      if (!e.defaultPrevented) clickBadge(); // a <button>'s native activation
    };

    clickBadge();
    pressBadge('Enter');
    pressBadge(' ');
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

describe('<PendingCount> label', () => {
  it('0 (and below / NaN) renders nothing', () => {
    expect(pendingCountLabel(pl, 0)).toBeNull();
    expect(pendingCountLabel(pl, -1)).toBeNull();
    expect(pendingCountLabel(pl, Number.NaN)).toBeNull();
  });

  it('n > 0: «{count} do uzupełnienia» / "{count} to complete"', () => {
    expect(pendingCountLabel(pl, 3)).toBe('3 do uzupełnienia');
    expect(pendingCountLabel(en, 1)).toBe('1 to complete');
  });
});

// The components cannot be rendered here — pin their wiring.
describe('sources', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

  it('PendingDataBadge: static face is the plain warning <Badge> with title = aria-label', () => {
    const src = read('./PendingDataBadge.tsx');
    expect(src).toMatch(
      /<Badge\s+id=\{id\}\s+variant="warning"\s+title=\{text\.title\}\s+aria-label=\{text\.ariaLabel\}\s+className=\{cn\(PILL, className\)\}\s*>\s*<PencilLine size=\{11\} aria-hidden \/>\s*\{t\('pendingData\.badge'\)\}\s*<\/Badge>/,
    );
    expect(src).toContain(
      "const PILL = 'gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide';",
    );
    expect(src).toContain('interactive: onSelect !== undefined');
  });

  it('PendingDataBadge: the button face is a type="button" wired to the model handlers', () => {
    const src = read('./PendingDataBadge.tsx');
    expect(src).toMatch(/<button\s+id=\{id\}\s+type="button"/);
    expect(src).toContain('{...pendingBadgeButtonHandlers(onSelect)}');
    expect(src).toContain('PENDING_BADGE_CONTEXT_CLASS[context]');
    expect(src).toMatch(/<ChevronRight size=\{12\} aria-hidden \/>\s*<\/button>/);
  });

  it('PendingCount: PencilLine before the number, label from the model', () => {
    const src = read('./PendingCount.tsx');
    expect(src).toContain('pendingCountLabel(t, count)');
    expect(src).toMatch(/<PencilLine size=\{10\} aria-hidden \/>\s*\{count\}/);
  });
});

// docs/14 §19.12.3 (D6) — the preview face of a create in the data-fill mode.
describe('the preview face', () => {
  it('title and the screen-reader tail (§19.12.6), PL / EN', () => {
    expect(pendingPreviewTexts(pl)).toEqual({
      title: 'Puste — po zapisie zostanie oznaczone „Do uzupełnienia”',
      srText: '(po zapisie)',
    });
    expect(pendingPreviewTexts(en)).toEqual({
      title: 'Empty — will be marked “To complete” after saving',
      srText: '(after saving)',
    });
  });

  it('dashed, unfilled, the warning text tones — the same pill text as the solid badge', () => {
    expect(PENDING_PREVIEW_CLASS.split(' ')).toEqual([
      'border',
      'border-dashed',
      'border-warning/60',
      'bg-transparent',
      'text-warning-dark',
      'dark:text-warning',
    ]);
  });

  it('the component: always static, the badge text plus the sr-only tail', () => {
    const src = readFileSync(fileURLToPath(new URL('./PendingDataBadge.tsx', import.meta.url)), 'utf8');
    // The preview branch returns before any button / row logic runs.
    expect(src.indexOf('if (preview) {')).toBeLessThan(src.indexOf('pendingBadgeText(t, {'));
    expect(src).toMatch(
      /if \(preview\) \{[\s\S]*?<span\s+id=\{id\}\s+title=\{texts\.title\}[\s\S]*?\{t\('pendingData\.badge'\)\}\s*<span className="sr-only"> \{texts\.srText\}<\/span>/,
    );
    // No button face, no row texts in the preview branch.
    const branch = src.slice(src.indexOf('if (preview) {'), src.indexOf('pendingBadgeText(t, {'));
    expect(branch).not.toMatch(/<button|onSelect|aria-label/);
  });
});
