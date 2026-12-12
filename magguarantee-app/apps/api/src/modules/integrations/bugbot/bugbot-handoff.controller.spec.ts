// HTTP contract of `GET /api/v1/integrations/bugbot/handoff`
// (docs/13-api-design.md#external-integrations): exact path, 200 + no-store,
// query validation (400), 401 / 403 / 404, no `@Audit`, and the throttling
// split — global per-user bucket untouched, the handoff's own per-user bucket
// on top.
//
// The guard chain mirrors app.guards.ts: auth → UserOrIpThrottlerGuard →
// PermissionsGuard as APP_GUARDs (with the app's GLOBAL_THROTTLERS), then the
// controller's own BugbotHandoffThrottlerGuard. PermissionsGuard denies by default, so the
// 200s below also prove the route's `@AuthenticatedOnly`. The real
// service signs with a key pair generated for this run.

import 'reflect-metadata';

import { generateKeyPairSync } from 'node:crypto';

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { RoleSchema } from '@magguarantee/shared';

import { AUDIT_METADATA_KEY } from '../../../common/audit/audit.constants';
import { ProblemDetailsFilter } from '../../../common/errors/problem-details.filter';
import { throttlerModule } from '../../../common/throttling/throttler-module.options';
import { USER_RATE_LIMIT } from '../../../common/throttling/throttling.constants';
import { UserOrIpThrottlerGuard } from '../../../common/throttling/user-or-ip-throttler.guard';
import type { Env } from '../../../config/env.schema';
import { AUTHENTICATED_ONLY_KEY, PERMISSIONS_METADATA_KEY } from '../../auth/auth.constants';
import { AUTHENTICATED_ONLY_MIN_REASON_LENGTH } from '../../auth/decorators/authenticated-only.decorator';
import { PermissionsGuard } from '../../auth/guards/permissions.guard';
import { makeAuthUser } from '../../../common/testing/make-auth-user';
import { BugbotHandoffThrottlerGuard } from './bugbot-handoff-throttler.guard';
import {
  BUGBOT_HANDOFF_RATE_LIMIT,
  BUGBOT_HANDOFF_THROTTLER_NAME,
} from './bugbot-handoff.constants';
import { BugbotHandoffController } from './bugbot-handoff.controller';
import { BugbotHandoffService } from './bugbot-handoff.service';

/** Stand-in for the global JwtAuthGuard: `x-test-role` header ⇒ authenticated. */
@Injectable()
class HeaderAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    const role = RoleSchema.safeParse(req.headers['x-test-role']);
    if (!role.success) throw new UnauthorizedException();
    req.user = makeAuthUser(role.data, {
      sub: req.headers['x-test-user'] ?? 'u-1',
      login: 'u',
      email: 'u@example.com',
      name: 'U',
      mustChangePassword: false,
    });
    return true;
  }
}

const KEYS = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function makeConfig(enabled: boolean): ConfigService<Env, true> {
  const values: Partial<Record<keyof Env, unknown>> = enabled
    ? {
        BUGBOT_URL: 'https://bugbot.example.test',
        BUGBOT_PROJECT_SLUG: 'magguarantee',
        BUGBOT_HANDOFF_KID: 'mg-test',
        BUGBOT_HANDOFF_PRIVATE_KEY: KEYS.privateKey,
      }
    : { BUGBOT_PROJECT_SLUG: 'magguarantee' };
  return { get: (key: keyof Env) => values[key] } as unknown as ConfigService<Env, true>;
}

async function boot(enabled: boolean): Promise<INestApplication> {
  // The service logs at construction (before `logger: false` below applies).
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    // Same builder as app.module.ts: GLOBAL_THROTTLERS + our storage.
    imports: [throttlerModule()],
    controllers: [BugbotHandoffController],
    providers: [
      { provide: BugbotHandoffService, useValue: new BugbotHandoffService(makeConfig(enabled)) },
      { provide: APP_GUARD, useClass: HeaderAuthGuard },
      { provide: APP_GUARD, useClass: UserOrIpThrottlerGuard },
      { provide: APP_GUARD, useClass: PermissionsGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.init();
  return app;
}

function claimsOf(url: string): Record<string, unknown> {
  const token = new URL(url).searchParams.get('token') ?? '';
  return new JwtService({}).verify<Record<string, unknown>>(token, {
    publicKey: KEYS.publicKey,
    algorithms: ['ES256'],
    audience: 'bugbot',
    issuer: 'magguarantee',
  });
}

describe('BugbotHandoffController (HTTP)', () => {
  const path = '/api/v1/integrations/bugbot/handoff';
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot(true);
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['admin', 'pracownik', 'opiekun', 'planista', 'dyspozytor', 'przewoznik', 'eksport', 'weryfikator'])(
    '200 for %s with a bug report, no-store, defaults kind=bug locale=pl',
    async (role) => {
      const res = await request(app.getHttpServer()).get(path).set('x-test-role', role).expect(200);

      expect(Object.keys(res.body)).toEqual(['url']);
      expect(res.body.url).toMatch(/^https:\/\/bugbot\.example\.test\/p\/magguarantee\/auth\/callback\?token=/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(claimsOf(res.body.url)).toEqual(
        expect.objectContaining({ kind: 'bug', locale: 'pl', roles: [role] }),
      );
    },
  );

  it('passes kind and locale from the query', async () => {
    const res = await request(app.getHttpServer())
      .get(`${path}?kind=idea&locale=en`)
      .set('x-test-role', 'admin')
      .expect(200);

    expect(claimsOf(res.body.url)).toEqual(expect.objectContaining({ kind: 'idea', locale: 'en' }));
  });

  it.each(['pracownik', 'opiekun', 'przewoznik'])('403 for kind=idea as %s', async (role) => {
    const res = await request(app.getHttpServer())
      .get(`${path}?kind=idea`)
      .set('x-test-role', role)
      .expect(403);

    expect(res.body.type).toBe('/problems/forbidden');
    expect(res.body).not.toHaveProperty('url');
  });

  it('401 without authentication', async () => {
    await request(app.getHttpServer()).get(path).expect(401);
  });

  it.each(['kind=feature', 'locale=de', 'kind=', 'token=abc', 'sub=someone-else'])(
    '400 on an invalid query (%s)',
    async (qs) => {
      const res = await request(app.getHttpServer())
        .get(`${path}?${qs}`)
        .set('x-test-role', 'admin')
        .expect(400);

      expect(res.body.type).toBe('/problems/validation');
    },
  );

  it('keeps the global per-user limit and adds its own per-user one', async () => {
    const res = await request(app.getHttpServer()).get(path).set('x-test-role', 'admin').expect(200);

    // The global guard did not pick up a 10/min override for this route…
    expect(res.headers['x-ratelimit-limit']).toBe(String(USER_RATE_LIMIT));
    // …and the per-user bucket is there on top.
    expect(res.headers[`x-ratelimit-limit-${BUGBOT_HANDOFF_THROTTLER_NAME}`]).toBe(
      String(BUGBOT_HANDOFF_RATE_LIMIT.limit),
    );
  });

  it('counts the per-user bucket per user, not per IP', async () => {
    const remaining = async (userId: string): Promise<number> => {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('x-test-role', 'admin')
        .set('x-test-user', userId)
        .expect(200);
      return Number(res.headers[`x-ratelimit-remaining-${BUGBOT_HANDOFF_THROTTLER_NAME}`]);
    };

    const first = await remaining('per-user-a');
    expect(await remaining('per-user-a')).toBe(first - 1);
    // Same client IP (supertest), different user → a fresh bucket.
    expect(await remaining('per-user-b')).toBe(first);
  });

  it('counts the global bucket per user too (guard after auth), not per IP', async () => {
    const globalRemaining = async (userId: string): Promise<number> => {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('x-test-role', 'admin')
        .set('x-test-user', userId)
        .expect(200);
      return Number(res.headers['x-ratelimit-remaining']);
    };

    expect(await globalRemaining('global-user-a')).toBe(USER_RATE_LIMIT - 1);
    expect(await globalRemaining('global-user-a')).toBe(USER_RATE_LIMIT - 2);
    // Same client IP (supertest), different user → a fresh global bucket.
    expect(await globalRemaining('global-user-b')).toBe(USER_RATE_LIMIT - 1);
  });

  it('carries @AuthenticatedOnly with a reason, no @Audit, no @RequirePermission and no @Throttle override; mounts the per-user guard', () => {
    const reflector = new Reflector();
    const handler = BugbotHandoffController.prototype.createHandoff;
    // Session-only (docs/25 B5): every role may report a bug; kind=idea is a
    // service capability, not a route permission.
    const reason: unknown = reflector.getAllAndOverride(AUTHENTICATED_ONLY_KEY, [handler, BugbotHandoffController]);
    expect(typeof reason).toBe('string');
    expect(String(reason).trim().length).toBeGreaterThanOrEqual(AUTHENTICATED_ONLY_MIN_REASON_LENGTH);
    for (const target of [handler, BugbotHandoffController]) {
      expect(reflector.get(AUDIT_METADATA_KEY, target)).toBeUndefined();
      expect(reflector.get(PERMISSIONS_METADATA_KEY, target)).toBeUndefined();
      expect(reflector.get('THROTTLER:LIMITdefault', target)).toBeUndefined();
      expect(reflector.get('THROTTLER:TTLdefault', target)).toBeUndefined();
    }
    expect(reflector.get(GUARDS_METADATA, BugbotHandoffController)).toEqual([BugbotHandoffThrottlerGuard]);
  });

  describe('integration not configured', () => {
    let offApp: INestApplication;

    beforeAll(async () => {
      offApp = await boot(false);
    });

    afterAll(async () => {
      await offApp.close();
    });

    it('404 as ProblemDetails', async () => {
      const res = await request(offApp.getHttpServer()).get(path).set('x-test-role', 'admin').expect(404);

      expect(res.body.type).toBe('/problems/not-found');
      expect(res.body.status).toBe(404);
    });

    it('still 401 without authentication', async () => {
      await request(offApp.getHttpServer()).get(path).expect(401);
    });
  });
});
