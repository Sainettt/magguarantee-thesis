// HTTP-level contract of the admin «Ustawienia» endpoints (docs/31 §3 п. 27;
// docs/13 «Settings — `/api/v1/settings`»): exact paths, body validation
// against the final ranges (1–100 % / 1–60 dni / 1–2000 km, integers), the
// admin-only gate (`limits.manage`) and the `@Audit` identity of the PUT. The
// service is mocked — its behaviour lives in `kontrola-config.service.spec.ts`.

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  KONTROLA_DEFAULTS,
  RoleSchema,
  type KontrolaSettingsDto,
} from '@magguarantee/shared';

import type { AuditConfig } from '../../common/audit';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { readAuditConfig } from '../../common/audit/testing/audit-coverage.harness';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { SettingsController } from './settings.controller';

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
    req.user = makeAuthUser(role.data, { sub: `u-${role.data}` });
    return true;
  }
}

const SETTINGS: KontrolaSettingsDto = {
  values: { obsadzenieMinPct: 65, gpsMinPct: 95, postojDays: 10, kmLowThreshold: 450 },
  defaults: { ...KONTROLA_DEFAULTS },
  lastChange: {
    at: '2026-11-04T12:00:00.000Z',
    by: { id: '00000000-0000-0000-0000-0000000000ad', login: 'admin', name: 'Admin' },
  },
};

const VALID = { obsadzenieMinPct: 65, gpsMinPct: 95, postojDays: 10, kmLowThreshold: 450 };

const NON_ADMIN_ROLES = [
  'pracownik',
  'opiekun',
  'planista',
  'dyspozytor',
  'eksport',
  'weryfikator',
  'przewoznik',
] as const;

describe('SettingsController (HTTP)', () => {
  let app: INestApplication;
  const service = {
    getSettings: jest.fn(async () => SETTINGS),
    updateThresholds: jest.fn(async () => SETTINGS),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SettingsController],
      providers: [
        { provide: KontrolaConfigService, useValue: service },
        // The data-fill mode section has its own HTTP spec (data-fill-mode.http.spec.ts).
        { provide: DataFillModeService, useValue: {} },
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
    await app.close();
  });

  beforeEach(() => {
    service.getSettings.mockClear();
    service.updateThresholds.mockClear();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /settings/kontrola', () => {
    it('200 for admin: values, defaults, last change', async () => {
      const res = await http().get('/api/v1/settings/kontrola').set('x-test-role', 'admin').expect(200);
      expect(res.body).toEqual(SETTINGS);
      expect(service.getSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('PUT /settings/kontrola', () => {
    it('200 for admin; the parsed body and the actor reach the service', async () => {
      const res = await http()
        .put('/api/v1/settings/kontrola')
        .set('x-test-role', 'admin')
        .send({ ...VALID, postojDays: '10' })
        .expect(200);
      expect(res.body).toEqual(SETTINGS);
      expect(service.updateThresholds).toHaveBeenCalledWith(
        VALID,
        expect.objectContaining({ sub: 'u-admin', role: 'admin' }),
      );
    });

    it.each([
      [{ ...VALID, obsadzenieMinPct: 0 }, 'obsadzenie below 1'],
      [{ ...VALID, gpsMinPct: 101 }, 'gps above 100'],
      [{ ...VALID, postojDays: 61 }, 'postój above 60'],
      [{ ...VALID, kmLowThreshold: 2001 }, 'km above 2000'],
      [{ ...VALID, kmLowThreshold: 499.5 }, 'not an integer'],
      [{ ...VALID, kmLowThreshold: 'abc' }, 'not a number'],
      [{ obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7 }, 'a field missing'],
      [{ ...VALID, extra: 1 }, 'unknown key (strict)'],
    ])('400 on %j (%s), nothing written', async (body, _why) => {
      const res = await http().put('/api/v1/settings/kontrola').set('x-test-role', 'admin').send(body).expect(400);
      expect(res.body.type).toBe('/problems/validation');
      expect(service.updateThresholds).not.toHaveBeenCalled();
    });

    it('is audited as settings.updateKontrola on AppConfig / kontrola', () => {
      const cfg = readAuditConfig(SettingsController, 'updateKontrola') as AuditConfig | undefined;
      expect(cfg).toMatchObject({ action: 'settings.updateKontrola', targetType: 'AppConfig' });
      expect(cfg?.targetKey?.({}, SETTINGS)).toBe('kontrola');
    });
  });

  describe('authorization (limits.manage — admin only)', () => {
    const calls: Array<[string, () => request.Test]> = [
      ['GET /settings/kontrola', () => http().get('/api/v1/settings/kontrola')],
      ['PUT /settings/kontrola', () => http().put('/api/v1/settings/kontrola').send(VALID)],
    ];

    const expectServiceUntouched = (): void => {
      expect(service.getSettings).not.toHaveBeenCalled();
      expect(service.updateThresholds).not.toHaveBeenCalled();
    };

    it.each(calls)('401 without authentication: %s', async (_name, call) => {
      await call().expect(401);
      expectServiceUntouched();
    });

    it.each(calls.flatMap(([name, call]) => NON_ADMIN_ROLES.map((role) => [name, role, call] as const)))(
      '403: %s as %s',
      async (_name, role, call) => {
        await call().set('x-test-role', role).expect(403);
        expectServiceUntouched();
      },
    );
  });
});
