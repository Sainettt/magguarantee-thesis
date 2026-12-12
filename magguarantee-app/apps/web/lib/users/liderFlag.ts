// The «Lider» flag in the admin UserSheet (docs/28 §2, §3.4) — pure rules, kept
// out of the component so they can be tested without rendering. The checkbox is
// shown only for a role that may carry the flag (`isLiderRole`).

import { isLiderRole, type Role } from '@magguarantee/shared';

/**
 * `lider` for `PATCH /users/:id`: the value to send, or `undefined` to leave it
 * out — only a CHANGE is sent. A role that cannot carry the flag clears a
 * stored `true` in the same request, or the api refuses the pair.
 */
export function liderPatchValue(
  role: Role,
  formLider: boolean,
  storedLider: boolean,
): boolean | undefined {
  const effective = isLiderRole(role) && formLider;
  return effective === storedLider ? undefined : effective;
}

/** `lider` for `POST /users`: the ticked value on a leader role, else `false`. */
export function liderCreateValue(role: Role, formLider: boolean): boolean {
  return isLiderRole(role) && formLider;
}
