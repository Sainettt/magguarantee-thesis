// HTTP contract of «Importuj z Frame» (docs/13 «Vehicle daily-km», docs/34
// §5, docs/14 §23.6 / §23.9): the two exact paths, multipart `file`
// (+ `overwriteVehicleIds` on import), `km.verify` (admin + weryfikator only),
// 401 / 403 / 400 / 413 / 422 with the stable codes, and the `@Audit` identity
// of the import (none on the preview). The real service runs over fakes.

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

import { FRAME_IMPORT_MAX_BYTES, RoleSchema, rolesSatisfying, type Permission } from '@magguarantee/shared';

import type { AuditConfig } from '../../common/audit';
import { readAuditConfig } from '../../common/audit/testing/audit-coverage.harness';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PERMISSIONS_METADATA_KEY } from '../auth/auth.constants';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { GpsDevicesRepository } from '../gps-devices/gps-devices.repository';
import { DailyKmImportController } from './daily-km-import.controller';
import { DailyKmImportRepository } from './daily-km-import.repository';
import type { DayCell, FleetVehicle } from './daily-km-import.rules';
import { DailyKmImportService } from './daily-km-import.service';
import { FIXTURE_DAY, fixturePeriod, frameReportXlsx } from './frame-report/testing/xlsx-fixture';
import { VehicleDelegationStatusRepository } from './vehicle-delegation-status.repository';

/** Stand-in for the global JwtAuthGuard: `x-test-role` header ⇒ authenticated. */
@Injectable()
class HeaderAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
    const role = RoleSchema.safeParse(req.headers['x-test-role']);
    if (!role.success) throw new UnauthorizedException();
    req.user = makeAuthUser(role.data, { sub: '00000000-0000-4000-8000-0000000000aa' });
    return true;
  }
}

const VA = 'bbbbbbbb-0000-4000-8000-000000000001';
const VB = 'bbbbbbbb-0000-4000-8000-000000000002';
const FLEET: FleetVehicle[] = [
  { id: VA, plateNumber: 'TST1001', sideNumber: '117', active: true, deleted: false, carrier: null },
  { id: VB, plateNumber: 'TST1002', sideNumber: null, active: true, deleted: false, carrier: null },
];
const MANUAL_B: DayCell = { id: 'cell-b', vehicleId: VB, state: 'drove', km: 100, source: 'manual' };

const repo = {
  lockDay: jest.fn(async () => undefined),
  listFleet: jest.fn(async () => FLEET),
  listCellsForDay: jest.fn(async (): Promise<DayCell[]> => [MANUAL_B]),
  insertCells: jest.fn(async (cells: Array<{ vehicleId: string }>) => new Set(cells.map((c) => c.vehicleId))),
  updateCells: jest.fn(async (cells: Array<{ id: string }>) =>
    new Set(cells.map((c) => (c.id === 'cell-b' ? VB : c.id))),
  ),
  bumpLastDroveAt: jest.fn(async () => 1),
  findLastImport: jest.fn(async () => null),
};
const devices = {
  listMountedNumbers: jest.fn(async () => [
    { number: 'MOB901', vehicleId: VA },
    { number: 'MOB902', vehicleId: VB },
  ]),
};
const trips = { vehicleIdsOnTripOnDay: jest.fn(async () => new Set<string>([VA, VB])) };

const REPORT = frameReportXlsx({
  rows: [
    { number: 'MOB901', km: 632.7 },
    { number: 'MOB902', km: 410.2 },
    { number: 'MOB999', km: '---' },
  ],
});
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const OTHER_ROLES = ['pracownik', 'opiekun', 'planista', 'dyspozytor', 'eksport', 'przewoznik'] as const;

describe('DailyKmImportController (HTTP)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DailyKmImportController],
      providers: [
        DailyKmImportService,
        { provide: DailyKmImportRepository, useValue: repo },
        { provide: GpsDevicesRepository, useValue: devices },
        { provide: VehicleDelegationStatusRepository, useValue: trips },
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
    jest.clearAllMocks();
  });

  const post = (path: string, role?: string) => {
    const r = request(app.getHttpServer()).post(`/api/v1/vehicles/daily-km/${path}`);
    return role ? r.set('x-test-role', role) : r;
  };

  describe('POST /vehicles/daily-km/import/preview', () => {
    it.each(['weryfikator', 'admin'])('200 for %s: day, counters, rows, unmatched', async (role) => {
      const res = await post('import/preview', role)
        .attach('file', REPORT, { filename: 'raport.xlsx', contentType: XLSX_TYPE })
        .expect(200);
      expect(res.body).toMatchObject({
        date: FIXTURE_DAY,
        fileRows: 3,
        alreadyImported: null,
        summary: { km: 2, zeroKm: 0, idle: 0, noData: 0, notFound: 1, skipped: 0, conflicts: 1 },
        unmatched: [{ number: 'MOB999', km: null, reason: 'notFound' }],
        skipped: [],
      });
      expect(res.body.rows[1]).toMatchObject({
        vehicle: { id: VB },
        current: { state: 'drove', km: 100, source: 'manual' },
        conflict: true,
      });
      expect(repo.lockDay).not.toHaveBeenCalled();
      expect(repo.insertCells).not.toHaveBeenCalled();
    });

    it('401 without a user', async () => {
      await post('import/preview').attach('file', REPORT, 'raport.xlsx').expect(401);
    });

    it.each(OTHER_ROLES)('403 for %s', async (role) => {
      await post('import/preview', role).attach('file', REPORT, 'raport.xlsx').expect(403);
      expect(repo.listFleet).not.toHaveBeenCalled();
    });

    it('400 without the file part', async () => {
      await post('import/preview', 'weryfikator').field('note', 'x').expect(400);
    });

    it('413 for a file over 2 MB (the uploader, decision 19)', async () => {
      const big = Buffer.alloc(FRAME_IMPORT_MAX_BYTES + 1, 0x41);
      await post('import/preview', 'weryfikator').attach('file', big, 'raport.xlsx').expect(413);
    });

    it('422 FRAME_IMPORT_NOT_XLSX for a non-xlsx file', async () => {
      const res = await post('import/preview', 'weryfikator')
        .attach('file', Buffer.from('Nr rejestracyjny;wg GPS'), 'raport.csv')
        .expect(422);
      expect(res.body).toMatchObject({ status: 422, extensions: { code: 'FRAME_IMPORT_NOT_XLSX' } });
    });

    it('422 FRAME_IMPORT_MULTI_DAY with from / to', async () => {
      const file = frameReportXlsx({
        rows: [{ number: 'MOB901', km: 1 }],
        period: fixturePeriod('2026-11-02', '2026-11-08'),
      });
      const res = await post('import/preview', 'weryfikator').attach('file', file, 'raport.xlsx').expect(422);
      expect(res.body.extensions).toEqual({ code: 'FRAME_IMPORT_MULTI_DAY', from: '2026-11-02', to: '2026-11-08' });
    });
  });

  describe('POST /vehicles/daily-km/import', () => {
    it('200: writes, overwrites the ticked manual conflict, answers the four numbers', async () => {
      const res = await post('import', 'weryfikator')
        .field('overwriteVehicleIds', JSON.stringify([VB]))
        .attach('file', REPORT, { filename: 'raport.xlsx', contentType: XLSX_TYPE })
        .expect(200);
      expect(res.body).toEqual({ date: FIXTURE_DAY, written: 2, skipped: 0, conflictsKept: 0 });
      expect(repo.lockDay).toHaveBeenCalledWith(FIXTURE_DAY);
      expect(repo.updateCells).toHaveBeenCalledWith(
        [{ id: 'cell-b', state: 'drove', km: 410.2 }],
        '00000000-0000-4000-8000-0000000000aa',
      );
    });

    it('200 without overwriteVehicleIds: the manual conflict is kept', async () => {
      const res = await post('import', 'admin').attach('file', REPORT, 'raport.xlsx').expect(200);
      expect(res.body).toEqual({ date: FIXTURE_DAY, written: 1, skipped: 0, conflictsKept: 1 });
    });

    it('400 for a malformed overwriteVehicleIds (before the file is read)', async () => {
      await post('import', 'weryfikator')
        .field('overwriteVehicleIds', 'MOB902')
        .attach('file', REPORT, 'raport.xlsx')
        .expect(400);
      expect(repo.listFleet).not.toHaveBeenCalled();
    });

    it.each(OTHER_ROLES)('403 for %s', async (role) => {
      await post('import', role).attach('file', REPORT, 'raport.xlsx').expect(403);
      expect(repo.lockDay).not.toHaveBeenCalled();
    });

    it('401 without a user', async () => {
      await post('import').attach('file', REPORT, 'raport.xlsx').expect(401);
    });
  });

  describe('metadata', () => {
    const reflector = { get: (h: unknown) => Reflect.getMetadata(PERMISSIONS_METADATA_KEY, h as object) };
    const required = (name: 'preview' | 'importReport'): Permission[] =>
      reflector.get(DailyKmImportController.prototype[name]) as Permission[];

    it.each(['preview', 'importReport'] as const)('%s requires km.verify — admin and weryfikator', (name) => {
      expect(required(name)).toEqual(['km.verify']);
      expect([...rolesSatisfying(required(name), { lider: true })].sort()).toEqual(['admin', 'weryfikator']);
    });

    it('import is audited as vehicle.importDailyKm / VehicleDailyKm / the report day, with a longer transaction', () => {
      const cfg = readAuditConfig(DailyKmImportController, 'importReport') as AuditConfig | undefined;
      expect(cfg).toMatchObject({
        action: 'vehicle.importDailyKm',
        targetType: 'VehicleDailyKm',
        transactionTimeoutMs: 30_000,
      });
      expect(cfg?.manualTransaction).toBeUndefined();
      expect(cfg?.targetKey?.({}, { date: FIXTURE_DAY, written: 1 })).toBe(FIXTURE_DAY);
    });

    it('preview is not audited (read-only, allowlisted)', () => {
      expect(readAuditConfig(DailyKmImportController, 'preview')).toBeUndefined();
    });
  });
});
