// docs/35 п. 13 — `rawFetch` sends `X-Tab-Id` on mutating requests only: a
// custom header on a GET would add a CORS preflight to every read in dev.

import { LIVE_TAB_ID_HEADER } from '@magguarantee/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTabId } from '../live/tabId';

import { apiJson, fetchWithRefresh } from './client';

type FetchArgs = [input: string, init: RequestInit];

let calls: FetchArgs[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    calls.push([input, init]);
    return Promise.resolve(new Response(null, { status: 204 }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const tabIdOf = (init: RequestInit): string | null =>
  new Headers(init.headers).get(LIVE_TAB_ID_HEADER);

describe('rawFetch — X-Tab-Id', () => {
  it.each(['POST', 'PATCH', 'PUT', 'DELETE', 'post'])('adds it on %s', async (method) => {
    await fetchWithRefresh('/vehicles/1', { method });
    expect(calls).toHaveLength(1);
    expect(tabIdOf(calls[0]![1])).toBe(getTabId());
  });

  it.each([undefined, 'GET', 'HEAD', 'get'])('leaves it off on %s', async (method) => {
    await fetchWithRefresh('/vehicles', method === undefined ? {} : { method });
    expect(tabIdOf(calls[0]![1])).toBeNull();
  });

  it('keeps the caller headers (plain object) and credentials', async () => {
    await apiJson('/vehicles/1', { method: 'PATCH', json: { notes: 'x' } });
    const init = calls[0]![1];
    const headers = new Headers(init.headers);
    expect(headers.get('Accept')).toBe('application/json');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get(LIVE_TAB_ID_HEADER)).toBe(getTabId());
    expect(init.credentials).toBe('include');
  });

  it('does not touch a GET init at all', async () => {
    const init: RequestInit = { headers: { Accept: 'application/json' } };
    await fetchWithRefresh('/vehicles', init);
    expect(calls[0]![1].headers).toBe(init.headers);
  });
});
