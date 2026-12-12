// docs/14 §27.6 / §27.10 — the non-row states of a carrier list are drawn once,
// by <DataTable>'s rules.

import { describe, expect, it } from 'vitest';

import { responsiveListView, showsStaleBanner } from './responsiveListView';

describe('responsiveListView', () => {
  it('the first load is loading, whatever else is set', () => {
    expect(responsiveListView({ isLoading: true, isError: false, rowCount: 0 })).toBe('loading');
    expect(responsiveListView({ isLoading: true, isError: true, rowCount: 0 })).toBe('loading');
  });

  it('rows win over a failure — a failed refetch keeps them on screen', () => {
    expect(responsiveListView({ isLoading: false, isError: false, rowCount: 3 })).toBe('rows');
    expect(responsiveListView({ isLoading: false, isError: true, rowCount: 3 })).toBe('rows');
  });

  it('no rows: a failure is the error block, never «no data yet»', () => {
    expect(responsiveListView({ isLoading: false, isError: true, rowCount: 0 })).toBe('error');
    expect(responsiveListView({ isLoading: false, isError: false, rowCount: 0 })).toBe('empty');
  });
});

describe('showsStaleBanner', () => {
  it('only over rows of a failed refetch', () => {
    expect(showsStaleBanner({ isLoading: false, isError: true, rowCount: 2 })).toBe(true);
    expect(showsStaleBanner({ isLoading: false, isError: false, rowCount: 2 })).toBe(false);
    expect(showsStaleBanner({ isLoading: false, isError: true, rowCount: 0 })).toBe(false);
    expect(showsStaleBanner({ isLoading: true, isError: true, rowCount: 2 })).toBe(false);
  });
});
