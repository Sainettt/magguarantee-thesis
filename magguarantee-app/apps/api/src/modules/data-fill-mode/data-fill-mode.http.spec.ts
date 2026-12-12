// HTTP contract of «Tryb uzupełniania danych» (docs/37 §4.2; docs/13
// «Settings»): `GET` / `PUT /settings/data-fill-mode` (admin, `limits.manage`)
// and `GET /data-fill-mode` (any-of `carriers.write` | `fleet.write` — admin and
// opiekun). The REAL `DataFillModeService` runs over an in-memory `app_config`,
// so the 422 for a past date, «switching off clears the date» and the lazy
// auto-off are checked end to end; the clock is pinned (Europe/Warsaw).

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  DATA_FILL_MODE_CONFIG_KEYS,
  DATA_FILL_MODE_UNTIL_IN_PAST,
  DataFillModeSettingsDtoSchema,
  DataFillModeStatusDtoSchema,
  RoleSchema,
} from '@magguarantee/shared';

import type { AuditConfig } from '../../common/audit';
import { readAuditConfig } from '../../common/audit/testing/audit-coverage.harness';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { resolveLiveTopics } from '../live/live-topic.decorator';
import { SettingsController } from '../settings/settings.controller';
import { DataFillModeController } from './data-fill-mode.controller';
import type { DataFillModeRepository } from './data-fill-mode.repository';
import { DataFillModeService } from './data-fill-mode.service';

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
    req.user = makeAuthUser(role.data, { sub: `u-${role.data}`, login: role.data });
    return true;
  }
}

/** 2026-11-19 12:00 in Warsaw (UTC+1). */
const NOW = new Date('2026-11-19T11:00:00.000Z');

/** An in-memory `app_config` + audit «last change» behind the real service. */
function memoryRepo() {
  const rows = new Map<string, string>();
  const repo = {
    findRaw: jest.fn(async () => ({
      enabled: rows.get(DATA_FILL_MODE_CONFIG_KEYS.enabled) ?? null,
      until: rows.get(DATA_FILL_MODE_CONFIG_KEYS.until) ?? null,
    })),
    save: jest.fn(async (enabled: boolean, until: string | null) => {
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.enabled, enabled ? 'true' : 'false');
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.until, until ?? '');
    }),
    findLastChange: jest.fn(async () => null),
  };
  return { rows, repo };
}

const NON_CREATORS = ['pracownik', 'planista', 'dyspozytor', 'eksport', 'weryfikator', 'przewoznik'] as const;
const NON_ADMIN = ['opiekun', ...NON_CREATORS] as const;

describe('data-fill mode routes (HTTP)', () => {
  let app: INestApplication;
  const { rows, repo } = memoryRepo();
  const service = new DataFillModeService(repo as unknown as DataFillModeRepository);

  beforeAll(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval'] });
    const moduleRef = await Test.createTestingModule({
      controllers: [SettingsController, DataFillModeController],
      providers: [
        { provide: KontrolaConfigService, useValue: {} },
        { provide: DataFillModeService, useValue: service },
        { provide: APP_GUARD, useClass: HeaderAuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app.close();
  });

  beforeEach(() => {
    rows.clear();
    repo.save.mockClear();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /settings/data-fill-mode', () => {
    it('no rows → disabled, no date, not active, no last change', async () => {
      const res = await http().get('/api/v1/settings/data-fill-mode').set('x-test-role', 'admin').expect(200);
      expect(DataFillModeSettingsDtoSchema.parse(res.body)).toEqual({
        enabled: false,
        until: null,
        active: false,
        lastChange: null,
      });
    });

    it('enabled with a past date reads as expired (lazy auto-off): enabled, active false', async () => {
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.enabled, 'true');
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.until, '2026-11-18');
      const res = await http().get('/api/v1/settings/data-fill-mode').set('x-test-role', 'admin').expect(200);
      expect(res.body).toMatchObject({ enabled: true, until: '2026-11-18', active: false });
    });
  });

  describe('PUT /settings/data-fill-mode', () => {
    it('200: on until today (inclusive) — both rows written, active, lastChange = this save', async () => {
      const res = await http()
        .put('/api/v1/settings/data-fill-mode')
        .set('x-test-role', 'admin')
        .send({ enabled: true, until: '2026-11-19' })
        .expect(200);
      expect(res.body).toMatchObject({ enabled: true, until: '2026-11-19', active: true });
      expect(res.body.lastChange).toMatchObject({ by: { id: 'u-admin', login: 'admin' } });
      expect(rows.get(DATA_FILL_MODE_CONFIG_KEYS.enabled)).toBe('true');
      expect(rows.get(DATA_FILL_MODE_CONFIG_KEYS.until)).toBe('2026-11-19');
    });

    it('200: on without an end date — an empty form value reads as null', async () => {
      const res = await http()
        .put('/api/v1/settings/data-fill-mode')
        .set('x-test-role', 'admin')
        .send({ enabled: true, until: '' })
        .expect(200);
      expect(res.body).toMatchObject({ enabled: true, until: null, active: true });
      expect(rows.get(DATA_FILL_MODE_CONFIG_KEYS.until)).toBe('');
    });

    it('422 DATA_FILL_MODE_UNTIL_IN_PAST for yesterday (Warsaw), nothing written', async () => {
      const res = await http()
        .put('/api/v1/settings/data-fill-mode')
        .set('x-test-role', 'admin')
        .send({ enabled: true, until: '2026-11-18' })
        .expect(422);
      expect(res.body.extensions).toEqual({ code: DATA_FILL_MODE_UNTIL_IN_PAST, field: 'until' });
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('switching off clears the stored date', async () => {
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.enabled, 'true');
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.until, '2026-12-31');
      const res = await http()
        .put('/api/v1/settings/data-fill-mode')
        .set('x-test-role', 'admin')
        .send({ enabled: false, until: null })
        .expect(200);
      expect(res.body).toMatchObject({ enabled: false, until: null, active: false });
      expect(rows.get(DATA_FILL_MODE_CONFIG_KEYS.enabled)).toBe('false');
      expect(rows.get(DATA_FILL_MODE_CONFIG_KEYS.until)).toBe('');
    });

    it.each([
      [{ enabled: false, until: '2026-12-31' }, 'a date with the mode off'],
      [{ enabled: true }, 'until missing'],
      [{ enabled: 'true', until: null }, 'enabled not a boolean'],
      [{ enabled: true, until: '31.12.2026' }, 'not an ISO date'],
      [{ enabled: true, until: null, active: true }, 'unknown key (strict)'],
    ])('400 on %j (%s), nothing written', async (body, _why) => {
      const res = await http().put('/api/v1/settings/data-fill-mode').set('x-test-role', 'admin').send(body).expect(400);
      expect(res.body.type).toBe('/problems/validation');
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('is audited as settings.updateDataFillMode on AppConfig / data-fill-mode', () => {
      const cfg = readAuditConfig(SettingsController, 'updateDataFillMode') as AuditConfig | undefined;
      expect(cfg).toMatchObject({ action: 'settings.updateDataFillMode', targetType: 'AppConfig' });
      expect(cfg?.targetKey?.({}, {})).toBe('data-fill-mode');
    });

    it('publishes the live topic settings', () => {
      const topics = resolveLiveTopics(new Reflector(), [
        SettingsController.prototype.updateDataFillMode,
        SettingsController,
      ]);
      expect(topics).toEqual(['settings']);
    });
  });

  describe('GET /data-fill-mode', () => {
    it.each(['admin', 'opiekun'] as const)('200 for %s: { active, until }', async (role) => {
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.enabled, 'true');
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.until, '2026-11-30');
      const res = await http().get('/api/v1/data-fill-mode').set('x-test-role', role).expect(200);
      expect(DataFillModeStatusDtoSchema.parse(res.body)).toEqual({ active: true, until: '2026-11-30' });
    });

    it('inactive → until null, whatever is stored', async () => {
      rows.set(DATA_FILL_MODE_CONFIG_KEYS.enabled, 'false');
      const res = await http().get('/api/v1/data-fill-mode').set('x-test-role', 'admin').expect(200);
      expect(res.body).toEqual({ active: false, until: null });
    });

    it.each(NON_CREATORS)('403 for %s (no carriers.write, no fleet.write)', async (role) => {
      await http().get('/api/v1/data-fill-mode').set('x-test-role', role).expect(403);
    });

    it('401 without authentication', async () => {
      await http().get('/api/v1/data-fill-mode').expect(401);
    });
  });

  describe('authorization of the settings routes (limits.manage — admin only)', () => {
    const calls: Array<[string, () => request.Test]> = [
      ['GET /settings/data-fill-mode', () => http().get('/api/v1/settings/data-fill-mode')],
      [
        'PUT /settings/data-fill-mode',
        () => http().put('/api/v1/settings/data-fill-mode').send({ enabled: true, until: null }),
      ],
    ];

    it.each(calls)('401 without authentication: %s', async (_name, call) => {
      await call().expect(401);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each(calls.flatMap(([name, call]) => NON_ADMIN.map((role) => [name, role, call] as const)))(
      '403: %s as %s',
      async (_name, role, call) => {
        await call().set('x-test-role', role).expect(403);
        expect(repo.save).not.toHaveBeenCalled();
      },
    );
  });
});
