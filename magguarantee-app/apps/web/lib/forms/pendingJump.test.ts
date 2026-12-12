// docs/14 §19.11.7 — the jump to a «Do uzupełnienia» field: anchor choice,
// focus target, scroll, highlight timing, and the focus-check table over every
// key of `PENDING_KEYS` — the field keys (`PENDABLE_FIELDS`) and, since
// docs/37 / §19.12.4, the non-field ones (`PENDING_STATE_KEYS`: a file slot
// under a checkbox, the GB / IT / FR group).
//
// No DOM in the web tests (vitest.config.ts). The decisions are pure; the thin
// DOM layer runs against a minimal fake element tree below (only the selectors
// `pendingJump.ts` uses — anything else throws, so a changed selector fails
// here). The forms themselves cannot be rendered: the last block pins their
// wiring against the sources, and the control models of the focus table
// against the components they model.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PENDABLE_FIELDS, PENDING_KEYS, type PendingEntity } from '@magguarantee/shared';
import { describe, expect, it } from 'vitest';

import {
  JUMP_FOCUSABLE_SELECTOR,
  PENDING_JUMP_FADE_MS,
  PENDING_JUMP_RING_CLASSES,
  PENDING_JUMP_RING_MS,
  chooseJumpTarget,
  choosePendingAnchor,
  findPendingJump,
  isInsideLabel,
  pendingAnchorFor,
  pendingHighlightPlan,
  pendingScrollOptions,
  performPendingJump,
  schedulePendingJump,
  shouldHoldOpenAutoFocus,
  startPendingHighlight,
  type PendingJumpEnv,
} from './pendingJump';

// ─── Minimal fake DOM ────────────────────────────────────

/** One simple selector of the few `pendingJump.ts` uses. */
function matchesSimple(el: FakeEl, selector: string): boolean {
  let m: RegExpMatchArray | null;
  if ((m = selector.match(/^\[([\w-]+)\]$/))) return el.hasAttribute(m[1]!);
  if ((m = selector.match(/^\[([\w-]+)="([^"]*)"\]$/))) return el.getAttribute(m[1]!) === m[2];
  if ((m = selector.match(/^(\w+):not\(\[([\w-]+)=(\w+)\]\)$/))) {
    return el.tag === m[1] && el.getAttribute(m[2]!) !== m[3];
  }
  if (/^\w+$/.test(selector)) return el.tag === selector;
  throw new Error(`fake DOM: unsupported selector «${selector}»`);
}

function matches(el: FakeEl, selectorList: string): boolean {
  return selectorList.split(',').some((part) => matchesSimple(el, part.trim()));
}

class FakeClassList {
  private readonly names = new Set<string>();
  constructor(initial: readonly string[]) {
    for (const name of initial) this.names.add(name);
  }
  contains(name: string): boolean {
    return this.names.has(name);
  }
  add(...names: string[]): void {
    for (const name of names) this.names.add(name);
  }
  remove(...names: string[]): void {
    for (const name of names) this.names.delete(name);
  }
  list(): string[] {
    return [...this.names];
  }
}

type FakeListener = (event: { relatedTarget: FakeEl | null }) => void;

class FakeEl {
  parent: FakeEl | null = null;
  readonly classList: FakeClassList;
  readonly scrolls: ScrollIntoViewOptions[] = [];
  readonly focuses: (FocusOptions | undefined)[] = [];
  private readonly listeners = new Map<string, Set<FakeListener>>();

  constructor(
    readonly tag: string,
    readonly attrs: Readonly<Record<string, string>>,
    readonly children: readonly FakeEl[],
    classes: readonly string[] = [],
  ) {
    this.classList = new FakeClassList(classes);
    for (const child of children) child.parent = this;
  }

  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  getAttribute(name: string): string | null {
    return this.hasAttribute(name) ? this.attrs[name]! : null;
  }
  /** Descendants in document (pre-) order, without itself — as `querySelectorAll`. */
  descendants(): FakeEl[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  querySelectorAll(selector: string): FakeEl[] {
    return this.descendants().filter((el) => matches(el, selector));
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): FakeEl | null {
    if (matches(this, selector)) return this;
    return this.parent === null ? null : this.parent.closest(selector);
  }
  contains(other: FakeEl | null): boolean {
    for (let node = other; node !== null; node = node.parent) if (node === this) return true;
    return false;
  }
  scrollIntoView(options: ScrollIntoViewOptions): void {
    this.scrolls.push(options);
  }
  focus(options?: FocusOptions): void {
    this.focuses.push(options);
  }
  addEventListener(type: string, listener: FakeListener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: FakeListener): void {
    this.listeners.get(type)?.delete(listener);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
  dispatch(type: string, event: { relatedTarget: FakeEl | null }): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

const h = (tag: string, attrs: Record<string, string> = {}, ...children: FakeEl[]) =>
  new FakeEl(tag, attrs, children);

const asEl = (el: FakeEl) => el as unknown as HTMLElement;
const asParent = (el: FakeEl) => el as unknown as ParentNode;

/** Frames and timers driven by hand. */
function fakeEnv(reduced = false) {
  let nextId = 1;
  let now = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; callback: () => void }>();
  const env: PendingJumpEnv = {
    reducedMotion: () => reduced,
    requestFrame: (callback) => {
      const id = nextId++;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    setTimer: (callback, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  };
  return {
    env,
    flushFrame() {
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback();
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].callback();
      }
      now = until;
    },
    frameCount: () => frames.size,
    timerCount: () => timers.size,
  };
}

// ─── Control models (as the components render them) ──────

/** `<FormField>` with the badge on: `[label row: <label> + badge <span>] + control band`. */
function fieldCell(key: string | null, ...control: FakeEl[]): FakeEl {
  const attrs: Record<string, string> = { 'data-form-cell': '' };
  if (key !== null) attrs['data-pending-anchor'] = key;
  return h('div', attrs, h('div', {}, h('label', {}), h('span', { class: 'badge' })), h('div', {}, ...control));
}

const input = (id: string, type = 'text') => h('input', { id, type });
const textarea = (id: string) => h('textarea', { id });
/**
 * `<SearchSelect>` (docs/41 stage 5a) — the trigger `<button type="button">`
 * with the field's id: the value `<span>` and the chevron inside; the list is
 * portalled out of the field (and only while open).
 */
const searchSelect = (id: string) =>
  h('button', { id, type: 'button', 'aria-haspopup': 'listbox' }, h('span', {}), h('svg', {}));
/** `<MaskedPhoneInput>` — `div.space-y-1 > <Input type=tel> + hint <p>`. */
const maskedPhone = (id: string) => h('div', {}, input(id, 'tel'), h('p', {}));
/** `<MultiSelect>` — `div.contents > button[role=combobox]`; chips with `[tabindex=0]` «×» INSIDE it. */
const multiSelect = (id: string, chips = 0) =>
  h(
    'div',
    { class: 'contents' },
    h(
      'button',
      { id, type: 'button', role: 'combobox' },
      ...(chips === 0
        ? [h('span', {})]
        : Array.from({ length: chips }, () =>
            h('span', {}, h('span', {}), h('span', { role: 'button', tabindex: '0' })),
          )),
    ),
  );
/** `<YesNoRadioGroup>` — two option `<label>`s, each wrapping its `sr-only` radio. */
const yesNo = (id: string, jumpTarget: boolean) =>
  h(
    'div',
    { role: 'radiogroup' },
    h('label', {}, h('input', { id: `${id}-yes`, type: 'radio', ...(jumpTarget ? { 'data-jump-target': '' } : {}) })),
    h('label', {}, h('input', { id: `${id}-no`, type: 'radio' })),
  );
/** «Certyfikat L» — a standalone `<FormItem>`: label row + the group. */
const certificateLItem = (jumpTarget = true) =>
  h(
    'div',
    { 'data-pending-anchor': 'certificateL' },
    h('div', {}, h('label', { id: 'vehicle-certL-label' }), h('span', { class: 'badge' })),
    yesNo('vehicle-certificateL', jumpTarget),
  );

/**
 * `<FileWithExpiry pendingAnchor>` with an empty compact `<FileUpload>`: the
 * wrapper (anchor) > file half (label row + the upload's `div`: the HIDDEN
 * `<input type="file" tabindex="-1">` first, then the strip `<button>`), and —
 * for a dated slot — the date half. `jumpTarget` = the strip's
 * `data-jump-target` (§19.12.4).
 */
const fileSlot = (id: string, key: string, dated: boolean, jumpTarget = true) =>
  h(
    'div',
    { 'data-pending-anchor': key },
    h(
      'div',
      {},
      h('div', {}, h('label', {}), h('span', { class: 'badge' })),
      h(
        'div',
        {},
        h('input', { type: 'file', tabindex: '-1' }),
        h('button', { id: `${id}-file`, type: 'button', ...(jumpTarget ? { 'data-jump-target': '' } : {}) }),
      ),
    ),
    ...(dated ? [h('div', {}, h('label', {}), input(`${id}-expiresAt`, 'date'))] : []),
  );
/**
 * The «Kraje specjalne» group (`<FormItem pendingAnchor="countries">`): the
 * hint line with the badge, then three option `<label>`s each wrapping its
 * checkbox — «GB» first and marked `data-jump-target`.
 */
const countriesGroup = (jumpTarget = true) =>
  h(
    'div',
    { 'data-pending-anchor': 'countries' },
    h('p', {}, h('span', {}), h('span', { class: 'badge' })),
    h(
      'div',
      {},
      ...(['gb', 'it', 'fr'] as const).map((c) =>
        h(
          'label',
          {},
          h('span', {}, h('input', { id: `vehicle-${c}`, type: 'checkbox', ...(jumpTarget && c === 'gb' ? { 'data-jump-target': '' } : {}) })),
          h('span', {}),
        ),
      ),
    ),
  );

interface FocusRow {
  /** The anchor as rendered. */
  anchor: FakeEl;
  control: string;
  /** Id of the element the jump must focus. */
  expected: string;
}

/**
 * §19.11.7 «Обязательная проверка» — every pending key (both catalogues), in
 * FORM order, with the control its form renders (read from the four
 * `*FormDialog.tsx`).
 */
const FOCUS_TABLE: { readonly [E in PendingEntity]: Record<(typeof PENDING_KEYS)[E][number], FocusRow> } = {
  carrier: {
    email: { anchor: fieldCell('email', input('carrier-email', 'email')), control: '<Input type=email>', expected: 'carrier-email' },
    contactPerson: { anchor: fieldCell('contactPerson', input('carrier-contactPerson')), control: '<Input>', expected: 'carrier-contactPerson' },
    phone: { anchor: fieldCell('phone', input('carrier-phone')), control: '<Input>', expected: 'carrier-phone' },
    ordersEmail: { anchor: fieldCell('ordersEmail', input('carrier-ordersEmail', 'email')), control: '<Input type=email>', expected: 'carrier-ordersEmail' },
    // `div.space-y-1 > <Input> + <NipLookupBadges>` (no focusables in the badges).
    nip: { anchor: fieldCell('nip', h('div', {}, input('carrier-nip'), h('div', {}))), control: '<Input> + lookup badges', expected: 'carrier-nip' },
    companyAddress: { anchor: fieldCell('companyAddress', h('div', {}, textarea('carrier-address'), h('p', {}))), control: '<Textarea>', expected: 'carrier-address' },
    // `<Input>` first, then the source line, the MF account picker (<SearchSelect>) and the validation badge.
    accountEur: {
      anchor: fieldCell('accountEur', h('div', {}, input('carrier-accountEur'), h('p', {}), h('div', {}, h('p', {}), searchSelect('carrier-accountEur-choice')), h('span', {}))),
      control: '<Input> + MF picker <SearchSelect>',
      expected: 'carrier-accountEur',
    },
    insuranceValue: { anchor: fieldCell('insuranceValue', input('carrier-insuranceValue', 'number')), control: 'number <Input>', expected: 'carrier-insuranceValue' },
  },
  vehicle: {
    type: { anchor: fieldCell('type', searchSelect('vehicle-type')), control: '<SearchSelect>', expected: 'vehicle-type' },
    certificateL: { anchor: certificateLItem(), control: '<YesNoRadioGroup>', expected: 'vehicle-certificateL-yes' },
    // §19.12.4 — the whole «Kraje specjalne» group; «GB» sits in its <label>.
    countries: { anchor: countriesGroup(), control: 'GB / IT / FR group', expected: 'vehicle-gb' },
    rateDe: { anchor: fieldCell('rateDe', input('vehicle-rateDe', 'number')), control: 'number <Input>', expected: 'vehicle-rateDe' },
    rateUe: { anchor: fieldCell('rateUe', input('vehicle-rateUe', 'number')), control: 'number <Input>', expected: 'vehicle-rateUe' },
    rateExport: { anchor: fieldCell('rateExport', input('vehicle-rateExport', 'number')), control: 'number <Input>', expected: 'vehicle-rateExport' },
    rateImport: { anchor: fieldCell('rateImport', input('vehicle-rateImport', 'number')), control: 'number <Input>', expected: 'vehicle-rateImport' },
    // §19.12.4 — the «Umowa GPS» slot (no date since 2026-11-12).
    gpsAgreementScan: { anchor: fileSlot('vehicle-gps', 'gpsAgreementScan', false), control: '<FileWithExpiry> strip', expected: 'vehicle-gps-file' },
  },
  trailer: {
    trailerTypeId: { anchor: fieldCell('trailerTypeId', searchSelect('trailer-typeId')), control: '<SearchSelect>', expected: 'trailer-typeId' },
    sideClearance: { anchor: fieldCell('sideClearance', input('trailer-sideClearance', 'number')), control: 'number <Input>', expected: 'trailer-sideClearance' },
    // §19.12.4 — the «Certyfikat XL (PDF)» slot (no date since 2026-11-23).
    certXlFile: { anchor: fileSlot('trailer-certXl', 'certXlFile', false), control: '<FileWithExpiry> strip', expected: 'trailer-certXl-file' },
  },
  driver: {
    idDocumentNumber: { anchor: fieldCell('idDocumentNumber', input('driver-idDocumentNumber')), control: '<Input>', expected: 'driver-idDocumentNumber' },
    licenseExpiry: { anchor: fieldCell('licenseExpiry', input('driver-licenseExpiry', 'date')), control: 'date <Input>', expected: 'driver-licenseExpiry' },
    phone: { anchor: fieldCell('phone', maskedPhone('driver-phone')), control: '<MaskedPhoneInput>', expected: 'driver-phone' },
    nationality: { anchor: fieldCell('nationality', searchSelect('driver-nationality')), control: '<SearchSelect>', expected: 'driver-nationality' },
    languages: { anchor: fieldCell('languages', multiSelect('driver-languages')), control: '<MultiSelect>', expected: 'driver-languages' },
    adrCertificateFile: { anchor: fileSlot('driver-adr', 'adrCertificateFile', true), control: '<FileWithExpiry> strip + date', expected: 'driver-adr-file' },
  },
};

const ENTITIES = ['carrier', 'vehicle', 'trailer', 'driver'] as const satisfies readonly PendingEntity[];

/** A whole form: an unmarked field first, then every anchor of the entity in form order. */
function wholeForm(entity: PendingEntity): FakeEl {
  const rows = Object.values(FOCUS_TABLE[entity]) as FocusRow[];
  return h('form', {}, fieldCell(null, input('unmarked')), ...rows.map((row) => row.anchor));
}

const targetId = (container: FakeEl, request: string) =>
  findPendingJump(asParent(container), request)?.target?.getAttribute('id') ?? null;

// ─── Pure decisions ──────────────────────────────────────

describe('pendingAnchorFor — the attribute follows the mark, not the value', () => {
  it('a marked key → its key; any other → no attribute', () => {
    const anchorFor = pendingAnchorFor(['nip', 'phone']);
    expect(anchorFor('nip')).toBe('nip');
    expect(anchorFor('phone')).toBe('phone');
    expect(anchorFor('email')).toBeUndefined();
  });

  it('create / a record without marks → no anchors at all', () => {
    const anchorFor = pendingAnchorFor([]);
    for (const key of PENDABLE_FIELDS.carrier) expect(anchorFor(key)).toBeUndefined();
  });
});

describe('choosePendingAnchor', () => {
  const anchors = ['type', 'certificateL', 'rateDe'];
  const keyOf = (a: string) => a;

  it('the requested key wins over document order', () => {
    expect(choosePendingAnchor(anchors, keyOf, 'rateDe')).toBe('rateDe');
  });

  it("'first' → the first in document order (not the order of pendingFields)", () => {
    expect(choosePendingAnchor(anchors, keyOf, 'first')).toBe('type');
  });

  it('a key without an anchor (rates not readable, field not rendered) → as first', () => {
    expect(choosePendingAnchor(anchors, keyOf, 'rateImport')).toBe('type');
  });

  it('no anchors → null (the form opens as usual)', () => {
    expect(choosePendingAnchor([], keyOf, 'first')).toBeNull();
    expect(choosePendingAnchor([], keyOf, 'nip')).toBeNull();
  });
});

describe('chooseJumpTarget', () => {
  const inLabel = new Set(['radio-yes', 'radio-no']);
  const insideLabel = (id: string) => inLabel.has(id);

  it('[data-jump-target] first, whatever precedes it', () => {
    expect(chooseJumpTarget('radio-yes', ['clear', 'radio-yes'], insideLabel)).toBe('radio-yes');
  });

  it('else the first focusable outside a <label>', () => {
    expect(chooseJumpTarget(null, ['radio-yes', 'input'], insideLabel)).toBe('input');
  });

  it('nothing outside a <label> → null', () => {
    expect(chooseJumpTarget(null, ['radio-yes', 'radio-no'], insideLabel)).toBeNull();
    expect(chooseJumpTarget(null, [], insideLabel)).toBeNull();
  });
});

describe('pendingHighlightPlan — decision 16', () => {
  it('motion: shape + ring + 300 ms shadow transition, ring off at 1.5 s, the rest 300 ms later', () => {
    const plan = pendingHighlightPlan(false, true);
    expect(plan.classes.join(' ')).toBe(
      'rounded-md ring-2 ring-warning/50 ring-offset-2 ring-offset-card transition-shadow duration-300',
    );
    expect(PENDING_JUMP_RING_CLASSES).toEqual(['ring-2', 'ring-warning/50', 'ring-offset-2', 'ring-offset-card']);
    expect(plan.ringClasses).toBe(PENDING_JUMP_RING_CLASSES);
    expect(plan.release).toEqual({ kind: 'timer', ringMs: 1500, fadeMs: 300 });
  });

  it('reduced motion: no transition, held until focus leaves the anchor', () => {
    const plan = pendingHighlightPlan(true, true);
    expect(plan.classes.join(' ')).toBe('rounded-md ring-2 ring-warning/50 ring-offset-2 ring-offset-card');
    expect(plan.release).toEqual({ kind: 'focusout' });
  });

  it('reduced motion with nothing focused: a 1.5 s timer — a focusout would never come', () => {
    expect(pendingHighlightPlan(true, false).release).toEqual({ kind: 'timer', ringMs: 1500, fadeMs: 0 });
  });

  it('nothing focused with motion: the usual timer', () => {
    expect(pendingHighlightPlan(false, false).release).toEqual({ kind: 'timer', ringMs: 1500, fadeMs: 300 });
  });
});

describe('pendingScrollOptions', () => {
  it("centre of the form body; smooth, or 'auto' under reduced motion", () => {
    expect(pendingScrollOptions(false)).toEqual({ block: 'center', behavior: 'smooth' });
    expect(pendingScrollOptions(true)).toEqual({ block: 'center', behavior: 'auto' });
  });
});

// ─── DOM layer (fake DOM) ────────────────────────────────

describe('findPendingJump', () => {
  it('the selector of §19.11.7, verbatim', () => {
    expect(JUMP_FOCUSABLE_SELECTOR).toBe(
      'input:not([type=hidden]), select, textarea, button, [tabindex="0"]',
    );
  });

  it('skips a hidden input; a [tabindex="0"] counts', () => {
    const anchor = h('div', { 'data-pending-anchor': 'x' }, h('input', { type: 'hidden' }), h('span', { id: 'chip', tabindex: '0' }));
    expect(targetId(h('form', {}, anchor), 'x')).toBe('chip');
  });

  it('a control before the right one (a clear button) is a miss — [data-jump-target] fixes it', () => {
    const miss = h('div', { 'data-pending-anchor': 'x' }, h('button', { id: 'clear' }), input('field'));
    expect(targetId(h('form', {}, miss), 'x')).toBe('clear');
    const fixed = h('div', { 'data-pending-anchor': 'x' }, h('button', { id: 'clear' }), h('input', { id: 'field', 'data-jump-target': '' }));
    expect(targetId(h('form', {}, fixed), 'x')).toBe('field');
  });

  it('an anchor with nothing focusable: scroll + ring still happen, target null', () => {
    const jump = findPendingJump(asParent(h('form', {}, h('div', { 'data-pending-anchor': 'x' }, h('p', {})))), 'first');
    expect(jump).not.toBeNull();
    expect(jump!.target).toBeNull();
  });

  it('no anchor → null', () => {
    expect(findPendingJump(asParent(h('form', {}, fieldCell(null, input('a')))), 'first')).toBeNull();
  });

  it('isInsideLabel: only a <label> within the anchor counts', () => {
    const radio = h('input', { type: 'radio' });
    const anchor = h('div', {}, h('label', {}, radio));
    expect(isInsideLabel(asEl(radio), asEl(anchor))).toBe(true);
    const plain = h('input', {});
    const outerLabel = h('label', {}, h('div', {}, plain));
    expect(isInsideLabel(asEl(plain), asEl(outerLabel.children[0]!))).toBe(false);
  });
});

describe('shouldHoldOpenAutoFocus — onOpenAutoFocus of the form dialog', () => {
  const form = () => h('form', {}, fieldCell(null, input('a')), fieldCell('nip', input('carrier-nip')));

  it('no request → never (the dialog focuses as before)', () => {
    expect(shouldHoldOpenAutoFocus(asParent(form()), undefined)).toBe(false);
  });

  it('a request and an anchor → hold', () => {
    expect(shouldHoldOpenAutoFocus(asParent(form()), 'first')).toBe(true);
    expect(shouldHoldOpenAutoFocus(asParent(form()), 'email')).toBe(true); // → first
  });

  it('a request but no anchor at all, or no form yet → do not hold', () => {
    expect(shouldHoldOpenAutoFocus(asParent(h('form', {}, fieldCell(null, input('a')))), 'first')).toBe(false);
    expect(shouldHoldOpenAutoFocus(null, 'first')).toBe(false);
  });
});

describe('startPendingHighlight', () => {
  it('motion: ring off at 1.5 s, shape + transition off 300 ms later', () => {
    const { env, advance, timerCount } = fakeEnv();
    const anchor = h('div', {});
    startPendingHighlight(asEl(anchor), pendingHighlightPlan(false, true), env);
    expect(anchor.classList.list()).toEqual([
      'rounded-md', 'ring-2', 'ring-warning/50', 'ring-offset-2', 'ring-offset-card', 'transition-shadow', 'duration-300',
    ]);
    advance(PENDING_JUMP_RING_MS - 1);
    expect(anchor.classList.contains('ring-2')).toBe(true);
    advance(1);
    expect(anchor.classList.list()).toEqual(['rounded-md', 'transition-shadow', 'duration-300']);
    advance(PENDING_JUMP_FADE_MS);
    expect(anchor.classList.list()).toEqual([]);
    expect(timerCount()).toBe(0);
  });

  it('reduced motion: held through time, kept while focus moves inside, off when it leaves', () => {
    const { env, advance, timerCount } = fakeEnv(true);
    const no = h('input', { type: 'radio' });
    const anchor = h('div', {}, h('label', {}, no));
    startPendingHighlight(asEl(anchor), pendingHighlightPlan(true, true), env);
    advance(60_000);
    expect(timerCount()).toBe(0);
    expect(anchor.classList.contains('ring-2')).toBe(true);
    anchor.dispatch('focusout', { relatedTarget: no }); // Tak → Nie
    expect(anchor.classList.contains('ring-2')).toBe(true);
    anchor.dispatch('focusout', { relatedTarget: h('input', {}) }); // left the field
    expect(anchor.classList.list()).toEqual([]);
    expect(anchor.listenerCount('focusout')).toBe(0);
  });

  it('reduced motion: focus to nowhere (relatedTarget null) also ends it', () => {
    const { env } = fakeEnv(true);
    const anchor = h('div', {});
    startPendingHighlight(asEl(anchor), pendingHighlightPlan(true, true), env);
    anchor.dispatch('focusout', { relatedTarget: null });
    expect(anchor.classList.list()).toEqual([]);
  });

  it('classes the anchor already had are never taken off', () => {
    const { env, advance } = fakeEnv();
    const anchor = new FakeEl('div', {}, [], ['rounded-md', 'flex']);
    startPendingHighlight(asEl(anchor), pendingHighlightPlan(false, true), env);
    advance(PENDING_JUMP_RING_MS + PENDING_JUMP_FADE_MS);
    expect(anchor.classList.list()).toEqual(['rounded-md', 'flex']);
  });

  it('stop (dialog closed) — idempotent, timers dropped', () => {
    const { env, timerCount } = fakeEnv();
    const anchor = h('div', {});
    const stop = startPendingHighlight(asEl(anchor), pendingHighlightPlan(false, true), env);
    stop();
    stop();
    expect(anchor.classList.list()).toEqual([]);
    expect(timerCount()).toBe(0);
  });
});

describe('performPendingJump / schedulePendingJump', () => {
  const form = () =>
    h('form', {}, fieldCell(null, input('plate')), fieldCell('type', searchSelect('vehicle-type')), fieldCell('rateDe', input('vehicle-rateDe', 'number')));

  it('two frames, then: scroll to centre (smooth), focus without scrolling, ring', () => {
    const { env, flushFrame, frameCount } = fakeEnv();
    const container = form();
    const anchor = container.children[2]!;
    const target = anchor.querySelector('input')!;
    schedulePendingJump(() => asParent(container), 'rateDe', env);
    flushFrame();
    expect(anchor.scrolls).toEqual([]);
    expect(frameCount()).toBe(1);
    flushFrame();
    expect(anchor.scrolls).toEqual([{ block: 'center', behavior: 'smooth' }]);
    expect(target.focuses).toEqual([{ preventScroll: true }]);
    expect(anchor.classList.contains('ring-warning/50')).toBe(true);
  });

  it("reduced motion: 'auto' scroll, no transition classes", () => {
    const { env, flushFrame } = fakeEnv(true);
    const container = form();
    schedulePendingJump(() => asParent(container), 'first', env);
    flushFrame();
    flushFrame();
    const anchor = container.children[1]!;
    expect(anchor.scrolls).toEqual([{ block: 'center', behavior: 'auto' }]);
    expect(anchor.classList.contains('transition-shadow')).toBe(false);
  });

  it('the container is read at the jump, not at the schedule (a portal mounted late)', () => {
    const { env, flushFrame } = fakeEnv();
    let container: FakeEl | null = null;
    schedulePendingJump(() => (container ? asParent(container) : null), 'first', env);
    container = form();
    flushFrame();
    flushFrame();
    expect(container.children[1]!.querySelector('button')!.focuses).toHaveLength(1);
  });

  it('closed before the second frame — nothing happens', () => {
    const { env, flushFrame, frameCount } = fakeEnv();
    const container = form();
    const cancel = schedulePendingJump(() => asParent(container), 'first', env);
    flushFrame();
    cancel();
    expect(frameCount()).toBe(0);
    flushFrame();
    expect(container.children[1]!.scrolls).toEqual([]);
  });

  it('closed during the ring — the ring goes at once', () => {
    const { env, flushFrame, timerCount } = fakeEnv();
    const container = form();
    const cancel = schedulePendingJump(() => asParent(container), 'type', env);
    flushFrame();
    flushFrame();
    cancel();
    expect(container.children[1]!.classList.list()).toEqual([]);
    expect(timerCount()).toBe(0);
  });

  it('no anchor at all — no scroll, no focus (the form stays as it opened)', () => {
    const { env, flushFrame } = fakeEnv();
    const container = h('form', {}, fieldCell(null, input('plate')));
    schedulePendingJump(() => asParent(container), 'first', env);
    flushFrame();
    flushFrame();
    expect(container.children[0]!.scrolls).toEqual([]);
    expect(container.querySelector('input')!.focuses).toEqual([]);
  });

  it('performPendingJump without a target: scroll + ring (timer), no focus', () => {
    const { env, advance } = fakeEnv(true);
    const anchor = h('div', { 'data-pending-anchor': 'x' });
    performPendingJump({ anchor: asEl(anchor), target: null }, env);
    expect(anchor.scrolls).toHaveLength(1);
    expect(anchor.classList.contains('ring-2')).toBe(true);
    advance(PENDING_JUMP_RING_MS);
    expect(anchor.classList.list()).toEqual([]);
  });
});

// ─── §19.11.7 focus-check table ──────────────────────────

describe('focus-check table — every key of PENDING_KEYS', () => {
  it('the table covers exactly both catalogues', () => {
    for (const entity of ENTITIES) {
      expect(Object.keys(FOCUS_TABLE[entity]).sort()).toEqual([...PENDING_KEYS[entity]].sort());
    }
  });

  for (const entity of ENTITIES) {
    for (const [key, row] of Object.entries(FOCUS_TABLE[entity]) as [string, FocusRow][]) {
      it(`${entity}.${key} (${row.control}) → #${row.expected}`, () => {
        // Alone in the form…
        expect(targetId(h('form', {}, fieldCell(null, input('unmarked')), row.anchor), key)).toBe(row.expected);
        // …and among all the other marks of its form.
        expect(targetId(wholeForm(entity), key)).toBe(row.expected);
      });
    }
  }

  it("'first' — the first mark in FORM order, per form", () => {
    expect(targetId(wholeForm('carrier'), 'first')).toBe('carrier-email');
    expect(targetId(wholeForm('vehicle'), 'first')).toBe('vehicle-type');
    expect(targetId(wholeForm('trailer'), 'first')).toBe('trailer-typeId');
    expect(targetId(wholeForm('driver'), 'first')).toBe('driver-idDocumentNumber');
  });

  it('certificateL WITHOUT data-jump-target is a miss: both radios sit in their <label>', () => {
    const container = h('form', {}, certificateLItem(false));
    const jump = findPendingJump(asParent(container), 'certificateL');
    expect(jump).not.toBeNull();
    expect(jump!.target).toBeNull();
  });

  // §19.12.4 — why the compact <FileUpload> marks its pick button: the hidden
  // file input comes first and is not inside a <label>.
  it('a file slot WITHOUT data-jump-target is a miss: the hidden file input wins', () => {
    const container = h('form', {}, fileSlot('driver-adr', 'adrCertificateFile', true, false));
    const jump = findPendingJump(asParent(container), 'adrCertificateFile');
    expect(jump?.target?.getAttribute('type')).toBe('file');
  });

  it("a file slot holding a file: the «Zmień» button, not a chip's «×»", () => {
    const slot = h(
      'div',
      { 'data-pending-anchor': 'gpsAgreementScan' },
      h('div', {}, h('label', {})),
      h(
        'div',
        {},
        h('input', { type: 'file', tabindex: '-1' }),
        h('div', {}, h('span', {}, h('button', { id: 'chip-remove', type: 'button' })), h('button', { id: 'change', type: 'button', 'data-jump-target': '' })),
      ),
    );
    expect(targetId(h('form', {}, slot), 'gpsAgreementScan')).toBe('change');
  });

  it('the countries group WITHOUT data-jump-target is a miss: every checkbox sits in its <label>', () => {
    const jump = findPendingJump(asParent(h('form', {}, countriesGroup(false))), 'countries');
    expect(jump).not.toBeNull();
    expect(jump!.target).toBeNull();
  });

  it('languages with chips: still the trigger (the chip «×» spans are inside it)', () => {
    const container = h('form', {}, fieldCell('languages', multiSelect('driver-languages', 2)));
    expect(targetId(container, 'languages')).toBe('driver-languages');
  });
});

// ─── Sources: the wiring the tests above assume ──────────

describe('sources', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const FORMS = {
    carrier: '../../app/(employee)/employee/carriers/CarrierFormDialog.tsx',
    vehicle: '../../app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
    trailer: '../../app/(employee)/employee/trailers/TrailerFormDialog.tsx',
    driver: '../../app/(employee)/employee/drivers/DriverFormDialog.tsx',
  } as const satisfies Record<PendingEntity, string>;

  const RATES = ['rateDe', 'rateUe', 'rateExport', 'rateImport'] as const;

  /**
   * Keys passed to `pendingAnchor={anchorFor('…')}` in SOURCE order — the
   * vehicle's rate loop (`pendingAnchor={anchorFor(key)}`) stands for its four
   * rates where it sits.
   */
  function anchoredKeys(entity: PendingEntity, src: string): string[] {
    if (entity === 'vehicle') {
      expect(src).toContain("const RATE_KEYS = ['rateDe', 'rateUe', 'rateExport', 'rateImport'] as const;");
      expect(src).toMatch(/RATE_KEYS\.map\(\(key\) => \{[\s\S]*?pendingAnchor=\{anchorFor\(key\)\}[\s\S]*?\}\)\}/);
    }
    return [...src.matchAll(/pendingAnchor=\{anchorFor\((?:'(\w+)'|key)\)\}/g)].flatMap((m) =>
      m[1] !== undefined ? [m[1]] : [...RATES],
    );
  }

  for (const entity of ENTITIES) {
    it(`${entity}: an anchor on every pending key (both catalogues), each once`, () => {
      const keys = anchoredKeys(entity, read(FORMS[entity]));
      expect([...keys].sort()).toEqual([...PENDING_KEYS[entity]].sort());
      expect(new Set(keys).size).toBe(keys.length);
    });

    it(`${entity}: the anchors are in the same order as the focus table`, () => {
      // Vehicle: type, certificateL, the countries group, the rate loop, the GPS slot.
      const keys = anchoredKeys(entity, read(FORMS[entity]));
      expect(keys).toEqual(Object.keys(FOCUS_TABLE[entity]));
    });

    it(`${entity}: focusPendingField (edit only) → usePendingJump → dialog + <form>`, () => {
      const src = read(FORMS[entity]);
      expect(src).toContain('focusPendingField?: PendingJumpRequest;');
      expect(src).toContain('const pendingJump = usePendingJump(open, isEdit ? focusPendingField : undefined);');
      expect(src).toMatch(/<FormDialog\s+open=\{open\}\s+onOpenChange=\{\(o\) => !o && handleClose\(\)\}\s+onOpenAutoFocus=\{pendingJump\.onOpenAutoFocus\}\s*>/);
      expect(src).toContain('<form ref={pendingJump.formRef} onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">');
      // The badges in the form stay static — a button in the label row would
      // be the first focusable outside the <label>.
      expect(src).not.toContain('onSelect');
    });
  }

  it('anchor keys: the edit marks — the carrier its tolerated keys (placeholder e-mail included)', () => {
    expect(read(FORMS.carrier)).toContain('const anchorFor = pendingAnchorFor(tolerated);');
    expect(read(FORMS.carrier)).toContain(
      'const tolerated = isEdit && carrier ? carrierEditTolerated(carrier) : [];',
    );
    for (const entity of ['vehicle', 'trailer', 'driver'] as const) {
      const src = read(FORMS[entity]);
      expect(src).toContain('const anchorFor = pendingAnchorFor(pending);');
      expect(src).toContain(`const pending = isEdit && ${entity} ? pendingKeysOf('${entity}', ${entity}.pendingFields) : [];`);
    }
  });

  it('vehicle: «Certyfikat L» anchors its standalone <FormItem>', () => {
    expect(read(FORMS.vehicle)).toContain("<FormItem pendingAnchor={anchorFor('certificateL')}>");
  });

  it('vehicle: the countries group is one <FormItem> anchor; «GB» is its jump target', () => {
    const src = read(FORMS.vehicle);
    expect(src).toContain(`<FormItem pendingAnchor={anchorFor('countries')} className="gap-4">`);
    expect(src).toContain('id={`vehicle-${key}`}');
    expect(src).toContain("data-jump-target={key === 'gb' ? '' : undefined}");
  });

  it('the file marks anchor their <FileWithExpiry> slot', () => {
    expect(read(FORMS.vehicle)).toMatch(/id="vehicle-gps"[\s\S]*?pendingAnchor=\{anchorFor\('gpsAgreementScan'\)\}/);
    expect(read(FORMS.trailer)).toMatch(/id="trailer-certXl"[\s\S]*?pendingAnchor=\{anchorFor\('certXlFile'\)\}/);
    expect(read(FORMS.driver)).toMatch(/id="driver-adr"[\s\S]*?pendingAnchor=\{anchorFor\('adrCertificateFile'\)\}/);
  });

  it('FileWithExpiry: data-pending-anchor on the slot wrapper in both layouts', () => {
    const src = read('../../components/forms/FileWithExpiry.tsx');
    expect(src.match(/data-pending-anchor=\{pendingAnchor\}/g)).toHaveLength(2);
  });

  it('FileUpload (compact): every pick button is a jump target, the hidden input is not', () => {
    const src = read('../../components/ui/FileUpload.tsx');
    expect(src.match(/data-jump-target=""/g)).toHaveLength(3);
    expect(src).toMatch(/<input\s+ref=\{inputRef\}\s+type="file"[\s\S]*?tabIndex=\{-1\}/);
  });

  it('Form.tsx: data-pending-anchor on the wrapper in both FormItem branches, forwarded by FormField', () => {
    const src = read('../../components/forms/Form.tsx');
    expect(src.match(/data-pending-anchor=\{pendingAnchor\}/g)).toHaveLength(2);
    expect(src).toContain('<FormItem className={className} pendingAnchor={pendingAnchor}>');
  });

  it('Dialog.tsx: the autofocus asks onOpenAutoFocus and skips only when prevented', () => {
    const src = read('../../components/ui/Dialog.tsx');
    expect(src).toContain("new Event('dialog.openAutoFocus', { cancelable: true })");
    expect(src).toContain('if (!autoFocusPrevented) focusable?.focus();');
    expect(read('../../components/forms/FormDialog.tsx')).toContain('onOpenAutoFocus={onOpenAutoFocus}');
  });

  it('usePendingJump: jumps once per open, no handler without a request', () => {
    const src = read('./usePendingJump.ts');
    expect(src).toMatch(/schedulePendingJump\(\(\) => formRef\.current, requested, browserPendingJumpEnv\(window\)\);\s*\}, \[open\]\);/);
    expect(src).toContain('onOpenAutoFocus: request === undefined ? undefined : holdAutoFocus,');
  });

  it('YesNoRadioGroup (model of certificateL): radios inside the option <label>, «Tak» first and marked', () => {
    // Since 2026-11-23 a wrapper over <ChoiceRadioGroup> (docs/14 §19.15.2):
    // «Tak» is the first option (the ref) and the jump target.
    const yesNo = read('../../components/forms/YesNoRadioGroup.tsx');
    expect(yesNo).toMatch(/\{ value: true, label: yesLabel \},\s*\{ value: false, label: noLabel \},/);
    expect(yesNo).toContain('jumpTarget={true}');
    const src = read('../../components/forms/ChoiceRadioGroup.tsx');
    expect(src).toMatch(
      /<label\s+key=\{String\(option\.value\)\}[\s\S]*?<input\s+ref=\{index === 0 \? ref : undefined\}\s+data-jump-target=\{jumpTarget !== undefined && option\.value === jumpTarget \? '' : undefined\}\s+type="radio"[\s\S]*?<\/label>/,
    );
  });

  it('MultiSelect (model of languages): the trigger is a <button role="combobox">, opened by click only', () => {
    const src = read('../../components/ui/MultiSelect.tsx');
    expect(src).toMatch(/<PopoverAnchor>\s*<button\s+type="button"\s+id=\{id\}\s+role="combobox"/);
    expect(src).not.toMatch(/onFocus/);
  });

  it('SearchSelect (model of type / trailerTypeId / nationality): the trigger is a <button type="button" id={id}>, no focusable before it', () => {
    const src = read('../../components/ui/SearchSelect.tsx');
    expect(src).toMatch(/<PopoverAnchor>\s*\{\/\*[\s\S]*?\*\/\}\s*<button\s+ref=\{setTriggerRef\}\s+type="button"\s+id=\{id\}/);
    // The jump focuses the trigger without opening the list (§26.9).
    expect(src).not.toMatch(/onFocus/);
    for (const [path, id] of [
      [FORMS.vehicle, 'vehicle-type'],
      [FORMS.trailer, 'trailer-typeId'],
      [FORMS.driver, 'driver-nationality'],
    ] as const) {
      expect(read(path)).toMatch(new RegExp(`<SearchSelect\\s+ref=\\{field\\.ref\\}\\s+id="${id}"`));
    }
  });

  it('MaskedPhoneInput (model of driver.phone): the <Input> comes first', () => {
    const src = read('../../components/forms/MaskedPhoneInput.tsx');
    expect(src).toMatch(/<div className="space-y-1">\s*<Input\s/);
  });
});
