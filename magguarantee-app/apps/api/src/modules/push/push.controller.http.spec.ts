// `/api/v1/push/*` over real HTTP behind the app's global guard chain
// (app.guards.ts: JwtAuthGuard → UserOrIpThrottlerGuard → PermissionsGuard)
// with the REAL `JwtAccessStrategy` (`validate` builds `req.user` from a fake
// user row), the REAL controller, service and validation pipe. The repository
// and the queue producer are fakes; there is no transport here at all — the
// routes only store and queue (docs/35 §4.4, decisions 34, 36, 37).
//
//  - push.subscribe (eksport, weryfikator) → config / subscribe / test;
//  - przewoznik, admin and a B6-denied eksport → 403; no token → 401;
//  - DELETE is session-only: anyone signed in, 204 whatever happened;
//  - push off → config says so, subscribe / test → 404 PUSH_NOT_CONFIGURED;
//  - the shared Zod contract at the edge (host allowlist, keys, strictness).

import 'reflect-metadata';

import { createECDH, randomBytes } from 'node:crypto';

import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';

import { PUSH_NOT_CONFIGURED, type Permission, type Role } from '@magguarantee/shared';

import { GLOBAL_GUARDS } from '../../app.guards';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { throttlerModule } from '../../common/throttling/throttler-module.options';
import { rateLimitBySubject } from '../../common/throttling/user-or-ip-throttler.guard';
import { JwtAccessStrategy } from '../auth/strategies/jwt-access.strategy';
import type { UserRow } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { PushConfig } from './push.config';
import { PushController } from './push.controller';
import { PushNotifierService } from './push-notifier.service';
import { PushRepository } from './push.repository';
import { PushService } from './push.service';

const SECRET = 'a'.repeat(32);
const NOW = new Date('2026-11-12T09:00:00.000Z');
const VAPID_PUBLIC = createECDH('prime256v1').generateKeys('base64url');

function userRow(id: string, role: Role, deniedPermissions: Permission[] = []): UserRow {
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
    deniedPermissions,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

const USERS: Record<string, UserRow> = {
  eksport: userRow('eksport', 'eksport'),
  weryfikator: userRow('weryfikator', 'weryfikator'),
  przewoznik: userRow('przewoznik', 'przewoznik'),
  admin: userRow('admin', 'admin'),
  'eksport-denied': userRow('eksport-denied', 'eksport', ['push.subscribe']),
};

const jwt = new JwtService({ secret: SECRET });
function bearer(userId: string): string {
  const row = USERS[userId];
  if (!row) throw new Error(`no fixture user ${userId}`);
  return `Bearer ${jwt.sign({ sub: row.id, role: row.role }, { expiresIn: 600 })}`;
}

function browserKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH('prime256v1');
  return { p256dh: ecdh.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
}

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/cXk1:APA91bH-abc';
const KEYS = browserKeys();
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';

interface Fakes {
  repo: {
    upsertForUser: jest.Mock;
    deleteOwn: jest.Mock;
    listForUser: jest.Mock;
  };
  enqueueSends: jest.Mock;
}

async function boot(enabled: boolean): Promise<{ app: INestApplication; fakes: Fakes }> {
  Logger.overrideLogger(false);
  const fakes: Fakes = {
    repo: {
      upsertForUser: jest.fn(async () => ({
        row: { id: 'sub-1', locale: 'pl', createdAt: NOW, lastSeenAt: NOW, lastSuccessAt: null },
        evicted: 0,
      })),
      deleteOwn: jest.fn(async () => 0),
      listForUser: jest.fn(async () => [{ id: 'sub-1', locale: 'pl' }]),
    },
    enqueueSends: jest.fn(async () => undefined),
  };
  const vapid = enabled ? { publicKey: VAPID_PUBLIC, privateKey: 'unused', subject: 'mailto:no-reply@example.com' } : null;
  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      throttlerModule([{ ttl: 60_000, limit: rateLimitBySubject({ user: 1000, ip: 1000 }) }]),
    ],
    controllers: [PushController],
    providers: [
      JwtAccessStrategy,
      PushService,
      { provide: PushConfig, useValue: { vapid, enabled } },
      { provide: PushRepository, useValue: fakes.repo },
      { provide: PushNotifierService, useValue: { enqueueSends: fakes.enqueueSends } },
      { provide: ConfigService, useValue: { get: (key: string) => (key === 'JWT_ACCESS_SECRET' ? SECRET : undefined) } },
      { provide: UsersService, useValue: { findById: async (id: string) => USERS[id] ?? null } },
      ...GLOBAL_GUARDS.map((guard) => ({ provide: APP_GUARD, useClass: guard })),
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.init();
  return { app, fakes };
}

describe('/push/* (HTTP, real guard chain) — push on', () => {
  let app: INestApplication;
  let fakes: Fakes;

  beforeAll(async () => {
    ({ app, fakes } = await boot(true));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const http = () => request(app.getHttpServer());

  it.each(['eksport', 'weryfikator'])('%s → GET /push/config 200 with the public key', async (who) => {
    const res = await http().get('/api/v1/push/config').set('Authorization', bearer(who)).expect(200);
    expect(res.body).toEqual({ enabled: true, vapidPublicKey: VAPID_PUBLIC });
  });

  it.each(['przewoznik', 'admin', 'eksport-denied'])('%s → 403 on config, subscribe and test', async (who) => {
    await http().get('/api/v1/push/config').set('Authorization', bearer(who)).expect(403);
    await http()
      .post('/api/v1/push/subscriptions')
      .set('Authorization', bearer(who))
      .send({ endpoint: ENDPOINT, keys: KEYS })
      .expect(403);
    await http().post('/api/v1/push/test').set('Authorization', bearer(who)).expect(403);
    expect(fakes.repo.upsertForUser).not.toHaveBeenCalled();
    expect(fakes.enqueueSends).not.toHaveBeenCalled();
  });

  it('no token → 401 ProblemDetails', async () => {
    const res = await http().get('/api/v1/push/config').expect(401);
    expect(res.body).toEqual(expect.objectContaining({ type: '/problems/unauthorized', status: 401 }));
    await http().delete('/api/v1/push/subscriptions').send({ endpoint: ENDPOINT }).expect(401);
  });

  it('POST /push/subscriptions → 200, upsert for the caller, User-Agent from the header, no credential in the answer', async () => {
    const res = await http()
      .post('/api/v1/push/subscriptions')
      .set('Authorization', bearer('eksport'))
      .set('User-Agent', UA)
      .send({ endpoint: ENDPOINT, keys: { p256dh: `${KEYS.p256dh}=`, auth: KEYS.auth }, locale: 'en' })
      .expect(200);

    expect(res.body).toEqual({
      id: 'sub-1',
      locale: 'pl',
      createdAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
      lastSuccessAt: null,
    });
    expect(fakes.repo.upsertForUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'eksport',
        endpoint: ENDPOINT,
        // padding normalised away by the shared schema
        p256dh: KEYS.p256dh,
        auth: KEYS.auth,
        locale: 'en',
        userAgent: UA,
      }),
    );
  });

  it('locale defaults to pl', async () => {
    await http()
      .post('/api/v1/push/subscriptions')
      .set('Authorization', bearer('weryfikator'))
      .send({ endpoint: ENDPOINT, keys: KEYS })
      .expect(200);
    expect(fakes.repo.upsertForUser).toHaveBeenCalledWith(expect.objectContaining({ locale: 'pl' }));
  });

  it.each<[string, Record<string, unknown>]>([
    ['a host outside the allowlist (SSRF)', { endpoint: 'https://169.254.169.254/latest', keys: KEYS }],
    ['http://', { endpoint: 'http://fcm.googleapis.com/fcm/send/x', keys: KEYS }],
    ['a short p256dh', { endpoint: ENDPOINT, keys: { ...KEYS, p256dh: KEYS.p256dh.slice(0, 40) } }],
    ['an unknown locale', { endpoint: ENDPOINT, keys: KEYS, locale: 'de' }],
    ['a userAgent field in the body', { endpoint: ENDPOINT, keys: KEYS, userAgent: 'x' }],
    ['expirationTime from toJSON()', { endpoint: ENDPOINT, keys: KEYS, expirationTime: null }],
  ])('POST /push/subscriptions with %s → 400, nothing stored', async (_label, body) => {
    const res = await http()
      .post('/api/v1/push/subscriptions')
      .set('Authorization', bearer('eksport'))
      .send(body)
      .expect(400);
    expect(res.body).toEqual(expect.objectContaining({ status: 400 }));
    expect(fakes.repo.upsertForUser).not.toHaveBeenCalled();
  });

  it.each(['eksport', 'przewoznik', 'admin', 'eksport-denied'])(
    'DELETE /push/subscriptions is session-only: %s → 204, scoped to the caller',
    async (who) => {
      await http()
        .delete('/api/v1/push/subscriptions')
        .set('Authorization', bearer(who))
        .send({ endpoint: ENDPOINT })
        .expect(204);
      expect(fakes.repo.deleteOwn).toHaveBeenCalledWith(who, ENDPOINT);
    },
  );

  it('DELETE without an endpoint → 400', async () => {
    await http().delete('/api/v1/push/subscriptions').set('Authorization', bearer('eksport')).send({}).expect(400);
  });

  it('POST /push/test → 202 { queued }', async () => {
    const res = await http().post('/api/v1/push/test').set('Authorization', bearer('weryfikator')).expect(202);
    expect(res.body).toEqual({ queued: 1 });
    expect(fakes.enqueueSends).toHaveBeenCalledWith([
      { subscriptionId: 'sub-1', payload: expect.objectContaining({ url: '/weryfikator', tag: 'push-test' }) },
    ]);
  });
});

describe('/push/* (HTTP) — push off (no VAPID)', () => {
  let app: INestApplication;
  let fakes: Fakes;

  beforeAll(async () => {
    ({ app, fakes } = await boot(false));
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('GET /push/config → { enabled: false, vapidPublicKey: null }', async () => {
    const res = await http().get('/api/v1/push/config').set('Authorization', bearer('eksport')).expect(200);
    expect(res.body).toEqual({ enabled: false, vapidPublicKey: null });
  });

  it('POST /push/subscriptions and /push/test → 404 with the machine code', async () => {
    const sub = await http()
      .post('/api/v1/push/subscriptions')
      .set('Authorization', bearer('eksport'))
      .send({ endpoint: ENDPOINT, keys: KEYS })
      .expect(404);
    const test = await http().post('/api/v1/push/test').set('Authorization', bearer('eksport')).expect(404);

    for (const res of [sub, test]) {
      expect(res.body).toEqual(
        expect.objectContaining({ status: 404, extensions: expect.objectContaining({ code: PUSH_NOT_CONFIGURED }) }),
      );
    }
    expect(fakes.repo.upsertForUser).not.toHaveBeenCalled();
    expect(fakes.enqueueSends).not.toHaveBeenCalled();
  });

  it('DELETE still works (sign-out after push was switched off) → 204', async () => {
    await http()
      .delete('/api/v1/push/subscriptions')
      .set('Authorization', bearer('eksport'))
      .send({ endpoint: ENDPOINT })
      .expect(204);
  });
});

describe('POST /push/test rate limit (decision 36)', () => {
  it('5 per minute per user outside tests (1 000 under NODE_ENV=test, like VIES)', () => {
    const limitKey = 'THROTTLER:LIMITdefault';
    const ttlKey = 'THROTTLER:TTLdefault';
    const handler = PushController.prototype.sendTest;
    expect(Reflect.getMetadata(limitKey, handler)).toBe(1_000);
    expect(Reflect.getMetadata(ttlKey, handler)).toBe(60_000);

    const realNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      jest.isolateModules(() => {
        const prod = jest.requireActual<typeof import('./push.constants')>('./push.constants');
        expect(prod.PUSH_TEST_RATE_LIMIT).toEqual({ limit: 5, ttl: 60_000 });
      });
    } finally {
      process.env.NODE_ENV = realNodeEnv;
    }
  });
});
