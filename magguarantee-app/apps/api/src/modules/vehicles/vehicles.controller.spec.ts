import 'reflect-metadata';

import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { rolesSatisfying, type Permission, type Role } from '@magguarantee/shared';

import {
  CarrierOwnershipGuard,
  OpiekunOwnershipGuard,
} from '../../common/guards';
import { makeAuthUser, withRole } from '../../common/testing/make-auth-user';
import { PERMISSIONS_METADATA_KEY } from '../auth/auth.constants';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { VehicleDailyKmService } from './vehicle-daily-km.service';
import { VehiclesController } from './vehicles.controller';
import type { VehiclesService } from './vehicles.service';
import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';

/**
 * Authorization unit tests for `VehiclesController`.
 *
 * Carriers (`przewoznik`) are view-only for vehicles — they may LIST and
 * READ vehicles but never update/(de|re)activate them; create/delete already
 * excluded carriers. Only `admin`/`opiekun` reach the mutating handlers.
 * Mirrors the already-correct trailers controller (docs/03-roles.md).
 *
 * Track B (docs/25 §3 B2): the routes carry `@RequirePermission` instead of
 * `@Roles` — `vehicles.read`, `fleet.write`, `km.read`, `km.verify`. Two
 * layers are asserted (same pattern as `claims.controller.roles.spec.ts`):
 *  1. The `@RequirePermission(...)` metadata on the handlers is exactly the
 *     requirement recorded in the generated fixture
 *     (`common/authz/__fixtures__/endpoint-permissions.snapshot.json`), and
 *     the catalog maps it onto the documented role set.
 *  2. `PermissionsGuard` rejects a `przewoznik` user (built like
 *     `JwtAccessStrategy` builds it, `makeAuthUser` / `withRole`) on those
 *     mutations (403) and passes a `przewoznik` through on the GET routes —
 *     over the same role matrices the former `RolesGuard` checks used.
 */

const reflector = new Reflector();

function handlerOf(
  name: keyof VehiclesController,
): (...args: never[]) => unknown {
  return VehiclesController.prototype[name] as (...args: never[]) => unknown;
}

/** The live requirement, resolved like `PermissionsGuard` does (handler, then class). */
function requiredFor(handlerName: keyof VehiclesController): Permission[] {
  const meta = reflector.getAllAndOverride<Permission[] | undefined>(
    PERMISSIONS_METADATA_KEY,
    [handlerOf(handlerName), VehiclesController],
  );
  return meta ?? [];
}

/** Who the catalog admits through that requirement (leader rule as in the snapshot). */
function admittedRoles(handlerName: keyof VehiclesController): Role[] {
  return rolesSatisfying(requiredFor(handlerName), { lider: true });
}

/** Minimal `ExecutionContext` carrying the given user on `req.user`. */
function ctxFor(
  handlerName: keyof VehiclesController,
  user: AuthUser | undefined,
): ExecutionContext {
  const handler = handlerOf(handlerName);
  return {
    getHandler: () => handler,
    getClass: () => VehiclesController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

const carrierUser: AuthUser = makeAuthUser('przewoznik', {
  sub: 'u-carrier',
  login: 'przewoznik1',
  email: 'przewoznik1@example.com',
  name: 'Carrier One',
  mustChangePassword: false,
});

/** Mutating routes the carrier-lockdown wave removed `przewoznik` from. */
const LOCKED_MUTATIONS: (keyof VehiclesController)[] = [
  'update',
  'deactivate',
  'reactivate',
];

/** Read routes the carrier MUST keep access to. */
const READ_ONLY: (keyof VehiclesController)[] = ['list', 'getById'];

describe('VehiclesController — authorization', () => {
  const guard = new PermissionsGuard(reflector);

  describe('@RequirePermission metadata', () => {
    it.each(LOCKED_MUTATIONS)('%s requires exactly fleet.write', (handler) => {
      expect(requiredFor(handler)).toEqual(['fleet.write']);
    });

    it.each(LOCKED_MUTATIONS)(
      '%s admits only admin + opiekun (no przewoznik)',
      (handler) => {
        const roles = admittedRoles(handler);
        expect([...roles].sort()).toEqual(['admin', 'opiekun']);
        expect(roles).not.toContain('przewoznik');
      },
    );

    it.each(READ_ONLY)('%s requires exactly vehicles.read', (handler) => {
      expect(requiredFor(handler)).toEqual(['vehicles.read']);
    });

    it.each(READ_ONLY)('%s still admits przewoznik to view', (handler) => {
      expect(admittedRoles(handler)).toContain('przewoznik');
    });

    it('create still excludes przewoznik (unchanged)', () => {
      expect(requiredFor('create')).toEqual(['fleet.write']);
      expect(admittedRoles('create')).not.toContain('przewoznik');
    });

    it('delete still excludes przewoznik (unchanged)', () => {
      expect(requiredFor('delete')).toEqual(['fleet.write']);
      expect(admittedRoles('delete')).not.toContain('przewoznik');
    });
  });

  describe('PermissionsGuard against a przewoznik user', () => {
    it.each(LOCKED_MUTATIONS)('rejects przewoznik on %s with 403', (handler) => {
      expect(() => guard.canActivate(ctxFor(handler, carrierUser))).toThrow(
        ForbiddenException,
      );
    });

    it.each(READ_ONLY)('allows przewoznik on %s', (handler) => {
      expect(guard.canActivate(ctxFor(handler, carrierUser))).toBe(true);
    });

    it.each(LOCKED_MUTATIONS)('still allows admin on %s', (handler) => {
      const adminUser: AuthUser = withRole(carrierUser, 'admin');
      expect(guard.canActivate(ctxFor(handler, adminUser))).toBe(true);
    });

    it.each(LOCKED_MUTATIONS)('still allows opiekun on %s', (handler) => {
      const opiekunUser: AuthUser = withRole(carrierUser, 'opiekun');
      expect(guard.canActivate(ctxFor(handler, opiekunUser))).toBe(true);
    });
  });

  // ── Daily km (Phase 7 REWORK #3 weryfikator km-board) ────

  describe('km-board / daily-km WRITE authorization (weryfikator + admin)', () => {
    // NOTE: `getDailyKm` (the READ) is intentionally NOT here — it now fans out
    // by role like `getById` (carrier reads own machines' km calendar). The
    // WRITE (`setDailyKm`) and the global board (`kmBoard`) stay locked.
    const DAILY_KM_HANDLERS: (keyof VehiclesController)[] = [
      'setDailyKm',
      'kmBoard',
    ];

    it.each(DAILY_KM_HANDLERS)('%s requires exactly km.verify', (handler) => {
      expect(requiredFor(handler)).toEqual(['km.verify']);
    });

    it.each(DAILY_KM_HANDLERS)(
      '%s admits only weryfikator + admin',
      (handler) => {
        const roles = admittedRoles(handler);
        expect([...roles].sort()).toEqual(['admin', 'weryfikator']);
      },
    );

    it.each(DAILY_KM_HANDLERS)('allows weryfikator on %s', (handler) => {
      const wer: AuthUser = withRole(carrierUser, 'weryfikator');
      expect(guard.canActivate(ctxFor(handler, wer))).toBe(true);
    });

    it.each(DAILY_KM_HANDLERS)('allows admin on %s', (handler) => {
      const adm: AuthUser = withRole(carrierUser, 'admin');
      expect(guard.canActivate(ctxFor(handler, adm))).toBe(true);
    });

    it.each(['przewoznik', 'eksport', 'planista', 'dyspozytor', 'opiekun'] as const)(
      'rejects %s on the daily-km WRITE endpoints (403)',
      (role) => {
        const u: AuthUser = withRole(carrierUser, role);
        for (const handler of DAILY_KM_HANDLERS) {
          expect(() => guard.canActivate(ctxFor(handler, u))).toThrow(
            ForbiddenException,
          );
        }
      },
    );
  });

  // ── getDailyKm READ — fans out by role like getById ──────
  //
  // Regression for the carrier km-calendar 403 bug: the GET must read the same
  // role set as `getById` and be scoped by the ownership guards. We assert both
  // the `@RequirePermission` metadata + `PermissionsGuard`, and the
  // ownership-guard behavior (carrier own → OK, carrier foreign → 403,
  // weryfikator → OK via short-circuit).

  describe('getDailyKm READ authorization (role fan-out like getById)', () => {
    it('requires exactly km.read', () => {
      expect(requiredFor('getDailyKm')).toEqual(['km.read']);
    });

    it('reads the getById role set plus weryfikator + eksport (Historia + eksport km-calendar)', () => {
      // getDailyKm fans out exactly like getById for the carrier/opiekun/planner
      // roles, ADDITIONALLY keeps weryfikator (its original audience), AND grants
      // eksport — its read-only delegation modal renders the vehicle km-calendar
      // (DelegationKmCalendar → useVehicleDailyKmHistory). eksport has all-access
      // read on outflows + the related km (docs/03-roles.md matrix «Видеть
      // выезды» + km-report all-access), so it must reach this READ for ANY
      // vehicle. The WRITE (PUT/DELETE) stays weryfikator/admin-only.
      expect([...admittedRoles('getDailyKm')].sort()).toEqual([
        'admin',
        'dyspozytor',
        'eksport',
        'opiekun',
        'planista',
        'przewoznik',
        'weryfikator',
      ]);
      const byIdRoles = admittedRoles('getById');
      for (const r of byIdRoles) {
        expect(admittedRoles('getDailyKm')).toContain(r);
      }
    });

    it('km.read admits przewoznik and weryfikator', () => {
      const roles = admittedRoles('getDailyKm');
      expect(roles).toContain('przewoznik');
      expect(roles).toContain('weryfikator');
    });

    it.each([
      'admin',
      'opiekun',
      'planista',
      'dyspozytor',
      'przewoznik',
      'weryfikator',
      'eksport',
    ] as const)('PermissionsGuard allows %s on getDailyKm', (role) => {
      const u: AuthUser = withRole(carrierUser, role);
      expect(guard.canActivate(ctxFor('getDailyKm', u))).toBe(true);
    });

    // Regression: eksport opening the read-only delegation modal renders the
    // vehicle km-calendar (DelegationKmCalendar → useVehicleDailyKmHistory),
    // which hits GET /vehicles/:id/daily-km. eksport USED to 403 here; it must
    // now pass (see the allow block above). `pracownik` stays out — it has no
    // delegation/km read in docs/03-roles.md.
    it.each(['pracownik'] as const)(
      'PermissionsGuard rejects %s on getDailyKm (403)',
      (role) => {
        const u: AuthUser = withRole(carrierUser, role);
        expect(() => guard.canActivate(ctxFor('getDailyKm', u))).toThrow(
          ForbiddenException,
        );
      },
    );
  });

  // Ownership-guard scoping on getDailyKm. Built with a stubbed Prisma + a full
  // request context (user + params) so the guards actually resolve vehicleId →
  // carrierId. The handler carries `@CarrierOwns('id','param','vehicleId')` and
  // `@OpiekunOwns('id','param','vehicleId')`.

  describe('getDailyKm ownership scoping', () => {
    const VEHICLE_ID = 'veh-1';
    const OWN_CARRIER_ID = 'car-own';
    const OTHER_CARRIER_ID = 'car-other';

    /**
     * Stub PrismaService: the vehicle `veh-1` belongs to `car-own`; the carrier
     * profile for user `u-carrier` is `car-own`.
     */
    function prismaStub(vehicleCarrierId: string | null) {
      return {
        client: {
          vehicle: {
            findFirst: async () =>
              vehicleCarrierId === null
                ? null
                : { carrierId: vehicleCarrierId },
          },
          carrier: {
            findFirst: async ({
              where,
            }: {
              where: { userId?: string; id?: string };
            }) => {
              // carrier-guard path: resolve caller's carrier profile
              if (where.userId === 'u-carrier') return { id: OWN_CARRIER_ID };
              // opiekun-guard path: resolve carrier row by id
              if (where.id) return { id: where.id, opiekunId: 'op-x' };
              return null;
            },
          },
        },
      } as unknown as import('../prisma/prisma.service').PrismaService;
    }

    function ownershipCtx(
      user: AuthUser,
      vehicleId: string,
    ): ExecutionContext {
      const handler = handlerOf('getDailyKm');
      return {
        getHandler: () => handler,
        getClass: () => VehiclesController,
        switchToHttp: () => ({
          getRequest: () => ({ user, params: { id: vehicleId } }),
          getResponse: () => ({}),
          getNext: () => undefined,
        }),
      } as unknown as ExecutionContext;
    }

    it('(1) przewoznik reads OWN vehicle daily-km → allowed', async () => {
      const carrierGuard = new CarrierOwnershipGuard(
        reflector,
        prismaStub(OWN_CARRIER_ID),
      );
      const u: AuthUser = withRole(carrierUser, 'przewoznik');
      await expect(
        carrierGuard.canActivate(ownershipCtx(u, VEHICLE_ID)),
      ).resolves.toBe(true);
    });

    it('(2) przewoznik reads a FOREIGN vehicle daily-km → 403 (no IDOR)', async () => {
      const carrierGuard = new CarrierOwnershipGuard(
        reflector,
        prismaStub(OTHER_CARRIER_ID),
      );
      const u: AuthUser = withRole(carrierUser, 'przewoznik');
      await expect(
        carrierGuard.canActivate(ownershipCtx(u, VEHICLE_ID)),
      ).rejects.toThrow(ForbiddenException);
    });

    it('(3) weryfikator reads ANY vehicle daily-km → both ownership guards short-circuit', async () => {
      const wer: AuthUser = withRole(carrierUser, 'weryfikator');
      // Foreign carrier on the vehicle — irrelevant, weryfikator is not scoped.
      const carrierGuard = new CarrierOwnershipGuard(
        reflector,
        prismaStub(OTHER_CARRIER_ID),
      );
      const opiekunGuard = new OpiekunOwnershipGuard(
        reflector,
        prismaStub(OTHER_CARRIER_ID),
      );
      await expect(
        carrierGuard.canActivate(ownershipCtx(wer, VEHICLE_ID)),
      ).resolves.toBe(true);
      await expect(
        opiekunGuard.canActivate(ownershipCtx(wer, VEHICLE_ID)),
      ).resolves.toBe(true);
    });
  });

  // ── daily-km explanation (docs/31 §5.3) ──────────────────

  describe('explainDailyKm authorization (km.explain — admin + planista)', () => {
    it('requires exactly km.explain', () => {
      expect(requiredFor('explainDailyKm')).toEqual(['km.explain']);
    });

    it('admits only admin + planista (the vehicle scope is the service’s)', () => {
      expect([...admittedRoles('explainDailyKm')].sort()).toEqual(['admin', 'planista']);
    });

    it.each(['admin', 'planista'] as const)('PermissionsGuard allows %s', (role) => {
      const u: AuthUser = withRole(carrierUser, role);
      expect(guard.canActivate(ctxFor('explainDailyKm', u))).toBe(true);
    });

    it('PermissionsGuard allows a planista-lider too (same right, wider scope)', () => {
      const u: AuthUser = withRole(carrierUser, 'planista', { lider: true });
      expect(guard.canActivate(ctxFor('explainDailyKm', u))).toBe(true);
    });

    it.each(['weryfikator', 'opiekun', 'dyspozytor', 'eksport', 'pracownik', 'przewoznik'] as const)(
      'PermissionsGuard rejects %s (403)',
      (role) => {
        const u: AuthUser = withRole(carrierUser, role);
        expect(() => guard.canActivate(ctxFor('explainDailyKm', u))).toThrow(ForbiddenException);
      },
    );

    it('carries no ownership decorator (admin / planista are not ownership-scoped)', async () => {
      const prisma = {
        client: { vehicle: { findFirst: async () => null }, carrier: { findFirst: async () => null } },
      } as unknown as import('../prisma/prisma.service').PrismaService;
      const handler = handlerOf('explainDailyKm');
      const ctx = {
        getHandler: () => handler,
        getClass: () => VehiclesController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: withRole(carrierUser, 'planista'),
            params: { id: 'veh-1', date: '2026-06-08' },
          }),
          getResponse: () => ({}),
          getNext: () => undefined,
        }),
      } as unknown as ExecutionContext;
      await expect(new OpiekunOwnershipGuard(reflector, prisma).canActivate(ctx)).resolves.toBe(true);
      await expect(new CarrierOwnershipGuard(reflector, prisma).canActivate(ctx)).resolves.toBe(true);
    });
  });

  // ── km-report (read-only, role-scoped) ───────────────────

  describe('km-report authorization', () => {
    it('requires exactly km.read', () => {
      expect(requiredFor('kmReport')).toEqual(['km.read']);
    });

    it('is open to planista / dyspozytor / eksport / admin / weryfikator / przewoznik / opiekun', () => {
      expect([...admittedRoles('kmReport')].sort()).toEqual([
        'admin',
        'dyspozytor',
        'eksport',
        'opiekun',
        'planista',
        'przewoznik',
        'weryfikator',
      ]);
    });

    it.each([
      'planista',
      'dyspozytor',
      'eksport',
      'admin',
      'weryfikator',
      'przewoznik',
      'opiekun',
    ] as const)('allows %s on kmReport', (role) => {
      const u: AuthUser = withRole(carrierUser, role);
      expect(guard.canActivate(ctxFor('kmReport', u))).toBe(true);
    });

    it.each(['pracownik'] as const)(
      'rejects %s on kmReport (403)',
      (role) => {
        const u: AuthUser = withRole(carrierUser, role);
        expect(() => guard.canActivate(ctxFor('kmReport', u))).toThrow(
          ForbiddenException,
        );
      },
    );
  });
});

// ─── download access log (2026-08-14 logging audit, item 22) ───

describe('VehiclesController.downloadAttachment — access log', () => {
  afterEach(() => jest.restoreAllMocks());

  function controllerWith(downloadAttachment: jest.Mock): VehiclesController {
    return new VehiclesController(
      { downloadAttachment } as unknown as VehiclesService,
      {} as unknown as VehicleDailyKmService,
      fakeDataFillMode(),
    );
  }

  it('logs ids + category + requester (no filename) and streams the file', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const pipe = jest.fn();
    const download = jest.fn(async () => ({
      object: { body: { pipe }, contentType: 'application/pdf', contentLength: 3 },
      fileName: 'porozumienie Kowalski.pdf',
      mimeType: 'application/pdf',
      category: 'agreement',
    }));
    const res = { setHeader: jest.fn() } as unknown as Response;
    const planista: AuthUser = withRole(carrierUser, 'planista', { sub: 'u-plan' });

    await controllerWith(download).downloadAttachment(
      planista,
      'veh-1',
      'att-1',
      { ip: '203.0.113.9' } as Request,
      res,
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toEqual({
      msg: 'attachment downloaded',
      entity: 'Vehicle',
      entityId: 'veh-1',
      attachmentId: 'att-1',
      category: 'agreement',
      userId: 'u-plan',
      role: 'planista',
      ip: '203.0.113.9',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Kowalski');
    expect(pipe).toHaveBeenCalledWith(res);
  });

  it('does not log when the download is refused', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const download = jest.fn(async () => {
      throw new NotFoundException('Załącznik nie znaleziony');
    });
    const res = { setHeader: jest.fn() } as unknown as Response;

    await expect(
      controllerWith(download).downloadAttachment(
        carrierUser,
        'veh-1',
        'att-x',
        {} as Request,
        res,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(log).not.toHaveBeenCalled();
  });
});

// ─── docs/31 stage 12 — the removed `gpsMobilePhone` key ───
//
// The old vehicle column of the GPS device number is gone; a request that still
// carries the key is a 400 `unrecognized_keys` on create and update, in a JSON
// body and in multipart (an EMPTY multipart part included — the coercion keeps
// it so the strict schema sees it). Nothing reaches the service. The device
// number field is `gpsDeviceNumber`.

describe('VehiclesController create / update — the removed gpsMobilePhone (docs/31 stage 12)', () => {
  const UUID = '7d1f9a54-2a4e-4b39-8a3c-4ce1a3f1b001';
  const admin: AuthUser = withRole(carrierUser, 'admin', { sub: 'u-admin' });

  /** A valid create body as JSON (typed values). */
  const CREATE_JSON = {
    carrierId: UUID,
    plateNumber: 'WX 11113',
    plannerId: UUID,
    dispatchTeamId: UUID,
    certificateL: true,
    type: 'STD',
    gb: true,
    it: true,
    rateDe: 0.5,
    rateUe: 0.5,
    rateExport: 0.5,
    rateImport: 0.5,
  };

  /** The same body as multipart text parts. */
  const CREATE_MULTIPART: Record<string, string> = Object.fromEntries(
    Object.entries(CREATE_JSON).map(([k, v]) => [k, String(v)]),
  );

  function setup() {
    const create = jest.fn(async () => ({ id: 'v-new' }));
    const update = jest.fn(async () => ({ id: 'v-1' }));
    const controller = new VehiclesController(
      { create, update } as unknown as VehiclesService,
      {} as unknown as VehicleDailyKmService,
      fakeDataFillMode(),
    );
    return { controller, create, update };
  }

  async function badRequestIssues(p: Promise<unknown>): Promise<unknown> {
    try {
      await p;
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      return ((err as BadRequestException).getResponse() as { issues?: unknown }).issues;
    }
    throw new Error('expected a 400');
  }

  const UNRECOGNIZED = [
    expect.objectContaining({
      code: 'unrecognized_keys',
      message: expect.stringContaining('gpsMobilePhone'),
    }),
  ];

  it.each([
    ['JSON, a number', { ...CREATE_JSON, gpsMobilePhone: '600' }],
    ['JSON, next to gpsDeviceNumber', { ...CREATE_JSON, gpsDeviceNumber: '600', gpsMobilePhone: '600' }],
    ['multipart, a number', { ...CREATE_MULTIPART, gpsMobilePhone: '600' }],
    ['multipart, an EMPTY part', { ...CREATE_MULTIPART, gpsMobilePhone: '' }],
  ])('POST /vehicles (%s) → 400 unrecognized_keys, the service is not called', async (_label, body) => {
    const { controller, create } = setup();
    await expect(badRequestIssues(controller.create(admin, body, undefined))).resolves.toEqual(UNRECOGNIZED);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['JSON, a number', { gpsMobilePhone: '600' }],
    ['JSON, null', { gpsMobilePhone: null }],
    ['JSON, next to gpsDeviceNumber', { gpsDeviceNumber: '600', gpsMobilePhone: '600' }],
    ['multipart, a number', { gpsMobilePhone: '600' }],
    ['multipart, an EMPTY part', { gpsMobilePhone: '' }],
  ])('PATCH /vehicles/:id (%s) → 400 unrecognized_keys, the service is not called', async (_label, body) => {
    const { controller, update } = setup();
    await expect(badRequestIssues(controller.update(admin, 'v-1', body, undefined))).resolves.toEqual(UNRECOGNIZED);
    expect(update).not.toHaveBeenCalled();
  });

  it('gpsDeviceNumber is the field: POST and PATCH pass the trimmed number to the service', async () => {
    const { controller, create, update } = setup();
    await controller.create(admin, { ...CREATE_MULTIPART, gpsDeviceNumber: ' 4412 553 101 ' }, undefined);
    expect(create).toHaveBeenCalledWith(admin, expect.objectContaining({ gpsDeviceNumber: '4412 553 101' }), []);
    await controller.update(admin, 'v-1', { gpsDeviceNumber: '' }, undefined);
    expect(update).toHaveBeenCalledWith('v-1', expect.objectContaining({ gpsDeviceNumber: null }), [], admin);
  });

  // 2026-11-12 — umowa GPS / porozumienie have no expiry. A browser tab opened
  // before the release still sends `gpsExpiresAt` / `agreementExpiresAt`: the
  // save must go through (no 400, no 422) and the service never sees the date.
  describe('the legacy expiry parts of a stale tab (2026-11-12)', () => {
    const opiekun: AuthUser = withRole(carrierUser, 'opiekun', { sub: 'u-op' });
    const LEGACY = { gpsExpiresAt: '2027-06-30', agreementExpiresAt: '30.06.2027' };

    /** The dto argument of the n-th call of a service fake. */
    function dtoOf(fn: jest.Mock, argIndex: number): Record<string, unknown> {
      const calls = fn.mock.calls as unknown as unknown[][];
      return calls[0]?.[argIndex] as Record<string, unknown>;
    }

    it.each([
      ['multipart text parts', { ...CREATE_MULTIPART, ...LEGACY }],
      ['empty multipart parts', { ...CREATE_MULTIPART, gpsExpiresAt: '', agreementExpiresAt: '' }],
      ['a JSON body', { ...CREATE_JSON, ...LEGACY }],
    ])('POST /vehicles with %s → the service is called, without the date keys', async (_label, body) => {
      const { controller, create } = setup();
      await expect(controller.create(opiekun, body, undefined)).resolves.toEqual({ id: 'v-new' });
      expect(create).toHaveBeenCalledTimes(1);
      const dto = dtoOf(create, 1);
      expect(dto).toMatchObject({ plateNumber: 'WX 11113' });
      expect(dto).not.toHaveProperty('gpsExpiresAt');
      expect(dto).not.toHaveProperty('agreementExpiresAt');
    });

    it.each([
      ['multipart text parts', { notes: 'zmiana', ...LEGACY }],
      ['a JSON null', { notes: 'zmiana', gpsExpiresAt: null, agreementExpiresAt: null }],
    ])('PATCH /vehicles/:id with %s → the service is called, without the date keys', async (_label, body) => {
      const { controller, update } = setup();
      await expect(controller.update(opiekun, 'v-1', body, undefined)).resolves.toEqual({ id: 'v-1' });
      expect(update).toHaveBeenCalledWith('v-1', expect.objectContaining({ notes: 'zmiana' }), [], opiekun);
      const dto = dtoOf(update, 1);
      expect(dto).not.toHaveProperty('gpsExpiresAt');
      expect(dto).not.toHaveProperty('agreementExpiresAt');
    });
  });
});
