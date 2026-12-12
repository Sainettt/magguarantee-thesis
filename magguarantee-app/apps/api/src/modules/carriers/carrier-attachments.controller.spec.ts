import 'reflect-metadata';

import {
  ExecutionContext,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { rolesSatisfying, type Permission, type Role } from '@magguarantee/shared';

import {
  CARRIER_OWNERSHIP_KEY,
  OPIEKUN_OWNERSHIP_KEY,
} from '../../common/guards/ownership.constants';
import { CarrierOwnershipGuard, OpiekunOwnershipGuard } from '../../common/guards';
import { makeAuthUser, withoutPermission, withRole } from '../../common/testing/make-auth-user';
import { PERMISSIONS_METADATA_KEY } from '../auth/auth.constants';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { CarrierAttachmentsController } from './carrier-attachments.controller';
import type { CarrierAttachmentsService } from './carrier-attachments.service';

/**
 * Authorization unit tests for `CarrierAttachmentsController`.
 *
 * By ROLE (docs/03-roles.md): admin / opiekun(own) for read / upload, admin
 * ONLY for delete (customer decision 2026-11-04) — `przewoznik` and
 * `pracownik` hold no `carrier_documents.*` of these four. Since docs/25 §3 B6 an admin may
 * grant `.read` / `.add` to ONE przewoznik (per-user override); that case is
 * covered over HTTP in `carrier-documents.access.spec.ts`. Ownership is
 * enforced by `OpiekunOwnershipGuard` and `CarrierOwnershipGuard`
 * (`@OpiekunOwns` / `@CarrierOwns('id','param','carrierId')`) since the
 * carrier id is a route param on every endpoint — including the multipart
 * upload.
 *
 * Track B (docs/25 §3 B2): the routes carry `@RequirePermission` instead of
 * `@Roles` — `carrier_documents.read` (list, download), `.add` (upload),
 * `.delete` (delete). Two layers, same pattern as
 * `claims.controller.roles.spec.ts`:
 *   1. the `@RequirePermission(...)` metadata on each handler is exactly the
 *      requirement recorded in the generated fixture
 *      (`common/authz/__fixtures__/endpoint-permissions.snapshot.json`), and
 *      the catalog maps it onto the documented role set;
 *   2. `PermissionsGuard` lets through / refuses users built the way
 *      `JwtAccessStrategy` builds them (`makeAuthUser(role)`), over the same
 *      role matrix the former `RolesGuard` checks used.
 */

const reflector = new Reflector();

function handlerOf(
  name: keyof CarrierAttachmentsController,
): (...args: never[]) => unknown {
  return CarrierAttachmentsController.prototype[name] as (
    ...args: never[]
  ) => unknown;
}

/** The live requirement, resolved like `PermissionsGuard` does (handler, then class). */
function requiredFor(handlerName: keyof CarrierAttachmentsController): Permission[] {
  const meta = reflector.getAllAndOverride<Permission[] | undefined>(
    PERMISSIONS_METADATA_KEY,
    [handlerOf(handlerName), CarrierAttachmentsController],
  );
  return meta ?? [];
}

/** Who the catalog admits through that requirement (leader rule as in the snapshot). */
function admittedRoles(handlerName: keyof CarrierAttachmentsController): Role[] {
  return rolesSatisfying(requiredFor(handlerName), { lider: true });
}

function ctxFor(
  handlerName: keyof CarrierAttachmentsController,
  user: AuthUser | undefined,
): ExecutionContext {
  const handler = handlerOf(handlerName);
  return {
    getHandler: () => handler,
    getClass: () => CarrierAttachmentsController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

const ALL_HANDLERS: (keyof CarrierAttachmentsController)[] = [
  'upload',
  'list',
  'download',
  'delete',
];

/**
 * All four — admin + opiekun by role; delete is admin and the carrier's opiekun
 * (customer decision 2026-11-12, reverting 2026-11-04), scoped by the guards.
 */
const STAFF_HANDLERS: (keyof CarrierAttachmentsController)[] = ['upload', 'list', 'download', 'delete'];

/**
 * Requirement per handler, as recorded in the generated fixture
 * `common/authz/__fixtures__/endpoint-permissions.snapshot.json` — decision
 * 2026-10-23, docs/25 B6.
 */
const PLANNED: Record<string, Permission[]> = {
  upload: ['carrier_documents.add'],
  list: ['carrier_documents.read'],
  download: ['carrier_documents.read'],
  delete: ['carrier_documents.delete'],
};

const carrierUser: AuthUser = makeAuthUser('przewoznik', {
  sub: 'u-carrier',
  login: 'przewoznik1',
  email: 'przewoznik1@example.com',
  name: 'Carrier One',
  mustChangePassword: false,
});

describe('CarrierAttachmentsController — authorization', () => {
  const guard = new PermissionsGuard(reflector);

  describe('@RequirePermission metadata', () => {
    it.each(ALL_HANDLERS)('%s requires exactly its planned permission', (handler) => {
      expect(requiredFor(handler)).toEqual(PLANNED[handler]);
    });

    it.each(STAFF_HANDLERS)(
      '%s admits exactly admin + opiekun',
      (handler) => {
        const roles = admittedRoles(handler);
        expect([...roles].sort()).toEqual(['admin', 'opiekun']);
        expect(roles).not.toContain('przewoznik');
        expect(roles).not.toContain('pracownik');
      },
    );

    it('delete admits exactly admin + opiekun, plain and as leader (customer decision 2026-11-12)', () => {
      expect(admittedRoles('delete')).toEqual(['admin', 'opiekun']);
      expect(rolesSatisfying(requiredFor('delete'))).toEqual(['admin', 'opiekun']);
    });
  });

  describe('ownership (docs/25 B6 — the guards are the scope)', () => {
    it('the class runs both ownership guards', () => {
      const guards = Reflect.getMetadata(GUARDS_METADATA, CarrierAttachmentsController) as unknown[];
      expect(guards).toEqual(expect.arrayContaining([OpiekunOwnershipGuard, CarrierOwnershipGuard]));
    });

    it.each(ALL_HANDLERS)('%s checks the carrier :id for both opiekun and przewoznik', (handler) => {
      const meta = { source: 'param', name: 'id', as: 'carrierId' };
      expect(reflector.get(OPIEKUN_OWNERSHIP_KEY, handlerOf(handler))).toEqual(meta);
      expect(reflector.get(CARRIER_OWNERSHIP_KEY, handlerOf(handler))).toEqual(meta);
    });
  });

  describe('PermissionsGuard', () => {
    it.each(ALL_HANDLERS)('rejects przewoznik on %s with 403', (handler) => {
      expect(() => guard.canActivate(ctxFor(handler, carrierUser))).toThrow(
        ForbiddenException,
      );
    });

    it.each(ALL_HANDLERS)('allows admin on %s', (handler) => {
      const adminUser: AuthUser = withRole(carrierUser, 'admin');
      expect(guard.canActivate(ctxFor(handler, adminUser))).toBe(true);
    });

    it.each(STAFF_HANDLERS)('allows opiekun on %s', (handler) => {
      const opiekunUser: AuthUser = withRole(carrierUser, 'opiekun');
      expect(guard.canActivate(ctxFor(handler, opiekunUser))).toBe(true);
    });

    it('rejects an opiekun whose carrier_documents.delete was revoked (B6) on delete with 403, upload still allowed', () => {
      const revoked = withoutPermission(withRole(carrierUser, 'opiekun'), 'carrier_documents.delete');
      expect(() => guard.canActivate(ctxFor('delete', revoked))).toThrow(ForbiddenException);
      expect(guard.canActivate(ctxFor('upload', revoked))).toBe(true);
    });

    it('rejects pracownik on delete with 403', () => {
      const pracownikUser: AuthUser = withRole(carrierUser, 'pracownik');
      expect(() => guard.canActivate(ctxFor('delete', pracownikUser))).toThrow(ForbiddenException);
    });
  });
});

// ─── download access log (2026-08-14 logging audit, item 22) ───

describe('CarrierAttachmentsController.download — access log', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs ids + category + requester (no filename) and streams the file', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const pipe = jest.fn();
    const download = jest.fn(async () => ({
      object: { body: { pipe }, contentType: 'application/pdf', contentLength: 3 },
      fileName: 'OC przewoźnika Kowalski.pdf',
      mimeType: 'application/pdf',
      category: 'insurance',
    }));
    const service = { download } as unknown as CarrierAttachmentsService;
    const res = { setHeader: jest.fn() } as unknown as Response;
    const admin: AuthUser = withRole(carrierUser, 'admin', { sub: 'u-adm' });

    await new CarrierAttachmentsController(service).download(
      admin,
      'car-1',
      'att-1',
      { ip: '203.0.113.8' } as Request,
      res,
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toEqual({
      msg: 'attachment downloaded',
      entity: 'Carrier',
      entityId: 'car-1',
      attachmentId: 'att-1',
      category: 'insurance',
      userId: 'u-adm',
      role: 'admin',
      ip: '203.0.113.8',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Kowalski');
    expect(pipe).toHaveBeenCalledWith(res);
  });

  it('does not log when the download is refused', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const download = jest.fn(async () => {
      throw new NotFoundException('Załącznik nie znaleziony');
    });
    const service = { download } as unknown as CarrierAttachmentsService;
    const res = { setHeader: jest.fn() } as unknown as Response;

    await expect(
      new CarrierAttachmentsController(service).download(
        carrierUser,
        'car-1',
        'att-x',
        {} as Request,
        res,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(log).not.toHaveBeenCalled();
  });
});
