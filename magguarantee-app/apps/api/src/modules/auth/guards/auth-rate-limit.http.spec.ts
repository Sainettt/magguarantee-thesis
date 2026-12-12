// HTTP-level check of `@AuthRateLimit` behind the app's real global guard chain
// (app.guards.ts: JwtAuthGuard → UserOrIpThrottlerGuard → PermissionsGuard):
//  - the guard resolves through DI from the global ThrottlerModule;
//  - the global throttler really skips the route (its anonymous limit here is
//    3, yet 5 sign-ins with one login pass);
//  - the 429 keeps the ProblemDetails body and the rate-limit headers.

import 'reflect-metadata';

import { Body, Controller, HttpCode, HttpStatus, INestApplication, Logger, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { GLOBAL_GUARDS } from '../../../app.guards';
import { ProblemDetailsFilter } from '../../../common/errors/problem-details.filter';
import { throttlerModule } from '../../../common/throttling/throttler-module.options';
import { rateLimitBySubject } from '../../../common/throttling/user-or-ip-throttler.guard';
import { AuthRateLimit } from '../decorators/auth-rate-limit.decorator';
import { Public } from '../decorators/public.decorator';

const GLOBAL_ANONYMOUS_LIMIT = 3;
const LOGIN_LIMIT = 5;

@Controller('auth')
class FixtureAuthController {
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit({ limit: LOGIN_LIMIT, ttl: 60_000 }, 'login')
  login(@Body() body: unknown): { ok: true; echoed: boolean } {
    return { ok: true, echoed: body !== undefined };
  }
}

describe('@AuthRateLimit behind the global guard chain (HTTP)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    const moduleRef = await Test.createTestingModule({
      // Same builder as app.module.ts (our storage, object-form options).
      imports: [
        throttlerModule([
          {
            ttl: 60_000,
            limit: rateLimitBySubject({ user: GLOBAL_ANONYMOUS_LIMIT, ip: GLOBAL_ANONYMOUS_LIMIT }),
          },
        ]),
      ],
      controllers: [FixtureAuthController],
      providers: GLOBAL_GUARDS.map((guard) => ({ provide: APP_GUARD, useClass: guard })),
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const login = (value: string): request.Test =>
    request(app.getHttpServer()).post('/api/v1/auth/login').send({ login: value, password: 'x' });

  it(`lets one login through ${LOGIN_LIMIT} times (past the global anonymous ${GLOBAL_ANONYMOUS_LIMIT}), then 429 as ProblemDetails`, async () => {
    for (let i = 0; i < LOGIN_LIMIT; i++) {
      const ok = await login('jan.kowalski').expect(200);
      expect(ok.headers['x-ratelimit-limit']).toBe(String(LOGIN_LIMIT));
      expect(ok.headers['x-ratelimit-limit-auth-ip']).toBe(String(LOGIN_LIMIT * 10));
    }

    const res = await login('jan.kowalski').expect(429);

    expect(res.body).toEqual(
      expect.objectContaining({ type: '/problems/rate-limit', title: 'Too Many Requests', status: 429 }),
    );
    expect(res.headers['retry-after']).toEqual(expect.any(String));
  });

  it('a colleague on the same IP signs in while that login is blocked', async () => {
    await login('anna.nowak').expect(200);
  });
});
