// docs/14 §22.7 (docs/33 stage 5b) — `/carrier/delegations?open={id}`: which
// values open a card, the «Pokaż wyjazd» link, and the URL after the card
// closes.

import { describe, expect, it } from 'vitest';

import {
  delegationOpenHref,
  hrefWithoutOpenParam,
  openParamFetchId,
  parseOpenDelegationParam,
  resolveOpenParam,
} from './openParam';

const ID = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

describe('parseOpenDelegationParam', () => {
  it('a trip id opens that card', () => {
    expect(parseOpenDelegationParam(ID)).toBe(ID);
  });

  it('surrounding whitespace is ignored', () => {
    expect(parseOpenDelegationParam(` ${ID} `)).toBe(ID);
  });

  it('missing / empty → nothing to open', () => {
    expect(parseOpenDelegationParam(null)).toBeNull();
    expect(parseOpenDelegationParam(undefined)).toBeNull();
    expect(parseOpenDelegationParam('')).toBeNull();
    expect(parseOpenDelegationParam('   ')).toBeNull();
  });

  it('not a UUID → nothing (no GET /delegations/:id with garbage)', () => {
    expect(parseOpenDelegationParam('117')).toBeNull();
    expect(parseOpenDelegationParam('../claims')).toBeNull();
    expect(parseOpenDelegationParam(`${ID}x`)).toBeNull();
  });

  it('a repeated key resolves to its first value', () => {
    expect(parseOpenDelegationParam([ID, OTHER])).toBe(ID);
    expect(parseOpenDelegationParam(['nope', ID])).toBeNull();
    expect(parseOpenDelegationParam([])).toBeNull();
  });
});

describe('delegationOpenHref', () => {
  it('points the carrier trip list at the card', () => {
    expect(delegationOpenHref(ID)).toBe(`/carrier/delegations?open=${ID}`);
  });

  it('round-trips through the parser', () => {
    const search = delegationOpenHref(ID).split('?')[1] ?? '';
    expect(parseOpenDelegationParam(new URLSearchParams(search).get('open'))).toBe(ID);
  });
});

describe('hrefWithoutOpenParam — after the card closes', () => {
  it('only `open` → the bare path', () => {
    expect(hrefWithoutOpenParam('/carrier/delegations', `open=${ID}`)).toBe(
      '/carrier/delegations',
    );
  });

  it('other params are kept, in order', () => {
    expect(
      hrefWithoutOpenParam('/carrier/delegations', `status=zgloszony&open=${ID}&x=1`),
    ).toBe('/carrier/delegations?status=zgloszony&x=1');
  });

  it('every `open` value goes, and a URL without it is unchanged', () => {
    expect(
      hrefWithoutOpenParam('/carrier/delegations', `open=${ID}&open=${OTHER}`),
    ).toBe('/carrier/delegations');
    expect(hrefWithoutOpenParam('/carrier/delegations', 'status=gotowy')).toBe(
      '/carrier/delegations?status=gotowy',
    );
    expect(hrefWithoutOpenParam('/carrier/delegations', '')).toBe(
      '/carrier/delegations',
    );
  });
});

// docs/35 stage 6 — the same param on the eksport / weryfikator boards (the
// Web Push click target): when to read the trip alone, and what to do now.

describe('openParamFetchId — when to read the trip alone', () => {
  const row = { id: ID };

  it('no id → nothing to read', () => {
    expect(openParamFetchId({ openId: null, items: [row], listSettled: true })).toBeNull();
  });

  it('the list has not answered yet → wait', () => {
    expect(openParamFetchId({ openId: OTHER, items: undefined, listSettled: false })).toBeNull();
  });

  it('on the list → no extra read', () => {
    expect(openParamFetchId({ openId: ID, items: [row], listSettled: true })).toBeNull();
  });

  it('not on the list (50-row page, active-status default, a filter) → read alone', () => {
    expect(openParamFetchId({ openId: OTHER, items: [row], listSettled: true })).toBe(OTHER);
  });

  it('the list failed → read alone anyway', () => {
    expect(openParamFetchId({ openId: OTHER, items: undefined, listSettled: true })).toBe(OTHER);
  });
});

describe('resolveOpenParam', () => {
  const listed = { id: ID, status: 'zgloszony' };
  const fetched = { id: OTHER, status: 'gotowy' };
  const idle = { data: undefined, isError: false };

  it('no param → none', () => {
    expect(resolveOpenParam({ raw: null, openId: null, items: [listed], single: idle })).toEqual({
      kind: 'none',
    });
  });

  it('a malformed param → drop', () => {
    expect(resolveOpenParam({ raw: 'nope', openId: null, items: [listed], single: idle })).toEqual({
      kind: 'drop',
    });
  });

  it('on the list → open it as it is now (current status)', () => {
    expect(resolveOpenParam({ raw: ID, openId: ID, items: [listed], single: idle })).toEqual({
      kind: 'open',
      target: listed,
    });
  });

  it('list or single read still loading → wait', () => {
    expect(resolveOpenParam({ raw: OTHER, openId: OTHER, items: undefined, single: idle })).toEqual({
      kind: 'wait',
    });
    expect(resolveOpenParam({ raw: OTHER, openId: OTHER, items: [listed], single: idle })).toEqual({
      kind: 'wait',
    });
  });

  it('read alone → open it', () => {
    expect(
      resolveOpenParam({
        raw: OTHER,
        openId: OTHER,
        items: [listed],
        single: { data: fetched, isError: false },
      }),
    ).toEqual({ kind: 'open', target: fetched });
  });

  it('a single read of another id does not count', () => {
    expect(
      resolveOpenParam({
        raw: OTHER,
        openId: OTHER,
        items: [listed],
        single: { data: listed, isError: false },
      }),
    ).toEqual({ kind: 'wait' });
  });

  it('the single read failed (404 — deleted, not visible) → drop', () => {
    expect(
      resolveOpenParam({
        raw: OTHER,
        openId: OTHER,
        items: [listed],
        single: { data: undefined, isError: true },
      }),
    ).toEqual({ kind: 'drop' });
  });
});
