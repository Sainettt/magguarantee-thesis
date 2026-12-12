// HTTP-level contract of `GET /opiekun/kontrola` (docs/31 §4; docs/13
// «Kontrola — `/api/v1/opiekun/kontrola`»): the path, the strict query schema
// (ids, `none`, ISO week), the `panel.opiekun` gate (admin + opiekun), and that
// the service's 403s surface as RFC 7807 with their code. Read-only — no
// `@Audit`. The service is mocked (see kontrola.service.spec.ts).

import 'reflect-metadata';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { KONTROLA_DEFAULTS, RoleSchema, type KontrolaResponse } from '@magguarantee/shared';

import { readAuditConfig } from '../../common/audit/testing/audit-coverage.harness';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { KONTROLA_ERROR, KontrolaService } from './kontrola.service';
import { OpiekunController } from './opiekun.controller';
import { OpiekunService } from './opiekun.service';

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

const RATIO = { count: 0, total: 0, ratio: null, alarm: false };
const BODY: KontrolaResponse = {
  thresholds: { ...KONTROLA_DEFAULTS },
  week: { key: '2026-W45', start: '2026-11-02', end: '2026-11-08', isCurrent: true, kmFilledThrough: null },
  totals: {
    vehicles: 0,
    obsadzenie: RATIO,
    gps: RATIO,
    porozumienie: RATIO,
    postoj: { count: 0 },
    porPostoj: { count: 0, violated: 0 },
    ponizej: { days: 0, unexplained: 0 },
  },
  comparison: [],
  lists: { ponizej: [], porPostoj: [], postoj: [] },
  rating: [],
  filterOptions: { carriers: [], planisci: [], opiekunowie: null },
  freeGpsDevices: null,
};

const UUID = '0b0e6c43-6f1e-4d55-9d3c-2a7c3b6d9a11';
const NO_PANEL_ROLES = ['pracownik', 'planista', 'dyspozytor', 'eksport', 'weryfikator', 'przewoznik'] as const;

describe('OpiekunController — GET /opiekun/kontrola (HTTP)', () => {
  let app: INestApplication;
  const kontrola = { getKontrola: jest.fn(async () => BODY) };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OpiekunController],
      providers: [
        { provide: KontrolaService, useValue: kontrola },
        { provide: OpiekunService, useValue: { listMyCarriers: jest.fn(async () => []) } },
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
    kontrola.getKontrola.mockReset();
    kontrola.getKontrola.mockImplementation(async () => BODY);
  });

  const http = () => request(app.getHttpServer());

  it.each(['opiekun', 'admin'] as const)('200 for %s, the parsed query reaches the service', async (role) => {
    const res = await http()
      .get(`/api/v1/opiekun/kontrola?carrier=${UUID}&planista=none&week=2026-W44`)
      .set('x-test-role', role)
      .expect(200);
    expect(res.body).toEqual(BODY);
    expect(kontrola.getKontrola).toHaveBeenCalledWith(
      expect.objectContaining({ role }),
      { carrier: UUID, planista: 'none', week: '2026-W44' },
    );
  });

  it('200 without any query (current week, whole scope)', async () => {
    await http().get('/api/v1/opiekun/kontrola').set('x-test-role', 'opiekun').expect(200);
    expect(kontrola.getKontrola).toHaveBeenCalledWith(expect.anything(), {});
  });

  it.each([
    ['week=2027-W53', 'a week 2027 does not have'],
    ['week=2026-45', 'not YYYY-Www'],
    ['carrier=abc', 'carrier not a uuid'],
    ['planista=nobody', 'planista neither uuid nor none'],
    ['sort=obsadzenie', 'unknown param (strict)'],
  ])('400 on ?%s (%s)', async (qs, _why) => {
    const res = await http().get(`/api/v1/opiekun/kontrola?${qs}`).set('x-test-role', 'admin').expect(400);
    expect(res.body.type).toBe('/problems/validation');
    expect(kontrola.getKontrola).not.toHaveBeenCalled();
  });

  it('401 without authentication', async () => {
    await http().get('/api/v1/opiekun/kontrola').expect(401);
    expect(kontrola.getKontrola).not.toHaveBeenCalled();
  });

  it.each(NO_PANEL_ROLES)('403 for %s (no panel.opiekun)', async (role) => {
    await http().get('/api/v1/opiekun/kontrola').set('x-test-role', role).expect(403);
    expect(kontrola.getKontrola).not.toHaveBeenCalled();
  });

  it('a service 403 (carrier not in scope) surfaces with its code', async () => {
    kontrola.getKontrola.mockImplementation(async () => {
      throw new ForbiddenException({
        message: 'Nie masz uprawnień do tego przewoźnika',
        extensions: { code: KONTROLA_ERROR.carrierNotInScope },
      });
    });
    const res = await http()
      .get(`/api/v1/opiekun/kontrola?carrier=${UUID}`)
      .set('x-test-role', 'opiekun')
      .expect(403);
    expect(JSON.stringify(res.body)).toContain(KONTROLA_ERROR.carrierNotInScope);
  });

  it('is a read: no @Audit on the route', () => {
    expect(readAuditConfig(OpiekunController, 'kontrolaView')).toBeUndefined();
  });
});
