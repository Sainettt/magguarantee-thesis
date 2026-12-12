// Live-update constants (docs/35 §4.1–4.3): the topic list both the api and
// the web read, the SSE event names and the tab id header.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as shared from '../src';
import {
  LIVE_STREAM_EVENTS,
  LIVE_TAB_ID_HEADER,
  LIVE_TOPICS,
  isLiveTopic,
} from '../src/constants/live';

describe('LIVE_TOPICS', () => {
  it('is the docs/35 §4.3 list: unique, snake_case', () => {
    expect([...LIVE_TOPICS]).toEqual([
      'delegation',
      'claim',
      'vehicle_km',
      'vehicle',
      'planner_transfer',
      'carrier',
      'document_verification',
      'guarantee',
      'user',
      'settings',
    ]);
    expect(new Set(LIVE_TOPICS).size).toBe(LIVE_TOPICS.length);
    expect(LIVE_TOPICS.filter((t) => !/^[a-z]+(_[a-z]+)*$/.test(t))).toEqual([]);
  });

  it('isLiveTopic accepts only list members', () => {
    for (const t of LIVE_TOPICS) expect(isLiveTopic(t)).toBe(true);
    for (const s of ['', 'Delegation', 'delegations', 'toString', '__proto__', 'claim ']) {
      expect(isLiveTopic(s)).toBe(false);
    }
  });
});

describe('stream constants', () => {
  it('names the two events and the tab id header', () => {
    expect(LIVE_STREAM_EVENTS).toEqual({ ready: 'ready', invalidate: 'invalidate' });
    expect(LIVE_TAB_ID_HEADER).toBe('X-Tab-Id');
  });
});

describe('packaging', () => {
  it('the barrel exports the live constants', () => {
    expect(shared.LIVE_TOPICS).toBe(LIVE_TOPICS);
    expect(shared.isLiveTopic).toBe(isLiveTopic);
    expect(shared.LIVE_STREAM_EVENTS).toBe(LIVE_STREAM_EVENTS);
    expect(shared.LIVE_TAB_ID_HEADER).toBe(LIVE_TAB_ID_HEADER);
  });

  it('live.ts has no imports at all — the web bundle and the api both load it', () => {
    const source = readFileSync(resolve(__dirname, '../src/constants/live.ts'), 'utf8');
    expect(source.split(/\r?\n/).filter((line) => /^\s*import\s/.test(line))).toEqual([]);
    expect(source).not.toMatch(/\brequire\(/);
  });
});
