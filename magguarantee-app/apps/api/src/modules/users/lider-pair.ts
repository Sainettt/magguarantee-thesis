// The service half of `lider ⇒ role ∈ LIDER_ROLES` (docs/28 §1).
//
// The Zod refine (`refineLiderPair`) only sees one request body; the services
// see the row the write will actually produce — a partial PATCH merged onto the
// stored user. This is the check for that, and the reason the database CHECK
// `user_lider_requires_lider_role` never has to fire (a CHECK violation surfaces
// as a 500).

import { UnprocessableEntityException } from '@nestjs/common';

import {
  LIDER_REQUIRES_LIDER_ROLE_MESSAGE,
  USER_LIDER_REQUIRES_LIDER_ROLE,
  isLiderRole,
  type Role,
} from '@magguarantee/shared';

/**
 * Throws 422 `USER_LIDER_REQUIRES_LIDER_ROLE` when `lider` is set on a role
 * outside `LIDER_ROLES`.
 */
export function assertLiderPair(
  role: Role,
  lider: boolean,
): void {
  if (!lider || isLiderRole(role)) return;
  throw new UnprocessableEntityException({
    message: LIDER_REQUIRES_LIDER_ROLE_MESSAGE,
    extensions: { code: USER_LIDER_REQUIRES_LIDER_ROLE },
  });
}
