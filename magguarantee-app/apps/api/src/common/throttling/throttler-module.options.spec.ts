// Wiring of the throttler storage (docs/35 §6, stage 1b): the global
// ThrottlerModule hands OUR InMemoryThrottlerStorage to every throttling guard
// (one instance per app, never one per process), the object-form options keep
// the guards' common options and 429 message exactly as the plain array did,
// and Nest stops the sweep on `app.close()`.

// `AppModule` evaluates `ConfigModule.forRoot({ validate: validateEnv })` at
// import time; the unit-test job has no `.env`. Only the module metadata matters
// here — pass the raw env through (same as endpoint-permissions.spec.ts).
jest.mock('../../config/env.schema', () => ({
  ...jest.requireActual<object>('../../config/env.schema'),
  validateEnv: (raw: Record<string, unknown>): Record<string, unknown> => raw,
}));

import type { DynamicModule, ExecutionContext, FactoryProvider, Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  ThrottlerException,
  ThrottlerGuard,
  ThrottlerModule,
  getOptionsToken,
  getStorageToken,
  throttlerMessage,
} from '@nestjs/throttler';

import { AppModule } from '../../app.module';
import { AuthRateLimitGuard } from '../../modules/auth/guards/auth-rate-limit.guard';
import { BugbotHandoffThrottlerGuard } from '../../modules/integrations/bugbot/bugbot-handoff-throttler.guard';
import { InMemoryThrottlerStorage } from './in-memory-throttler.storage';
import { buildThrottlerModuleOptions, throttlerModule } from './throttler-module.options';
import { GLOBAL_THROTTLERS, UserOrIpThrottlerGuard } from './user-or-ip-throttler.guard';

const THROTTLING_GUARDS = [UserOrIpThrottlerGuard, AuthRateLimitGuard, BugbotHandoffThrottlerGuard] as const;

/** `storageService` / `commonOptions` are protected on ThrottlerGuard. */
function protectedField(guard: ThrottlerGuard, field: 'storageService' | 'commonOptions'): unknown {
  const value: unknown = Reflect.get(guard, field);
  return value;
}

function compile(module: DynamicModule = throttlerModule()): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [module],
    providers: [...THROTTLING_GUARDS],
  }).compile();
}

class FixtureController {
  list(): void {}
}

function contextFor(sub: string): ExecutionContext {
  const req = { ip: '10.0.0.1', headers: { 'user-agent': 'jest' }, user: { sub } };
  const res = { header: jest.fn() };
  return {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getClass: () => FixtureController,
    getHandler: () => FixtureController.prototype.list,
  } as unknown as ExecutionContext;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('throttler wiring (DI)', () => {
  it('all three guards receive the same storage, and it is InMemoryThrottlerStorage', async () => {
    const moduleRef = await compile();
    try {
      const storage: unknown = moduleRef.get(getStorageToken());
      expect(storage).toBeInstanceOf(InMemoryThrottlerStorage);
      for (const guard of THROTTLING_GUARDS) {
        expect(protectedField(moduleRef.get(guard), 'storageService')).toBe(storage);
      }
    } finally {
      await moduleRef.close();
    }
  });

  it('one storage per app instance: two apps never share counters', async () => {
    const first = await compile();
    const second = await compile();
    try {
      const a = first.get<InMemoryThrottlerStorage>(getStorageToken());
      const b = second.get<InMemoryThrottlerStorage>(getStorageToken());
      expect(a).not.toBe(b);

      await a.increment('k', 60_000, 10, 60_000, 'default');
      expect(a.size).toBe(1);
      expect(b.size).toBe(0);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('object-form options: the same common options and 429 message as the plain array', async () => {
    const moduleRef = await compile(throttlerModule([{ ttl: 60_000, limit: 1 }]));
    const arrayForm = new UserOrIpThrottlerGuard([{ ttl: 60_000, limit: 1 }], new InMemoryThrottlerStorage(), new Reflector());
    try {
      await moduleRef.init(); // runs ThrottlerGuard.onModuleInit
      await arrayForm.onModuleInit();
      const guard = moduleRef.get(UserOrIpThrottlerGuard);

      // No skipIf / ignoreUserAgents / setHeaders, the guard's own tracker and key.
      const expected = { getTracker: expect.any(Function), generateKey: expect.any(Function) };
      expect(protectedField(guard, 'commonOptions')).toEqual(expected);
      expect(protectedField(arrayForm, 'commonOptions')).toEqual(expected);

      expect(await guard.canActivate(contextFor('u-1'))).toBe(true); // a user-agent is not ignored
      const refused: unknown = await guard.canActivate(contextFor('u-1')).catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(ThrottlerException);
      expect((refused as ThrottlerException).message).toBe(throttlerMessage);
    } finally {
      (protectedField(arrayForm, 'storageService') as InMemoryThrottlerStorage).onApplicationShutdown();
      await moduleRef.close();
    }
  });

  it('Nest calls onApplicationShutdown on the storage at app.close(): the sweep stops', async () => {
    const shutdown = jest.spyOn(InMemoryThrottlerStorage.prototype, 'onApplicationShutdown');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    const moduleRef = await compile();
    const storage: unknown = moduleRef.get(getStorageToken());

    await moduleRef.close();

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(shutdown.mock.contexts[0]).toBe(storage);
    expect(clearIntervalSpy).toHaveBeenCalled();
  });
});

describe('AppModule', () => {
  function throttlerImport(): DynamicModule {
    const imports: unknown = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule);
    const found = (Array.isArray(imports) ? imports : []).filter(
      (m): m is DynamicModule =>
        typeof m === 'object' && m !== null && (m as Partial<DynamicModule>).module === ThrottlerModule,
    );
    expect(found).toHaveLength(1);
    return found[0] as DynamicModule;
  }

  function optionsFactory(module: DynamicModule): FactoryProvider<unknown> {
    const provider = (module.providers ?? []).find(
      (p: Provider): p is FactoryProvider<unknown> =>
        typeof p === 'object' && 'provide' in p && p.provide === getOptionsToken() && 'useFactory' in p,
    );
    // Built by a factory — i.e. per app instance, not once at import time.
    expect(provider).toBeDefined();
    return provider as FactoryProvider<unknown>;
  }

  it('imports the ThrottlerModule of throttlerModule(): GLOBAL_THROTTLERS + a fresh storage per app', async () => {
    const factory = optionsFactory(throttlerImport());

    const first: unknown = await factory.useFactory();
    const second: unknown = await factory.useFactory();
    try {
      for (const options of [first, second]) {
        expect(Array.isArray(options)).toBe(false);
        expect(options).toEqual({ throttlers: GLOBAL_THROTTLERS, storage: expect.any(InMemoryThrottlerStorage) });
      }
      expect((first as { storage: unknown }).storage).not.toBe((second as { storage: unknown }).storage);
    } finally {
      for (const options of [first, second]) {
        (options as { storage: InMemoryThrottlerStorage }).storage.onApplicationShutdown();
      }
    }
  });

  it('buildThrottlerModuleOptions copies the throttlers (ThrottlerGuard sorts them in place)', () => {
    const options = buildThrottlerModuleOptions();
    try {
      expect(options.throttlers).not.toBe(GLOBAL_THROTTLERS);
      expect(options.throttlers).toEqual(GLOBAL_THROTTLERS);
    } finally {
      (options.storage as InMemoryThrottlerStorage).onApplicationShutdown();
    }
  });
});
