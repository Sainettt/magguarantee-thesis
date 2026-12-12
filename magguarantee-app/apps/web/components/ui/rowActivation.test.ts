// docs/14 §19.11.6 A — `stopRowActivation` keeps a click / Enter / Space on a
// control nested in an activatable `DataTable` row from reaching the row, and
// does not cancel the control's own activation.
//
// The web tests run in node without a DOM (vitest.config.ts), so the browser's
// part is modelled here: React bubbling (handlers innermost-first until one
// stops propagation) and the native rule «Enter / Space on a <button> become
// its `click` unless the keydown was `preventDefault()`-ed». The row is a copy
// of `DataTable`'s `<tr>` handlers; the last block pins against the sources
// that the copy and the wiring of the real components still hold.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { ROW_ACTIVATION_KEYS, stopRowActivation } from './rowActivation';

class FakeEvent {
  propagationStopped = false;
  defaultPrevented = false;
  constructor(
    readonly type: 'click' | 'keydown',
    readonly key?: string,
  ) {}
  stopPropagation(): void {
    this.propagationStopped = true;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

const click = () => new FakeEvent('click');
const keydown = (key: string) => new FakeEvent('keydown', key);

type Handler = (e: FakeEvent) => void;
interface Handlers {
  onClick?: Handler;
  onKeyDown?: Handler;
}

/** React bubbling: innermost first, stops at the first `stopPropagation()`. */
function dispatch(e: FakeEvent, path: readonly Handlers[]): void {
  for (const node of path) {
    const handler = e.type === 'click' ? node.onClick : node.onKeyDown;
    handler?.(e);
    if (e.propagationStopped) return;
  }
}

/** A user presses `key` on a <button>: keydown, then — unless cancelled — its click. */
function press(key: string, path: readonly Handlers[]): void {
  const down = keydown(key);
  dispatch(down, path);
  if (ROW_ACTIVATION_KEYS.has(key) && !down.defaultPrevented) dispatch(click(), path);
}

/** `DataTable`'s activatable `<tr>` (components/ui/DataTable.tsx). */
function dataTableRow(onRowClick: () => void): Handlers {
  return {
    onClick: () => onRowClick(),
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onRowClick();
      }
    },
  };
}

describe('stopRowActivation', () => {
  it('stops a click and never prevents its default', () => {
    const e = click();
    stopRowActivation(e);
    expect(e.propagationStopped).toBe(true);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each(['Enter', ' '])('stops %j without preventDefault (the button still activates)', (key) => {
    const e = keydown(key);
    stopRowActivation(e);
    expect(e.propagationStopped).toBe(true);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each(['Tab', 'Escape', 'ArrowDown', 'Home', 'a', 'Spacebar'])('lets %j bubble', (key) => {
    const e = keydown(key);
    stopRowActivation(e);
    expect(e.propagationStopped).toBe(false);
    expect(e.defaultPrevented).toBe(false);
  });

  it('the keys are exactly the ones a DataTable row activates on', () => {
    expect([...ROW_ACTIVATION_KEYS].sort()).toEqual([' ', 'Enter']);
  });
});

describe('a button nested in a DataTable row', () => {
  it('without the helper Enter opens the row and swallows the button (the «⋯» bug)', () => {
    const onRowClick = vi.fn();
    const toggleMenu = vi.fn();
    const trigger: Handlers = {
      // The trigger as it was: only the click stopped.
      onClick: (e) => {
        e.stopPropagation();
        toggleMenu();
      },
    };
    press('Enter', [trigger, dataTableRow(onRowClick)]);
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(toggleMenu).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('with the helper %j activates the button only', (key) => {
    const onRowClick = vi.fn();
    const toggleMenu = vi.fn();
    const trigger: Handlers = {
      onClick: (e) => {
        stopRowActivation(e);
        toggleMenu();
      },
      onKeyDown: stopRowActivation,
    };
    press(key, [trigger, dataTableRow(onRowClick)]);
    expect(toggleMenu).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('a mouse click on it does not open the row', () => {
    const onRowClick = vi.fn();
    const onSelect = vi.fn();
    const button: Handlers = {
      onClick: (e) => {
        stopRowActivation(e);
        onSelect();
      },
      onKeyDown: stopRowActivation,
    };
    dispatch(click(), [button, dataTableRow(onRowClick)]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('Enter on an item of a portalled menu (React-tree bubbling) stays in the menu', () => {
    const onRowClick = vi.fn();
    const onAction = vi.fn();
    const item: Handlers = {
      onClick: (e) => {
        e.stopPropagation();
        onAction();
      },
    };
    const menu: Handlers = { onKeyDown: stopRowActivation };
    press('Enter', [item, menu, dataTableRow(onRowClick)]);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('the row itself still opens on Enter / Space / click', () => {
    const onRowClick = vi.fn();
    const row = dataTableRow(onRowClick);
    press('Enter', [row]);
    press(' ', [row]);
    dispatch(click(), [row]);
    expect(onRowClick).toHaveBeenCalledTimes(3);
  });
});

// The components that cannot be rendered here (no DOM) — pin their wiring.
describe('sources', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

  it('DataTable rows still activate on Enter / Space with preventDefault (the modelled row)', () => {
    const src = read('./DataTable.tsx');
    expect(src).toMatch(/e\.key === 'Enter' \|\| e\.key === ' '/);
    expect(src).toMatch(/e\.preventDefault\(\);\s*onRowClick\(row\);/);
  });

  it('RowActionsMenu stops row activation on the trigger (click + keydown) and the menu', () => {
    const src = read('./RowActionsMenu.tsx');
    expect(src).toMatch(/stopRowActivation\(e\);\s*setOpen\(\(o\) => !o\);/);
    expect(src).toMatch(/onKeyDown=\{stopRowActivation\}/);
    expect(src).toMatch(/onMenuKeyDown = \([^)]*\) => \{[^}]*?stopRowActivation\(e\);/);
  });
});
