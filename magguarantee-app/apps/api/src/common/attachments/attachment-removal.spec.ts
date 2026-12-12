// `assertMayRemoveAttachments` — `removeAttachmentIds` of
// PATCH /vehicles|trailers|drivers/:id needs `carrier_documents.delete`
// (admin and the carrier's opiekun — customer decision 2026-11-12, reverting
// 2026-11-04). The HTTP side is
// modules/carriers/fleet-attachment-delete.access.spec.ts.

import { ForbiddenException } from '@nestjs/common';

import {
  ATTACHMENT_REMOVE_FORBIDDEN,
  ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE,
  permissionsFor,
  type Permission,
  type Role,
} from '@magguarantee/shared';

import { assertMayRemoveAttachments } from './attachment-removal';

const ID = '3d2e8c74-ae55-4b20-9f90-4d3c8b5e6f03';

function holder(permissions: readonly Permission[]): { permissions: ReadonlySet<Permission> } {
  return { permissions: new Set(permissions) };
}

function asRole(role: Role): { permissions: ReadonlySet<Permission> } {
  return holder(permissionsFor(role));
}

function caught(fn: () => void): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe('assertMayRemoveAttachments', () => {
  it('an empty or absent list passes for anyone, even without an actor', () => {
    expect(() => assertMayRemoveAttachments([], asRole('opiekun'))).not.toThrow();
    expect(() => assertMayRemoveAttachments(undefined, asRole('opiekun'))).not.toThrow();
    expect(() => assertMayRemoveAttachments([], undefined)).not.toThrow();
  });

  it('admin (holds carrier_documents.delete) may remove', () => {
    expect(() => assertMayRemoveAttachments([ID], asRole('admin'))).not.toThrow();
  });

  it('any holder of the right passes — the check reads the permission, not the role', () => {
    expect(() => assertMayRemoveAttachments([ID], holder(['carrier_documents.delete']))).not.toThrow();
  });

  it('opiekun (holds carrier_documents.delete again since 2026-11-12) may remove — the scope is the route', () => {
    expect(() => assertMayRemoveAttachments([ID], asRole('opiekun'))).not.toThrow();
  });

  it('an opiekun whose carrier_documents.delete was revoked (B6) → 403 ATTACHMENT_REMOVE_FORBIDDEN', () => {
    const revoked = holder(permissionsFor('opiekun').filter((p) => p !== 'carrier_documents.delete'));
    expect(revoked.permissions.has('fleet.write')).toBe(true);
    const err = caught(() => assertMayRemoveAttachments([ID], revoked));

    expect(err).toBeInstanceOf(ForbiddenException);
    const fe = err as ForbiddenException;
    expect(fe.getStatus()).toBe(403);
    expect(fe.getResponse()).toEqual({
      message: ATTACHMENT_REMOVE_FORBIDDEN_MESSAGE,
      extensions: { code: ATTACHMENT_REMOVE_FORBIDDEN },
    });
  });

  it('fleet.write alone is not enough', () => {
    expect(() => assertMayRemoveAttachments([ID], holder(['fleet.write']))).toThrow(ForbiddenException);
  });

  it('roles without the right are refused: pracownik, przewoznik (even with the B6 read / add grant)', () => {
    expect(() => assertMayRemoveAttachments([ID], asRole('pracownik'))).toThrow(ForbiddenException);
    expect(() => assertMayRemoveAttachments([ID], asRole('przewoznik'))).toThrow(ForbiddenException);
    const granted = holder([...permissionsFor('przewoznik'), 'carrier_documents.read', 'carrier_documents.add']);
    expect(() => assertMayRemoveAttachments([ID], granted)).toThrow(ForbiddenException);
  });

  it('fails closed: no actor, or an actor without a permission set', () => {
    expect(() => assertMayRemoveAttachments([ID], undefined)).toThrow(ForbiddenException);
    const bare = {} as unknown as { permissions: ReadonlySet<Permission> };
    expect(() => assertMayRemoveAttachments([ID], bare)).toThrow(ForbiddenException);
  });
});
