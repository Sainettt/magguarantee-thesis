import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';

import type { LiveTopic as LiveTopicName } from '@magguarantee/shared';

import { LIVE_TOPICS_METADATA_KEY } from './live.constants';

/**
 * `@LiveTopic(...)` / `@NoLiveTopic()` — what a mutating route tells the live
 * stream (docs/35 decision 8, docs/13 «Live updates»).
 *
 * Rule for a new POST / PUT / PATCH / DELETE route: if it changes data any
 * staff screen shows, name the topic(s) of the data it changes — cascades into
 * another domain included (deleting a vehicle cancels its pending planista
 * transfer → `planner_transfer` too). Derived views (fleet boards, Kontrola,
 * the watchdog board, dashboards) are the web's mapping of each topic, not the
 * route's business. Otherwise mark it `@NoLiveTopic('why')`. The coverage spec
 * (`live-topic-coverage.spec.ts`) fails on a mutating route with neither.
 *
 * Both write ONE metadata key (the empty list is the `@NoLiveTopic` sentinel),
 * so a handler-level decorator overrides a class-level one — resolved like
 * `@Audit`: `getAllAndOverride([handler, class])`. Two of them on the SAME
 * level throw at import time: the second would silently win otherwise.
 * On a GET route they would never publish; the coverage spec forbids them there.
 */
export const LiveTopic = (
  ...topics: [LiveTopicName, ...LiveTopicName[]]
): MethodDecorator & ClassDecorator => liveTopicMetadata(Object.freeze([...topics]));

/**
 * The route changes nothing a staff screen shows (sign-in plumbing, a
 * read-only POST, a cache refill …). `reason` is documentation for the reader;
 * it is not stored.
 */
export const NoLiveTopic = (_reason?: string): MethodDecorator & ClassDecorator =>
  liveTopicMetadata(NO_LIVE_TOPICS);

/** The `@NoLiveTopic` sentinel. */
const NO_LIVE_TOPICS: readonly LiveTopicName[] = Object.freeze([]);

function liveTopicMetadata(value: readonly LiveTopicName[]): MethodDecorator & ClassDecorator {
  return (target: object, key?: string | symbol, descriptor?: PropertyDescriptor): void => {
    // Method decorator → metadata on the handler function (like SetMetadata);
    // class decorator → on the class.
    const holder = (descriptor ? descriptor.value : target) as object;
    if (Reflect.hasOwnMetadata(LIVE_TOPICS_METADATA_KEY, holder)) {
      const where = key === undefined ? describeTarget(target) : `${describeTarget(target)}.${String(key)}`;
      // Decoration-time programming error (fails the import, so every spec and
      // the boot) — not a request path, hence not an HttpException.
      throw new Error(`${where}: @LiveTopic / @NoLiveTopic declared twice on the same level`);
    }
    Reflect.defineMetadata(LIVE_TOPICS_METADATA_KEY, value, holder);
  };
}

function describeTarget(target: object): string {
  if (typeof target === 'function') return target.name;
  const ctor = (target as { constructor?: { name?: string } }).constructor;
  return ctor?.name ?? 'anonymous';
}

/**
 * The topics a request to this handler publishes on success: the handler's
 * declaration, else the class's. `undefined` = undecorated, `[]` =
 * `@NoLiveTopic`. Used by `LiveTopicInterceptor` and the coverage spec.
 */
export function resolveLiveTopics(
  reflector: Reflector,
  targets: Parameters<Reflector['getAllAndOverride']>[1],
): readonly LiveTopicName[] | undefined {
  return reflector.getAllAndOverride<readonly LiveTopicName[] | undefined>(
    LIVE_TOPICS_METADATA_KEY,
    targets,
  );
}

/** {@link resolveLiveTopics} for an execution context. */
export function liveTopicsOf(
  reflector: Reflector,
  context: ExecutionContext,
): readonly LiveTopicName[] | undefined {
  return resolveLiveTopics(reflector, [context.getHandler(), context.getClass()]);
}
