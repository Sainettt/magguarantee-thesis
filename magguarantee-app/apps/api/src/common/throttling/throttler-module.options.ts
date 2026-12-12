import type { DynamicModule } from '@nestjs/common';
import { ThrottlerModule, type ThrottlerModuleOptions, type ThrottlerOptions } from '@nestjs/throttler';

import { InMemoryThrottlerStorage } from './in-memory-throttler.storage';
import { GLOBAL_THROTTLERS } from './user-or-ip-throttler.guard';

/** The object form of `ThrottlerModuleOptions` — the only one that takes a `storage`. */
export type ThrottlerModuleObjectOptions = Exclude<ThrottlerModuleOptions, ThrottlerOptions[]>;

/**
 * Options of the global ThrottlerModule: the throttlers plus OUR storage
 * (in-memory-throttler.storage.ts — not the library's ThrottlerStorageService,
 * docs/35 §6). Only `throttlers` and `storage` are set: `ThrottlerGuard` then
 * builds the same module-wide common options as with the plain-array form
 * (no skipIf / ignoreUserAgents / setHeaders, its own getTracker / generateKey)
 * and keeps the library's 429 message, which the custom guards rely on.
 *
 * The array is copied: `ThrottlerGuard.onModuleInit` sorts it in place.
 */
export function buildThrottlerModuleOptions(
  throttlers: readonly ThrottlerOptions[] = GLOBAL_THROTTLERS,
): ThrottlerModuleObjectOptions {
  return { throttlers: [...throttlers], storage: new InMemoryThrottlerStorage() };
}

/**
 * The global ThrottlerModule of the app (app.module.ts) and of the specs that
 * mirror it. `forRootAsync` with a factory, not `forRoot(options)`: `forRoot`
 * runs once, when the `@Module` decorator is evaluated, so every app built from
 * the same module class (e2e / HTTP specs) would share one storage and its
 * counters. The factory runs once per app instance.
 */
export function throttlerModule(throttlers?: readonly ThrottlerOptions[]): DynamicModule {
  return ThrottlerModule.forRootAsync({
    useFactory: () => buildThrottlerModuleOptions(throttlers),
  });
}
