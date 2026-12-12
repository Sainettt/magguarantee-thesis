// `assertMayWriteCarrierOwnedFields` — a carrier-owned key (trailer mats) in
// POST / PATCH /trailers needs `fleet.carrier_fields.write`: admin yes, the
// opiekun no (docs/38 decision 2, §4.4). The HTTP side is
// modules/trailers/trailer-carrier-fields.access.spec.ts.

import { ForbiddenException } from '@nestjs/common';

import {
  CARRIER_OWNED_FIELD_FORBIDDEN,
  CARRIER_OWNED_FIELD_FORBIDDEN_MESSAGE,
  permissionsFor,
  type Permission,
  type Role,
} from '@magguarantee/shared';

import { assertMayWriteCarrierOwnedFields } from './carrier-owned-fields';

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

describe('assertMayWriteCarrierOwnedFields', () => {
  it('a body without carrier-owned keys passes for anyone, even without an actor', () => {
    expect(() => assertMayWriteCarrierOwnedFields('trailer', {}, asRole('opiekun'))).not.toThrow();
    expect(() =>
      assertMayWriteCarrierOwnedFields('trailer', { belts: true, beltsCount: 3, mats: undefined }, undefined),
    ).not.toThrow();
  });

  it('admin may send mats', () => {
    expect(() =>
      assertMayWriteCarrierOwnedFields('trailer', { mats: true, matsCount: 4 }, asRole('admin')),
    ).not.toThrow();
  });

  it('the check reads the permission, not the role', () => {
    expect(() =>
      assertMayWriteCarrierOwnedFields('trailer', { mats: false }, holder(['fleet.carrier_fields.write'])),
    ).not.toThrow();
  });

  it('opiekun (fleet.write, no fleet.carrier_fields.write) → 403 with the refused keys', () => {
    const opiekun = asRole('opiekun');
    expect(opiekun.permissions.has('fleet.write')).toBe(true);
    const err = caught(() => assertMayWriteCarrierOwnedFields('trailer', { mats: false, notes: 'x' }, opiekun));
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toEqual({
      message: CARRIER_OWNED_FIELD_FORBIDDEN_MESSAGE,
      extensions: { code: CARRIER_OWNED_FIELD_FORBIDDEN, fields: ['mats'] },
    });
  });

  it('null is a value — sending `matsCount: null` alone is refused too', () => {
    const err = caught(() => assertMayWriteCarrierOwnedFields('trailer', { matsCount: null }, asRole('opiekun')));
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      extensions: { fields: ['matsCount'] },
    });
  });

  it('fails closed without an actor', () => {
    expect(caught(() => assertMayWriteCarrierOwnedFields('trailer', { mats: true }, undefined))).toBeInstanceOf(
      ForbiddenException,
    );
  });
});
