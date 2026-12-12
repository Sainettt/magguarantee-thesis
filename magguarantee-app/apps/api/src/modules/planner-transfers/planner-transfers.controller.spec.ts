// Route-level contract of the planner transfer surface (docs/13, docs/29
// §3.1): who reaches each handler, which routes the opiekun ownership guard
// scopes, and the audit action of every mutation. The resource-level rules
// (lider of fromPlanner, author, current planista) are covered by
// `planner-transfers.service.spec.ts`.
//
// Track B (docs/25 §3 B2): the routes carry `@RequirePermission` instead of
// `@Roles`. Same two layers as `delegations.controller.spec.ts`:
//   1. the `@RequirePermission(...)` metadata on each handler is exactly the
//      requirement recorded in the generated fixture
//      (`common/authz/__fixtures__/endpoint-permissions.snapshot.json`), and
//      the catalog maps it onto the documented role set — counting the leader
//      flag, as the snapshot does (approve / reject: a planista only as lider);
//   2. `PermissionsGuard` lets through / refuses users built the way
//      `JwtAccessStrategy` builds them (`makeAuthUser(role, { lider })`), over
//      the same role matrices the former `RolesGuard` checks used.

import 'reflect-metadata';

import { ExecutionContext, ForbiddenException, type ArgumentMetadata } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import {
  CreatePlannerResignationSchema,
  PLANNER_TRANSFER_REASON_INVALID,
  UnassignVehiclePlannerSchema,
  rolesSatisfying,
  type Permission,
  type Role,
} from '@magguarantee/shared';

import { AUDIT_METADATA_KEY } from '../../common/audit/audit.constants';
import type { AuditConfig } from '../../common/audit/audit.decorator';
import { OPIEKUN_OWNERSHIP_KEY, OpiekunOwnershipGuard } from '../../common/guards';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import { PERMISSIONS_METADATA_KEY } from '../auth/auth.constants';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { resolveLiveTopics } from '../live/live-topic.decorator';
import { PlannerTransfersController } from './planner-transfers.controller';

const reflector = new Reflector();

type Handler = keyof PlannerTransfersController;

function handlerOf(name: Handler): (...args: never[]) => unknown {
  return PlannerTransfersController.prototype[name] as (...args: never[]) => unknown;
}

function meta<T>(key: string, name: Handler): T | undefined {
  return reflector.get<T | undefined>(key, handlerOf(name));
}

/** The live requirement, resolved like `PermissionsGuard` does (handler, then class). */
function requiredFor(name: Handler): Permission[] {
  return (
    reflector.getAllAndOverride<Permission[] | undefined>(PERMISSIONS_METADATA_KEY, [
      handlerOf(name),
      PlannerTransfersController,
    ]) ?? []
  );
}

/** Who the catalog admits through that requirement (leader rule as in the snapshot). */
function admittedRoles(name: Handler): Role[] {
  return rolesSatisfying(requiredFor(name), { lider: true });
}

function ctxFor(name: Handler, role: Role, lider = false): ExecutionContext {
  const user: AuthUser = makeAuthUser(role, {
    sub: 'u-1',
    login: 'u',
    email: 'u@example.com',
    name: 'U',
    mustChangePassword: false,
    ...(lider ? { lider: true } : {}),
  });
  return {
    getHandler: () => handlerOf(name),
    getClass: () => PlannerTransfersController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

const EXPECTED_PERMISSIONS: Record<Handler, Permission[]> = {
  request: ['vehicles.planner_transfer.request'],
  history: ['vehicles.planner_history.read'],
  // One route, two inboxes: `scope=mine` (request) / `scope=decide` (decide).
  list: ['vehicles.planner_transfer.request', 'vehicles.planner_transfer.decide'],
  approve: ['vehicles.planner_transfer.decide'],
  reject: ['vehicles.planner_transfer.decide'],
  cancel: ['vehicles.planner_transfer.request'],
  // Stage B (2026-11-13) — the same deciders remove the planista; no new right.
  unassign: ['vehicles.planner_transfer.decide'],
  // 2026-11-17 — the planista's own filing; no new right (docs/29 §13).
  resign: ['vehicles.planner_transfer.request'],
};

const EXPECTED_ROLES: Record<Handler, Role[]> = {
  // R2 + U1 (reversed 2026-10-23) — an admin (any vehicle), the opiekun or the
  // current planista files; the service narrows the last two.
  request: ['admin', 'opiekun', 'planista'],
  // U11 — the service narrows planista to current / lider of current.
  history: ['admin', 'opiekun', 'planista'],
  list: ['admin', 'opiekun', 'planista'],
  // R3 — admin or a planista-lider (the planista only through the leader
  // flag); the "lider of THIS fromPlanner" check is resource-level.
  approve: ['admin', 'planista'],
  reject: ['admin', 'planista'],
  // U4 — authors only; every role that files may be one.
  cancel: ['admin', 'opiekun', 'planista'],
  // Stage B — admin or a planista-lider; "lider of THIS planista" is the
  // service's call. An opiekun never (user decision 2).
  unassign: ['admin', 'planista'],
  // 2026-11-17 — the guard admits every role that files; the service narrows
  // it to the vehicle's CURRENT planista (403 PLANNER_RESIGNATION_FORBIDDEN).
  resign: ['admin', 'opiekun', 'planista'],
};

describe('PlannerTransfersController — route contract', () => {
  const guard = new PermissionsGuard(reflector);

  it.each(Object.entries(EXPECTED_PERMISSIONS) as [Handler, Permission[]][])(
    '%s requires exactly %j',
    (name, permissions) => {
      expect([...requiredFor(name)].sort()).toEqual([...permissions].sort());
    },
  );

  it.each(Object.entries(EXPECTED_ROLES) as [Handler, Role[]][])(
    '%s is open to exactly %j',
    (name, roles) => {
      expect([...admittedRoles(name)].sort()).toEqual([...roles].sort());
    },
  );

  it('no gate on the class: every route states its own requirement', () => {
    expect(reflector.get(PERMISSIONS_METADATA_KEY, PlannerTransfersController)).toBeUndefined();
  });

  it('the class mounts only the opiekun ownership guard (authorization is global)', () => {
    expect(reflector.get(GUARDS_METADATA, PlannerTransfersController)).toEqual([
      OpiekunOwnershipGuard,
    ]);
  });

  it.each(['przewoznik', 'dyspozytor', 'eksport', 'weryfikator', 'pracownik'] as const)(
    '%s is 403 on every route',
    (role) => {
      for (const name of Object.keys(EXPECTED_ROLES) as Handler[]) {
        expect(() => guard.canActivate(ctxFor(name, role))).toThrow(ForbiddenException);
      }
    },
  );

  it('an admin reaches request and cancel (U1 reversed 2026-10-23) — PermissionsGuard lets him through', () => {
    for (const name of ['request', 'cancel'] as const) {
      expect(guard.canActivate(ctxFor(name, 'admin'))).toBe(true);
    }
  });

  it('an admin reaches every route', () => {
    for (const name of Object.keys(EXPECTED_ROLES) as Handler[]) {
      expect(guard.canActivate(ctxFor(name, 'admin'))).toBe(true);
    }
  });

  it('an opiekun reaches request, resign, history, list and cancel, never approve, reject or unassign', () => {
    for (const name of ['request', 'resign', 'history', 'list', 'cancel'] as const) {
      expect(guard.canActivate(ctxFor(name, 'opiekun'))).toBe(true);
    }
    for (const name of ['approve', 'reject', 'unassign'] as const) {
      expect(() => guard.canActivate(ctxFor(name, 'opiekun'))).toThrow(ForbiddenException);
    }
  });

  it('a planista-lider reaches every route, approve and reject included', () => {
    for (const name of Object.keys(EXPECTED_ROLES) as Handler[]) {
      expect(guard.canActivate(ctxFor(name, 'planista', true))).toBe(true);
    }
  });

  it('a planista without the leader flag files, resigns, reads and cancels; approve, reject and unassign stop at the guard', () => {
    for (const name of ['request', 'resign', 'history', 'list', 'cancel'] as const) {
      expect(guard.canActivate(ctxFor(name, 'planista'))).toBe(true);
    }
    // `vehicles.planner_transfer.decide` comes with `LIDER_PERMISSIONS.planista`
    // only. Under `@Roles('admin','planista')` this user reached the handler and
    // got 403 PLANNER_TRANSFER_NOT_DECIDER from the service; now the guard 403s.
    for (const name of ['approve', 'reject', 'unassign'] as const) {
      expect(() => guard.canActivate(ctxFor(name, 'planista'))).toThrow(ForbiddenException);
    }
  });

  it('unassign: no opiekun ownership scope (he never reaches it)', () => {
    expect(meta(OPIEKUN_OWNERSHIP_KEY, 'unassign')).toBeUndefined();
  });

  it('unassign is audited as vehicle.unassignPlanner on the Vehicle, inside the interceptor transaction, body omitted', () => {
    const cfg = meta<AuditConfig>(AUDIT_METADATA_KEY, 'unassign');
    expect(cfg).toMatchObject({
      action: 'vehicle.unassignPlanner',
      targetType: 'Vehicle',
      omitResultBody: true,
    });
    // The removal's SELECT … FOR UPDATE needs the ambient transaction.
    expect(cfg?.manualTransaction).toBeUndefined();
    expect(cfg?.targetKey?.({ params: { id: 'v-1' } }, undefined)).toBe('v-1');
  });

  it('unassign publishes planner_transfer and vehicle', () => {
    expect(resolveLiveTopics(reflector, [handlerOf('unassign'), PlannerTransfersController])).toEqual([
      'planner_transfer',
      'vehicle',
    ]);
  });

  // 2026-11-17 — «Zrezygnuj z ciągnika» (docs/29 §13).
  it('resign: no opiekun ownership scope — the service refuses everybody but the current planista with a code', () => {
    expect(meta(OPIEKUN_OWNERSHIP_KEY, 'resign')).toBeUndefined();
  });

  it('resign is audited as plannerTransfer.request on the request it creates (key = result id)', () => {
    const cfg = meta<AuditConfig>(AUDIT_METADATA_KEY, 'resign');
    expect(cfg).toMatchObject({ action: 'plannerTransfer.request', targetType: 'VehiclePlannerTransfer' });
    // The filing locks the vehicle row — it needs the ambient transaction.
    expect(cfg?.manualTransaction).toBeUndefined();
    expect(cfg?.targetKey?.({ params: { id: 'v-1' } }, { id: 'tr-1' })).toBe('tr-1');
  });

  it('resign publishes planner_transfer; approve keeps planner_transfer + vehicle (a resignation removes the planista)', () => {
    expect(resolveLiveTopics(reflector, [handlerOf('resign'), PlannerTransfersController])).toEqual([
      'planner_transfer',
    ]);
    expect(resolveLiveTopics(reflector, [handlerOf('approve'), PlannerTransfersController])).toEqual([
      'planner_transfer',
      'vehicle',
    ]);
  });

  it('resign answers 201 and hands the parsed body to the service', async () => {
    const requestResignation = jest.fn(async () => ({ id: 'tr-1' }));
    const ctrl = new PlannerTransfersController({ requestResignation } as never);
    const user = makeAuthUser('planista', { sub: 'p-1', login: 'p', email: 'p@example.com', name: 'P', mustChangePassword: false });
    await expect(ctrl.resign(user, 'v-1', { reason: 'Powód' })).resolves.toEqual({ id: 'tr-1' });
    expect(requestResignation).toHaveBeenCalledWith(user, 'v-1', { reason: 'Powód' });
    expect(reflector.get(HTTP_CODE_METADATA, handlerOf('resign'))).toBe(201);
  });

  it.each(['dyspozytor', 'opiekun', 'pracownik', 'eksport'] as const)(
    'the leader flag opens no extra route for a lider %s',
    (role) => {
      for (const name of Object.keys(EXPECTED_ROLES) as Handler[]) {
        const call = (): boolean => guard.canActivate(ctxFor(name, role, true));
        if (EXPECTED_ROLES[name].includes(role)) expect(call()).toBe(true);
        else expect(call).toThrow(ForbiddenException);
      }
    },
  );

  it('an opiekun is scoped to vehicles of his carriers on the two vehicle routes', () => {
    for (const name of ['request', 'history'] as const) {
      expect(meta(OPIEKUN_OWNERSHIP_KEY, name)).toEqual({
        source: 'param',
        name: 'id',
        as: 'vehicleId',
      });
    }
  });

  it.each([
    ['request', 'plannerTransfer.request'],
    // 2026-11-17 — the same action, `metadata.kind = 'resignation'`.
    ['resign', 'plannerTransfer.request'],
    ['approve', 'plannerTransfer.approve'],
    ['reject', 'plannerTransfer.reject'],
    ['cancel', 'plannerTransfer.cancel'],
  ] as const)('%s is audited as %s, inside the interceptor transaction', (name, action) => {
    const cfg = meta<AuditConfig>(AUDIT_METADATA_KEY, name);
    expect(cfg?.action).toBe(action);
    expect(cfg?.targetType).toBe('VehiclePlannerTransfer');
    // The approval's SELECT … FOR UPDATE needs the ambient transaction.
    expect(cfg?.manualTransaction).toBeUndefined();
  });

  it('the reads are not audited', () => {
    expect(meta(AUDIT_METADATA_KEY, 'list')).toBeUndefined();
    expect(meta(AUDIT_METADATA_KEY, 'history')).toBeUndefined();
  });
});

// Stage B — the body of `POST /vehicles/:id/planner/unassign` as the route's
// pipe validates it: the reason rule is a business rule (422 + code), a shape
// error is 400.
describe('POST /vehicles/:id/planner/unassign — body (UnassignVehiclePlannerSchema)', () => {
  const pipe = new ZodValidationPipe(UnassignVehiclePlannerSchema);
  const META: ArgumentMetadata = { type: 'body' };
  const PLANNER = '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f';

  function refusal(body: unknown): { status: number; code: unknown } {
    try {
      pipe.transform(body, META);
    } catch (err) {
      const e = err as { getStatus: () => number; getResponse: () => { extensions?: { code?: unknown } } };
      return { status: e.getStatus(), code: e.getResponse().extensions?.code };
    }
    throw new Error('expected a refusal');
  }

  it('trims the reason (3..500 after trimming)', () => {
    expect(pipe.transform({ plannerId: PLANNER, reason: '  Odmówił  ' }, META)).toEqual({
      plannerId: PLANNER,
      reason: 'Odmówił',
    });
    expect(pipe.transform({ plannerId: PLANNER, reason: ` ${'x'.repeat(500)} ` }, META).reason).toHaveLength(500);
    expect(pipe.transform({ plannerId: PLANNER, reason: 'abc' }, META).reason).toBe('abc');
  });

  it.each([
    ['empty', ''],
    ['blank', ' \t\n '],
    ['2 characters', 'ab'],
    ['2 characters inside spaces', '  ab  '],
    ['501 characters', 'x'.repeat(501)],
  ])('reason %s → 422 PLANNER_TRANSFER_REASON_INVALID', (_l, reason) => {
    expect(refusal({ plannerId: PLANNER, reason })).toEqual({
      status: 422,
      code: PLANNER_TRANSFER_REASON_INVALID,
    });
  });

  it.each([
    ['no plannerId', { reason: 'Powód' }],
    ['a malformed plannerId', { plannerId: 'p-1', reason: 'Powód' }],
    ['a non-string reason', { plannerId: PLANNER, reason: 7 }],
    ['an extra key (strict)', { plannerId: PLANNER, reason: 'Powód', dispatchTeamId: PLANNER }],
  ])('%s → 400', (_l, body) => {
    expect(refusal(body).status).toBe(400);
  });
});

// 2026-11-17 — the body of `POST /vehicles/:id/planner-resignation`: the same
// reason rule as every other reason (422 + code), a shape error is 400.
describe('POST /vehicles/:id/planner-resignation — body (CreatePlannerResignationSchema)', () => {
  const pipe = new ZodValidationPipe(CreatePlannerResignationSchema);
  const META: ArgumentMetadata = { type: 'body' };

  function refusal(body: unknown): { status: number; code: unknown } {
    try {
      pipe.transform(body, META);
    } catch (err) {
      const e = err as { getStatus: () => number; getResponse: () => { extensions?: { code?: unknown } } };
      return { status: e.getStatus(), code: e.getResponse().extensions?.code };
    }
    throw new Error('expected a refusal');
  }

  it('trims the reason (3..500 after trimming)', () => {
    expect(pipe.transform({ reason: '  Zmieniam zespół  ' }, META)).toEqual({ reason: 'Zmieniam zespół' });
    expect(pipe.transform({ reason: ` ${'x'.repeat(500)} ` }, META).reason).toHaveLength(500);
  });

  it.each([
    ['empty', ''],
    ['blank', ' \t\n '],
    ['2 characters inside spaces', '  ab  '],
    ['501 characters', 'x'.repeat(501)],
  ])('reason %s → 422 PLANNER_TRANSFER_REASON_INVALID', (_l, reason) => {
    expect(refusal({ reason })).toEqual({ status: 422, code: PLANNER_TRANSFER_REASON_INVALID });
  });

  it.each([
    ['no reason', {}],
    ['a non-string reason', { reason: 7 }],
    // Nobody files on his behalf — a planista id is not even accepted.
    ['an extra plannerId (strict)', { reason: 'Powód', plannerId: '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f' }],
    ['an extra toPlannerId (strict)', { reason: 'Powód', toPlannerId: '7d0f5d0e-8f2a-4a8b-9c4e-2b1a3c4d5e6f' }],
  ])('%s → 400', (_l, body) => {
    expect(refusal(body).status).toBe(400);
  });
});
