// Who may read `GET /carriers/me` («Moja firma», docs/14 §27.12, docs/42
// stage 2) — the gate of `useMyCarrier`, so the query never fires for a
// caller the api answers 403.
//
// The right is `carriers.read_own` (role `przewoznik`, never granted to
// admin), read from the EFFECTIVE list of `/auth/me`, plus an own company
// (`UserDto.carrierId`). An admin previewing the carrier shell
// (`requireRoleAccess(['admin','przewoznik'])`) has neither — no request, no
// error toast (§27.5.6).

import type { UserDto } from '@magguarantee/shared';

import { canAny, effectivePermissionsOf, type PermissionSubject } from './permissions';

export type MyCarrierSubject = PermissionSubject & Partial<Pick<UserDto, 'carrierId'>>;

export function canReadMyCarrier(user: MyCarrierSubject | null | undefined): boolean {
  if (!user || user.role !== 'przewoznik' || !user.carrierId) return false;
  return canAny(effectivePermissionsOf(user), 'carriers.read_own');
}
