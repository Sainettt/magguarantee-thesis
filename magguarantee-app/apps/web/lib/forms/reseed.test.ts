// docs/35 п. 30 — an open edit form is re-seeded only on open or when it shows
// another record, never because the same record arrived as a new object.

import { describe, expect, it } from 'vitest';

import { shouldReseed, type ReseedState } from './reseed';

const closed = (key: ReseedState['key'] = [null]): ReseedState => ({ open: false, key });
const open = (key: ReseedState['key']): ReseedState => ({ open: true, key });

describe('shouldReseed', () => {
  it('seeds when the dialog opens (first render or after a close)', () => {
    expect(shouldReseed(null, open(['v1']))).toBe(true);
    expect(shouldReseed(closed(['v1']), open(['v1']))).toBe(true);
    expect(shouldReseed(closed(), open([null]))).toBe(true);
  });

  it('never seeds a closed dialog', () => {
    expect(shouldReseed(null, closed(['v1']))).toBe(false);
    expect(shouldReseed(open(['v1']), closed(['v2']))).toBe(false);
  });

  it('keeps the typed input while the same record stays open (a live refetch)', () => {
    expect(shouldReseed(open(['v1']), open(['v1']))).toBe(false);
    expect(shouldReseed(open(['v1', false, null]), open(['v1', false, null]))).toBe(false);
  });

  it('re-seeds when the open dialog switches record, mode or wizard carrier', () => {
    expect(shouldReseed(open(['v1']), open(['v2']))).toBe(true);
    expect(shouldReseed(open([null]), open(['v1']))).toBe(true); // create → edit
    expect(shouldReseed(open(['v1']), open([null]))).toBe(true); // edit → create
    expect(shouldReseed(open([null, true, 'c1']), open([null, true, 'c2']))).toBe(true);
    expect(shouldReseed(open([null, undefined]), open([null, 'opiekun-1']))).toBe(true);
  });

  it('compares parts strictly (no coercion)', () => {
    expect(shouldReseed(open([0]), open(['0']))).toBe(true);
    expect(shouldReseed(open([null]), open([undefined]))).toBe(true);
    expect(shouldReseed(open(['a']), open(['a', 'b']))).toBe(true);
  });
});
