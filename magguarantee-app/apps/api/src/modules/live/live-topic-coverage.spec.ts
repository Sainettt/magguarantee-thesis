// Live-topic coverage (docs/35 decision 8): every mutating route says what it
// tells the live stream. Modelled on `common/audit/audit-coverage.inverse.spec.ts`
// — the same discovery of every controller registered in `AppModule` (Nest's
// own scanner, no provider instantiated, `common/testing/route-discovery.ts`).
//
// Contract:
//   - every POST / PUT / PATCH / DELETE handler resolves to `@LiveTopic(...)`
//     or `@NoLiveTopic()` (handler first, then class — like the interceptor);
//     two on the same level already throw at import time;
//   - no GET handler carries either (it would never publish);
//   - every declared topic is in the shared `LIVE_TOPICS` list.
//
// Adding a mutating route? If it changes data any staff screen shows, give it
// `@LiveTopic(<topics of the data it changes>)`; otherwise
// `@NoLiveTopic('why')`. Rule and topic list: docs/13 «Live updates».

// `AppModule` evaluates `ConfigModule.forRoot({ validate: validateEnv })` at
// import time; the unit-test CI job has no `.env`. Only the module graph
// matters here — pass the raw env through.
jest.mock('../../config/env.schema', () => ({
  ...jest.requireActual<object>('../../config/env.schema'),
  validateEnv: (raw: Record<string, unknown>): Record<string, unknown> => raw,
}));

import type { Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { LIVE_TOPICS, isLiveTopic } from '@magguarantee/shared';

import { AppModule } from '../../app.module';
import {
  discoverControllers,
  isMutating,
  listRoutes,
  type DiscoveredRoute,
} from '../../common/testing/route-discovery';
import { PERMISSIONS_METADATA_KEY } from '../auth/auth.constants';
import { LIVE_TOPICS_METADATA_KEY } from './live.constants';
import { resolveLiveTopics } from './live-topic.decorator';

const reflector = new Reflector();

function describeRoute(r: DiscoveredRoute): string {
  return `${r.key} (${r.controller}.${r.handler})`;
}

function topicsOf(r: DiscoveredRoute): readonly string[] | undefined {
  return resolveLiveTopics(reflector, [r.handlerRef, r.controllerRef]);
}

describe('live-topic coverage — every mutating route declares @LiveTopic or @NoLiveTopic', () => {
  let controllers: Array<Type<unknown>>;
  let routes: DiscoveredRoute[];
  let mutating: DiscoveredRoute[];

  beforeAll(async () => {
    controllers = await discoverControllers(AppModule);
    routes = listRoutes(controllers);
    mutating = routes.filter((r) => isMutating(r.verb));
  });

  // ── discovery sanity: a broken scan must not pass vacuously ──

  it('discovers the controllers and their mutating routes', () => {
    expect(controllers.length).toBeGreaterThanOrEqual(20);
    expect(mutating.length).toBeGreaterThan(50);
    const keys = new Set(routes.map((r) => r.key));
    for (const key of [
      'POST /delegations',
      'POST /delegations/:id/ready',
      'POST /claims',
      'PUT /vehicles/:id/daily-km',
      'POST /auth/login',
      'GET /live/stream',
    ]) {
      expect(keys).toContain(key);
    }
  });

  it('pins a few known decisions (sanity check on metadata resolution)', () => {
    const byKey = new Map(routes.map((r) => [r.key, topicsOf(r)]));
    expect(byKey.get('POST /delegations')).toEqual(['delegation']);
    expect(byKey.get('POST /claims')).toEqual(['claim']);
    expect(byKey.get('POST /auth/login')).toEqual([]);
    expect(byKey.get('POST /claims/preview')).toEqual([]);
    expect(byKey.get('GET /live/stream')).toBeUndefined();
  });

  // ── the contract ──

  it('every POST/PUT/PATCH/DELETE handler resolves to @LiveTopic or @NoLiveTopic', () => {
    const undeclared = mutating.filter((r) => topicsOf(r) === undefined).map(describeRoute);
    // Fix: `@LiveTopic('<topic>', …)` on the handler, or `@NoLiveTopic('why')`.
    expect(undeclared).toEqual([]);
  });

  it('no GET handler carries @LiveTopic / @NoLiveTopic (a GET never publishes)', () => {
    const misplaced = routes
      .filter((r) => !isMutating(r.verb))
      .filter((r) => Reflect.hasOwnMetadata(LIVE_TOPICS_METADATA_KEY, r.handlerRef))
      .map(describeRoute);
    expect(misplaced).toEqual([]);
  });

  it('every declared topic — on handlers and on classes — is in the shared LIVE_TOPICS list', () => {
    const declared: Array<[string, unknown]> = [
      ...routes.map((r): [string, unknown] => [describeRoute(r), topicsOf(r)]),
      ...controllers.map((c): [string, unknown] => [c.name, Reflect.getMetadata(LIVE_TOPICS_METADATA_KEY, c)]),
    ];
    const unknown = declared.flatMap(([where, topics]) =>
      Array.isArray(topics)
        ? topics.filter((t) => typeof t !== 'string' || !isLiveTopic(t)).map((t) => `${where}: ${String(t)}`)
        : [],
    );
    expect(unknown).toEqual([]);
  });

  it('every shared topic has at least one HTTP publisher or is a cron-only topic', () => {
    // `guarantee` is published only by the watchdog cron and its hooks
    // (docs/35 §4.3) — no route writes the episodes directly.
    const CRON_ONLY = new Set(['guarantee']);
    const used = new Set(mutating.flatMap((r) => topicsOf(r) ?? []));
    const orphans = LIVE_TOPICS.filter((t) => !used.has(t) && !CRON_ONLY.has(t));
    expect(orphans).toEqual([]);
    for (const t of CRON_ONLY) expect(used.has(t)).toBe(false);
  });

  it('the stream route itself: GET, live.subscribe, not audited', () => {
    const stream = routes.find((r) => r.key === 'GET /live/stream');
    expect(stream).toBeDefined();
    expect(
      reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS_METADATA_KEY, [
        stream?.handlerRef as () => unknown,
        stream?.controllerRef as Type<unknown>,
      ]),
    ).toEqual(['live.subscribe']);
    expect(stream?.audit).toBeUndefined();
  });
});
