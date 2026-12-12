// HTTP contract of `/api/v1/gps-devices` (docs/13 «GPS devices»; docs/31 §6.2;
// docs/14 §20.9 / §20.13): exact paths, Zod validation, the gates
// (`gps_devices.read` / `.manage` — admin and opiekun, nobody else; the
// `number` of a PATCH — admin only, `gps_devices.rename`), the RFC
// 7807 codes the web tells apart, no carrier scope, and the `@Audit` identity
// of every mutation. The real service runs over the in-memory registry.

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

import { RoleSchema } from '@magguarantee/shared';

import type { AuditConfig } from '../../common/audit';
import { readAuditConfig } from '../../common/audit/testing/audit-coverage.harness';
import { ProblemDetailsFilter } from '../../common/errors/problem-details.filter';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { GpsDevicesController } from './gps-devices.controller';
import { GpsDevicesRepository } from './gps-devices.repository';
import { GpsDevicesService } from './gps-devices.service';
import {
  InMemoryGpsDevicesRepository,
  fakeDevice,
  fakeVehicle,
} from './testing/in-memory-gps-devices.repository';
import { resolveLiveTopics } from '../live/live-topic.decorator';
import { PendingMarksService } from '../pending-marks/pending-marks.service';

/** Stand-in for the global JwtAuthGuard: `x-test-role` header ⇒ authenticated. */
@Injectable()
class HeaderAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
    const role = RoleSchema.safeParse(req.headers['x-test-role']);
    if (!role.success) throw new UnauthorizedException();
    req.user = makeAuthUser(role.data, { sub: `00000000-0000-4000-8000-0000000000${role.data.length}0` });
    return true;
  }
}

const ID = {
  free: '11111111-1111-4111-8111-111111111111',
  used: '22222222-2222-4222-8222-222222222222',
  serwis: '33333333-3333-4333-8333-333333333333',
  vehicle: '44444444-4444-4444-8444-444444444444',
  otherVehicle: '55555555-5555-4555-8555-555555555555',
  offVehicle: '66666666-6666-4666-8666-666666666666',
  missing: '77777777-7777-4777-8777-777777777777',
};

const OTHER_ROLES = ['pracownik', 'planista', 'dyspozytor', 'eksport', 'weryfikator', 'przewoznik'] as const;

describe('GpsDevicesController (HTTP)', () => {
  let app: INestApplication;
  let repo: InMemoryGpsDevicesRepository;

  const seed = (): InMemoryGpsDevicesRepository =>
    new InMemoryGpsDevicesRepository({
      devices: [
        fakeDevice({ id: ID.free, number: '4412 553 117', gpsId: '864275049183274' }),
        // mounted in a vehicle of ANOTHER opiekun's carrier — still visible
        fakeDevice({ id: ID.used, number: '4412 553 101', status: 'uzywany', vehicleId: ID.otherVehicle }),
        fakeDevice({ id: ID.serwis, number: '4412 553 130', status: 'serwis' }),
      ],
      vehicles: [
        fakeVehicle({ id: ID.vehicle, plateNumber: 'WX 11113', carrier: { id: 'c-1', name: 'Trans-Pol', enabled: true } }),
        fakeVehicle({ id: ID.otherVehicle, plateNumber: 'WX 22224', carrier: { id: 'c-9', name: 'Obcy', enabled: true } }),
        fakeVehicle({ id: ID.offVehicle, plateNumber: 'WX 30000', active: false }),
      ],
    });

  beforeEach(async () => {
    repo = seed();
    const moduleRef = await Test.createTestingModule({
      controllers: [GpsDevicesController],
      providers: [
        GpsDevicesService,
        { provide: GpsDevicesRepository, useValue: repo },
        {
          provide: PendingMarksService,
          useValue: {
            dropStale: async (): Promise<null> => null,
            syncHeld: async (): Promise<null> => null,
          },
        },
        { provide: APP_GUARD, useClass: HeaderAuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({
    get: (path: string) => http().get(`/api/v1${path}`).set('x-test-role', role),
    post: (path: string, body?: object) => http().post(`/api/v1${path}`).set('x-test-role', role).send(body ?? {}),
    patch: (path: string, body: object) => http().patch(`/api/v1${path}`).set('x-test-role', role).send(body),
    del: (path: string) => http().delete(`/api/v1${path}`).set('x-test-role', role),
  });

  describe('GET /gps-devices', () => {
    it.each(['admin', 'opiekun'])('200 for %s: the whole registry (no carrier scope) with counts', async (role) => {
      const res = await as(role).get('/gps-devices').expect(200);
      expect(res.body.items.map((d: { number: string }) => d.number)).toEqual([
        '4412 553 101',
        '4412 553 117',
        '4412 553 130',
      ]);
      expect(res.body.items[0].vehicle).toMatchObject({ plateNumber: 'WX 22224', carrier: { name: 'Obcy' } });
      expect(res.body.counts).toEqual({ uzywany: 1, wolny: 1, serwis: 1 });
    });

    it('?status= and ?q= narrow; an unknown status → 400', async () => {
      const res = await as('opiekun').get('/gps-devices?status=serwis').expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.counts.wolny).toBe(1);
      expect((await as('opiekun').get('/gps-devices?q=22224').expect(200)).body.items[0].id).toBe(ID.used);
      await as('opiekun').get('/gps-devices?status=zablokowany').expect(400);
    });

    it('rows carry gpsId (null without one); ?q= matches the ID', async () => {
      const res = await as('admin').get('/gps-devices').expect(200);
      expect(res.body.items.map((d: { gpsId: string | null }) => d.gpsId)).toEqual([null, '864275049183274', null]);
      const byId = await as('admin').get('/gps-devices?q=9183274').expect(200);
      expect(byId.body.items.map((d: { id: string }) => d.id)).toEqual([ID.free]);
    });
  });

  describe('GET /gps-devices/mountable-vehicles', () => {
    it('200: włączone vehicles without a device, with the umowa flag', async () => {
      const res = await as('opiekun').get('/gps-devices/mountable-vehicles').expect(200);
      expect(res.body.items).toEqual([
        { id: ID.vehicle, plateNumber: 'WX 11113', sideNumber: null, carrier: { id: 'c-1', name: 'Trans-Pol' }, hasApprovedGpsContract: false },
      ]);
    });
  });

  describe('POST /gps-devices', () => {
    it('201: created wolny, number and ID trimmed', async () => {
      const res = await as('opiekun')
        .post('/gps-devices', { number: '  4412 553 120 ', gpsId: '  864275049183300\t' })
        .expect(201);
      expect(res.body).toMatchObject({ number: '4412 553 120', gpsId: '864275049183300', status: 'wolny', vehicle: null });
    });

    it('201: an ID of exactly 64 characters', async () => {
      const res = await as('opiekun').post('/gps-devices', { number: 'N-64', gpsId: 'i'.repeat(64) }).expect(201);
      expect(res.body.gpsId).toHaveLength(64);
    });

    it.each([
      { number: 'UNKNOWN', gpsId: 'A' },
      { number: '   ', gpsId: 'A' },
      { number: 'x'.repeat(33), gpsId: 'A' },
      { number: '1', gpsId: 'A', status: 'uzywany' },
      { number: '1' },
      { number: '1', gpsId: '' },
      { number: '1', gpsId: '   ' },
      { number: '1', gpsId: null },
      { number: '1', gpsId: 'i'.repeat(65) },
    ])('400 for %j', async (body) => {
      await as('admin').post('/gps-devices', body).expect(400);
      expect(repo.log).toEqual([]);
    });

    it('409 GPS_DEVICE_NUMBER_TAKEN for a live duplicate number', async () => {
      const res = await as('admin').post('/gps-devices', { number: '4412 553 117', gpsId: 'NEW' }).expect(409);
      expect(res.body.extensions).toMatchObject({ code: 'GPS_DEVICE_NUMBER_TAKEN', device: { id: ID.free } });
    });

    it('409 GPS_DEVICE_GPS_ID_TAKEN for a live duplicate ID — RFC 7807 body with the holder', async () => {
      const res = await as('admin').post('/gps-devices', { number: '4412 553 999', gpsId: ' 864275049183274 ' }).expect(409);
      expect(res.body).toMatchObject({
        status: 409,
        detail: 'Urządzenie o tym ID już istnieje.',
        extensions: {
          code: 'GPS_DEVICE_GPS_ID_TAKEN',
          device: { id: ID.free, number: '4412 553 117', gpsId: '864275049183274', status: 'wolny' },
        },
      });
      expect(repo.log).toEqual([]);
    });
  });

  describe('transitions', () => {
    it('mount 200 → unmount 200 → serwis/wolny 200', async () => {
      await as('opiekun').post(`/gps-devices/${ID.free}/mount`, { vehicleId: ID.vehicle }).expect(200);
      expect(repo.devices.get(ID.free)).toMatchObject({ status: 'uzywany', vehicleId: ID.vehicle });
      await as('opiekun').post(`/gps-devices/${ID.free}/unmount`, { to: 'serwis' }).expect(200);
      const back = await as('opiekun').post(`/gps-devices/${ID.free}/wolny`).expect(200);
      expect(back.body.status).toBe('wolny');
      const away = await as('opiekun').post(`/gps-devices/${ID.free}/serwis`, { notes: 'nie łapie GSM' }).expect(200);
      expect(away.body).toMatchObject({ status: 'serwis', notes: 'nie łapie GSM' });
    });

    it('mount: 409 IN_SERVICE / MOUNTED_ELSEWHERE, 422 VEHICLE_NOT_MOUNTABLE, 400 for a non-uuid vehicle', async () => {
      expect(
        (await as('admin').post(`/gps-devices/${ID.serwis}/mount`, { vehicleId: ID.vehicle }).expect(409)).body.extensions.code,
      ).toBe('GPS_DEVICE_IN_SERVICE');
      expect(
        (await as('admin').post(`/gps-devices/${ID.used}/mount`, { vehicleId: ID.vehicle }).expect(409)).body.extensions,
      ).toMatchObject({ code: 'GPS_DEVICE_MOUNTED_ELSEWHERE', vehicle: { plateNumber: 'WX 22224' } });
      for (const vehicleId of [ID.offVehicle, ID.missing]) {
        expect(
          (await as('admin').post(`/gps-devices/${ID.free}/mount`, { vehicleId }).expect(422)).body.extensions.code,
        ).toBe('GPS_DEVICE_VEHICLE_NOT_MOUNTABLE');
      }
      await as('admin').post(`/gps-devices/${ID.free}/mount`, { vehicleId: 'WX 11113' }).expect(400);
    });

    it('unmount of a free device → 422 GPS_DEVICE_NOT_MOUNTED; to=uzywany → 400', async () => {
      expect(
        (await as('admin').post(`/gps-devices/${ID.free}/unmount`, { to: 'wolny' }).expect(422)).body.extensions.code,
      ).toBe('GPS_DEVICE_NOT_MOUNTED');
      await as('admin').post(`/gps-devices/${ID.used}/unmount`, { to: 'uzywany' }).expect(400);
    });

    it('serwis on a mounted device → 409 GPS_DEVICE_NOT_FREE', async () => {
      expect((await as('admin').post(`/gps-devices/${ID.used}/serwis`).expect(409)).body.extensions.code).toBe(
        'GPS_DEVICE_NOT_FREE',
      );
    });

    it('PATCH: note only; ID only; both', async () => {
      const res = await as('opiekun').patch(`/gps-devices/${ID.free}`, { notes: 'sprawny' }).expect(200);
      expect(res.body).toMatchObject({ notes: 'sprawny', gpsId: '864275049183274' });
      const idOnly = await as('opiekun').patch(`/gps-devices/${ID.serwis}`, { gpsId: ' IMEI-130 ' }).expect(200);
      expect(idOnly.body).toMatchObject({ gpsId: 'IMEI-130', status: 'serwis' });
      const both = await as('admin').patch(`/gps-devices/${ID.used}`, { gpsId: 'IMEI-101', notes: '' }).expect(200);
      expect(both.body).toMatchObject({ gpsId: 'IMEI-101', notes: null, status: 'uzywany' });
    });

    it.each([
      {},
      { gpsId: null },
      { gpsId: '' },
      { gpsId: '  ' },
      { gpsId: 'i'.repeat(65) },
      { status: 'serwis' },
      { number: null },
      { number: '  ' },
      { number: 'UNKNOWN' },
      { number: 'x'.repeat(33) },
    ])(
      'PATCH 400 for %j (empty body; an ID cannot be cleared; an invalid number)',
      async (body) => {
        await as('opiekun').patch(`/gps-devices/${ID.free}`, body).expect(400);
        expect(repo.devices.get(ID.free)?.gpsId).toBe('864275049183274');
      },
    );

    it("PATCH 409 GPS_DEVICE_GPS_ID_TAKEN for another device's ID (case-sensitive); nothing written", async () => {
      const res = await as('opiekun').patch(`/gps-devices/${ID.serwis}`, { gpsId: '864275049183274' }).expect(409);
      expect(res.body.extensions).toEqual({
        code: 'GPS_DEVICE_GPS_ID_TAKEN',
        device: { id: ID.free, number: '4412 553 117', gpsId: '864275049183274', status: 'wolny' },
      });
      expect(repo.devices.get(ID.serwis)?.gpsId).toBeNull();
      await as('opiekun').patch(`/gps-devices/${ID.serwis}`, { gpsId: 'ABC' }).expect(200);
      await as('opiekun').patch(`/gps-devices/${ID.used}`, { gpsId: 'abc' }).expect(200);
    });

    describe('PATCH number — admin only (gps_devices.rename, 2026-11-06)', () => {
      it('admin: 200, the number trimmed; ID and note untouched', async () => {
        const res = await as('admin').patch(`/gps-devices/${ID.free}`, { number: ' 4412 553 199 ' }).expect(200);
        expect(res.body).toMatchObject({ id: ID.free, number: '4412 553 199', gpsId: '864275049183274', status: 'wolny' });
        expect(repo.devices.get(ID.free)?.number).toBe('4412 553 199');
      });

      it.each([
        { number: '4412 553 199' },
        { number: '4412 553 117' },
        { number: '4412 553 199', notes: 'x' },
      ])('opiekun %j → 403 GPS_DEVICE_RENAME_FORBIDDEN (RFC 7807), nothing written', async (body) => {
        const res = await as('opiekun').patch(`/gps-devices/${ID.free}`, body).expect(403);
        expect(res.body).toMatchObject({
          status: 403,
          detail: 'Tylko administrator może zmienić numer urządzenia.',
          extensions: { code: 'GPS_DEVICE_RENAME_FORBIDDEN' },
        });
        expect(repo.devices.get(ID.free)).toMatchObject({ number: '4412 553 117', notes: null });
        expect(repo.log).toEqual([]);
      });

      it("admin: 409 GPS_DEVICE_NUMBER_TAKEN for another live device's number, with the holder", async () => {
        const res = await as('admin').patch(`/gps-devices/${ID.free}`, { number: '4412 553 101' }).expect(409);
        expect(res.body.extensions).toEqual({
          code: 'GPS_DEVICE_NUMBER_TAKEN',
          device: { id: ID.used, number: '4412 553 101', gpsId: null, status: 'uzywany' },
        });
        expect(repo.log).toEqual([]);
      });

      it("admin: 409 GPS_DEVICE_NUMBER_IS_GPS_ID for a live device's ID, with that device", async () => {
        const res = await as('admin').patch(`/gps-devices/${ID.serwis}`, { number: '864275049183274' }).expect(409);
        expect(res.body.extensions).toEqual({
          code: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
          device: { id: ID.free, number: '4412 553 117', gpsId: '864275049183274', status: 'wolny' },
        });
        expect(repo.log).toEqual([]);
      });
    });

    it('DELETE: 204 for a free device, 409 GPS_DEVICE_DELETE_FORBIDDEN_STATE for a mounted one, 404 unknown', async () => {
      await as('admin').del(`/gps-devices/${ID.free}`).expect(204);
      expect((await as('admin').del(`/gps-devices/${ID.used}`).expect(409)).body.extensions.code).toBe(
        'GPS_DEVICE_DELETE_FORBIDDEN_STATE',
      );
      await as('admin').del(`/gps-devices/${ID.missing}`).expect(404);
    });
  });

  describe('authorization (gps_devices.read / .manage — admin + opiekun)', () => {
    const calls: Array<[string, (role?: string) => request.Test]> = [
      ['GET /gps-devices', (r) => (r ? as(r).get('/gps-devices') : http().get('/api/v1/gps-devices'))],
      ['GET /gps-devices/mountable-vehicles', (r) => (r ? as(r).get('/gps-devices/mountable-vehicles') : http().get('/api/v1/gps-devices/mountable-vehicles'))],
      ['POST /gps-devices', (r) => (r ? as(r).post('/gps-devices', { number: 'Z-1', gpsId: 'Z-ID' }) : http().post('/api/v1/gps-devices').send({ number: 'Z-1', gpsId: 'Z-ID' }))],
      ['PATCH /gps-devices/:id', (r) => (r ? as(r).patch(`/gps-devices/${ID.free}`, { notes: 'x' }) : http().patch(`/api/v1/gps-devices/${ID.free}`).send({ notes: 'x' }))],
      ['POST /gps-devices/:id/mount', (r) => (r ? as(r).post(`/gps-devices/${ID.free}/mount`, { vehicleId: ID.vehicle }) : http().post(`/api/v1/gps-devices/${ID.free}/mount`))],
      ['POST /gps-devices/:id/unmount', (r) => (r ? as(r).post(`/gps-devices/${ID.used}/unmount`, { to: 'wolny' }) : http().post(`/api/v1/gps-devices/${ID.used}/unmount`))],
      ['POST /gps-devices/:id/serwis', (r) => (r ? as(r).post(`/gps-devices/${ID.free}/serwis`) : http().post(`/api/v1/gps-devices/${ID.free}/serwis`))],
      ['POST /gps-devices/:id/wolny', (r) => (r ? as(r).post(`/gps-devices/${ID.serwis}/wolny`) : http().post(`/api/v1/gps-devices/${ID.serwis}/wolny`))],
      ['DELETE /gps-devices/:id', (r) => (r ? as(r).del(`/gps-devices/${ID.free}`) : http().delete(`/api/v1/gps-devices/${ID.free}`))],
    ];

    it.each(calls)('401 without authentication: %s', async (_name, call) => {
      await call().expect(401);
    });

    it.each(calls.flatMap(([name, call]) => OTHER_ROLES.map((role) => [name, role, call] as const)))(
      '403: %s as %s, nothing written',
      async (_name, role, call) => {
        await call(role).expect(403);
        expect(repo.log).toEqual([]);
      },
    );
  });

  describe('@Audit identity (target type GpsDevice, key = device id)', () => {
    it.each([
      ['create', 'gpsDevice.create'],
      ['update', 'gpsDevice.update'],
      ['mount', 'gpsDevice.mount'],
      ['unmount', 'gpsDevice.unmount'],
      ['toService', 'gpsDevice.toService'],
      ['toFree', 'gpsDevice.toFree'],
      ['remove', 'gpsDevice.delete'],
    ])('%s → %s', (method, action) => {
      const cfg = readAuditConfig(GpsDevicesController, method) as AuditConfig | undefined;
      expect(cfg).toMatchObject({ action, targetType: 'GpsDevice' });
      expect(cfg?.manualTransaction).toBeUndefined();
      const key =
        method === 'create'
          ? cfg?.targetKey?.({}, { id: ID.free })
          : cfg?.targetKey?.({ params: { id: ID.used } }, undefined);
      expect(key).toBe(method === 'create' ? ID.free : ID.used);
    });

    // docs/37 — a mount can ADD and an unmount DROP the vehicle's
    // `gpsAgreementScan` mark, which changes «Braki we flocie» in «Opieka».
    it.each([['mount'], ['unmount']] as const)('%s publishes the live topics vehicle + carrier', (method) => {
      const topics = resolveLiveTopics(new Reflector(), [
        GpsDevicesController.prototype[method],
        GpsDevicesController,
      ]);
      expect(topics).toEqual(['vehicle', 'carrier']);
    });

    it('the reads carry no @Audit', () => {
      expect(readAuditConfig(GpsDevicesController, 'list')).toBeUndefined();
      expect(readAuditConfig(GpsDevicesController, 'mountableVehicles')).toBeUndefined();
    });
  });
});
