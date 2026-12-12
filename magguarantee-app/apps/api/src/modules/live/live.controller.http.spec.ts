// `GET /api/v1/live/stream` over real HTTP behind the app's global guard chain
// (app.guards.ts: JwtAuthGuard → UserOrIpThrottlerGuard → PermissionsGuard)
// with the REAL `JwtAccessStrategy` (passport-jwt verifies a signed token,
// `validate` builds `req.user` from a fake user row) and the REAL LiveModule
// (bus, interceptor, controller). docs/35 §4.1, decisions 2, 9, 11, 14.
//
//  - staff → 200, SSE headers, `event: ready` first;
//  - a mutation by another tab → `event: invalidate` with its topics + origin;
//  - przewoznik → 403, no token → 401 (ProblemDetails);
//  - the server ends the stream at the token's `exp` (Bearer and cookie);
//  - `app.close()` ends open streams instead of hanging.

import 'reflect-metadata';

import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Controller, HttpCode, HttpStatus, INestApplication, Logger, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';

import type { Role } from '@magguarantee/shared';

import { GLOBAL_GUARDS } from '../../app.guards';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { throttlerModule } from '../../common/throttling/throttler-module.options';
import { rateLimitBySubject } from '../../common/throttling/user-or-ip-throttler.guard';
import { COOKIE_ACCESS } from '../auth/auth.constants';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import type { UserRow } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { LiveModule } from './live.module';
import { LiveTopic } from './live-topic.decorator';

const SECRET = 'a'.repeat(32);
const NOW = new Date('2026-11-10T09:00:00.000Z');
const TAB = '9b2c4b0e-3f63-4d0e-9c55-2b8f3e0a7d11';
const STREAM = '/api/v1/live/stream';

function userRow(id: string, role: Role): UserRow {
  return {
    id,
    login: id,
    email: `${id}@example.com`,
    passwordHash: 'hash',
    role,
    name: id,
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    authProvider: 'local',
    managedBy: 'local',
    googleSub: null,
    magspaceEmployeeId: null,
    directorySyncedAt: null,
    roleOverride: null,
    lider: false,
    extraPermissions: [],
    deniedPermissions: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

const USERS: Record<string, UserRow> = {
  eksport: userRow('eksport', 'eksport'),
  weryfikator: userRow('weryfikator', 'weryfikator'),
  przewoznik: userRow('przewoznik', 'przewoznik'),
  // A staff user whose stream right was revoked per user (B6 denial).
  'eksport-denied': { ...userRow('eksport-denied', 'eksport'), deniedPermissions: ['live.subscribe'] },
};

/** A mutating route of "another tab" — its success must reach the stream. */
@Controller('fixture')
class FixtureMutationController {
  @Post('mark-ready')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('delegations.mark_ready')
  @LiveTopic('delegation')
  markReady(): { ok: true } {
    return { ok: true };
  }
}

const jwt = new JwtService({ secret: SECRET });
function token(userId: string, expiresInSec = 600): string {
  const row = USERS[userId];
  if (!row) throw new Error(`no fixture user ${userId}`);
  return jwt.sign({ sub: row.id, role: row.role }, { expiresIn: expiresInSec });
}

async function boot(): Promise<{ app: INestApplication; port: number }> {
  Logger.overrideLogger(false);
  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      throttlerModule([{ ttl: 60_000, limit: rateLimitBySubject({ user: 1000, ip: 1000 }) }]),
      LiveModule,
    ],
    controllers: [FixtureMutationController],
    providers: [
      JwtAccessStrategy,
      { provide: ConfigService, useValue: { get: (key: string) => (key === 'JWT_ACCESS_SECRET' ? SECRET : undefined) } },
      { provide: UsersService, useValue: { findById: async (id: string) => USERS[id] ?? null } },
      ...GLOBAL_GUARDS.map((guard) => ({ provide: APP_GUARD, useClass: guard })),
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  return { app, port };
}

/** A raw streaming GET: resolves on the response head, buffers the body. */
interface OpenStream {
  res: IncomingMessage;
  body: () => string;
  /** Resolves once the body contains `text` (rejects after `ms`). */
  waitFor: (text: string, ms?: number) => Promise<void>;
  /** Resolves when the server ends the response. */
  ended: Promise<void>;
  close: () => void;
}

function openStream(port: number, headers: Record<string, string>): Promise<OpenStream> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: STREAM, headers }, (res) => {
      let buffer = '';
      const listeners = new Set<() => void>();
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        for (const l of [...listeners]) l();
      });
      const ended = new Promise<void>((done) => res.on('end', () => done()));
      resolve({
        res,
        body: () => buffer,
        ended,
        close: () => req.destroy(),
        waitFor: (text, ms = 2_000) =>
          new Promise<void>((done, fail) => {
            if (buffer.includes(text)) return done();
            const timer = setTimeout(() => {
              listeners.delete(check);
              fail(new Error(`timed out waiting for ${JSON.stringify(text)}; got ${JSON.stringify(buffer)}`));
            }, ms);
            const check = (): void => {
              if (!buffer.includes(text)) return;
              clearTimeout(timer);
              listeners.delete(check);
              done();
            };
            listeners.add(check);
          }),
      });
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      // A destroyed request after the test is done is expected.
      if (err.code !== 'ECONNRESET') reject(err);
    });
  });
}

const READY = 'event: ready\ndata: {}\n\n';

describe('GET /live/stream (HTTP, real guard chain)', () => {
  let app: INestApplication;
  let port: number;

  beforeAll(async () => {
    ({ app, port } = await boot());
  });

  afterAll(async () => {
    await app.close();
  });

  it('staff: 200, SSE headers, the ready frame first', async () => {
    const stream = await openStream(port, { Authorization: `Bearer ${token('eksport')}` });
    try {
      expect(stream.res.statusCode).toBe(200);
      expect(stream.res.headers['content-type']).toBe('text/event-stream');
      expect(stream.res.headers['cache-control']).toBe('no-cache, no-transform');
      expect(stream.res.headers['x-accel-buffering']).toBe('no');
      expect(stream.res.headers.connection).toBe('keep-alive');
      await stream.waitFor(READY);
      expect(stream.body().startsWith(READY)).toBe(true);
    } finally {
      stream.close();
    }
  });

  it('a mutation in another tab reaches the stream as an invalidate frame with its origin', async () => {
    const stream = await openStream(port, { Authorization: `Bearer ${token('eksport')}` });
    try {
      await stream.waitFor(READY);

      await request(app.getHttpServer())
        .post('/api/v1/fixture/mark-ready')
        .set('Authorization', `Bearer ${token('eksport')}`)
        .set('X-Tab-Id', TAB)
        .expect(200);

      await stream.waitFor('event: invalidate');
      expect(stream.body()).toBe(
        `${READY}event: invalidate\ndata: ${JSON.stringify({ topics: ['delegation'], origin: TAB })}\n\n`,
      );
    } finally {
      stream.close();
    }
  });

  it('a refused mutation (403) sends nothing', async () => {
    const stream = await openStream(port, { Authorization: `Bearer ${token('weryfikator')}` });
    try {
      await stream.waitFor(READY);

      await request(app.getHttpServer())
        .post('/api/v1/fixture/mark-ready')
        .set('Authorization', `Bearer ${token('weryfikator')}`)
        .expect(403);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(stream.body()).toBe(READY);
    } finally {
      stream.close();
    }
  });

  it('przewoznik → 403 ProblemDetails, no stream', async () => {
    const res = await request(app.getHttpServer())
      .get(STREAM)
      .set('Authorization', `Bearer ${token('przewoznik')}`)
      .expect(403);

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual(expect.objectContaining({ type: '/problems/forbidden', status: 403 }));
  });

  it('a staff user with live.subscribe revoked (B6) → 403', async () => {
    await request(app.getHttpServer())
      .get(STREAM)
      .set('Authorization', `Bearer ${token('eksport-denied')}`)
      .expect(403);
  });

  it('no token → 401 ProblemDetails', async () => {
    const res = await request(app.getHttpServer()).get(STREAM).expect(401);
    expect(res.body).toEqual(expect.objectContaining({ type: '/problems/unauthorized', status: 401 }));
  });

  it.each([
    ['Bearer header', (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` })],
    ['mt_access cookie', (t: string): Record<string, string> => ({ Cookie: `${COOKIE_ACCESS}=${t}` })],
  ])('the server ends the stream at the token exp (%s)', async (_label, headers) => {
    // exp = now + 1 s (whole seconds) → the end comes within ~0–1 s.
    const stream = await openStream(port, headers(token('weryfikator', 1)));
    expect(stream.res.statusCode).toBe(200);

    await stream.ended;

    expect(stream.body()).toBe(READY);
  });
});

describe('GET /live/stream — application shutdown', () => {
  it('app.close() ends an open stream and resolves (no hang)', async () => {
    const { app, port } = await boot();
    const stream = await openStream(port, { Authorization: `Bearer ${token('eksport')}` });
    await stream.waitFor(READY);

    await app.close();
    await stream.ended;

    expect(stream.body()).toBe(READY);
  });
});
