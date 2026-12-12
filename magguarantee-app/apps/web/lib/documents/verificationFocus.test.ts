// docs/14 §19.4 C.6 / C.9 — where keyboard focus goes after a decision.

import { describe, expect, it } from 'vitest';

import {
  focusTargetAfterRemoval,
  resolveFocusIntent,
  type FocusIntent,
} from './verificationFocus';

const ORDER = ['a', 'b', 'c', 'd'] as const;

describe('focusTargetAfterRemoval', () => {
  it('a middle row left → the next row', () => {
    expect(focusTargetAfterRemoval(ORDER, 'b', ['a', 'c', 'd'])).toBe('c');
  });

  it('the first row left → the new first row', () => {
    expect(focusTargetAfterRemoval(ORDER, 'a', ['b', 'c', 'd'])).toBe('b');
  });

  it('the last row left → the row before it (there is no next one)', () => {
    expect(focusTargetAfterRemoval(ORDER, 'd', ['a', 'b', 'c'])).toBe('c');
  });

  it('the only row left → null (focus the h1)', () => {
    expect(focusTargetAfterRemoval(['a'], 'a', [])).toBeNull();
  });

  it('other rows left at the same time (a refetch) → the next row still on screen', () => {
    expect(focusTargetAfterRemoval(ORDER, 'b', ['a', 'd'])).toBe('d');
    expect(focusTargetAfterRemoval(ORDER, 'c', ['a'])).toBe('a');
  });

  it('a row the old order never had → the first current row', () => {
    expect(focusTargetAfterRemoval(ORDER, 'z', ['c', 'd'])).toBe('c');
    expect(focusTargetAfterRemoval(ORDER, 'z', [])).toBeNull();
  });

  it('new rows arrived meanwhile → the next row from the old order, not a newcomer', () => {
    expect(focusTargetAfterRemoval(ORDER, 'b', ['a', 'x', 'c', 'd'])).toBe('c');
  });
});

describe('resolveFocusIntent', () => {
  const removal: FocusIntent = { type: 'afterRemoval', key: 'b', order: ORDER };
  const restore: FocusIntent = { type: 'restoreApprove', key: 'b', order: ORDER };
  const free = { dialogOpen: false, deciding: new Set<string>(), focusIsFree: true };

  it('waits while the row is still on screen (the queue refetch after a 409 runs)', () => {
    expect(resolveFocusIntent(removal, { ...free, keys: ORDER })).toEqual({ type: 'wait' });
  });

  it('waits while the reject dialog is open — it owns focus', () => {
    expect(
      resolveFocusIntent(removal, { ...free, dialogOpen: true, keys: ['a', 'c', 'd'] }),
    ).toEqual({ type: 'wait' });
  });

  it('row gone → «Otwórz» of the next row', () => {
    expect(resolveFocusIntent(removal, { ...free, keys: ['a', 'c', 'd'] })).toEqual({
      type: 'focusOpen',
      key: 'c',
    });
  });

  it('no rows left → the h1', () => {
    expect(
      resolveFocusIntent({ type: 'afterRemoval', key: 'a', order: ['a'] }, { ...free, keys: [] }),
    ).toEqual({ type: 'focusHeading' });
  });

  it('the user already focused something else → drop the intent', () => {
    expect(
      resolveFocusIntent(removal, { ...free, focusIsFree: false, keys: ['a', 'c', 'd'] }),
    ).toEqual({ type: 'drop' });
  });

  it('failed approve: waits for the request to settle, then back to «Zatwierdź»', () => {
    expect(
      resolveFocusIntent(restore, { ...free, deciding: new Set(['b']), keys: ORDER }),
    ).toEqual({ type: 'wait' });
    expect(resolveFocusIntent(restore, { ...free, keys: ORDER })).toEqual({
      type: 'focusApprove',
      key: 'b',
    });
    expect(resolveFocusIntent(restore, { ...free, focusIsFree: false, keys: ORDER })).toEqual({
      type: 'drop',
    });
  });

  it('failed approve but the row left anyway (another verifier) → like a removal', () => {
    expect(resolveFocusIntent(restore, { ...free, keys: ['a', 'c', 'd'] })).toEqual({
      type: 'focusOpen',
      key: 'c',
    });
  });
});
