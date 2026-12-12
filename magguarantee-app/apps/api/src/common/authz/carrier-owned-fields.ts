// «Pola przewoźnika» in the staff fleet forms (docs/38 §4.4): a key of
// `CARRIER_OWNED_FIELDS` (the trailer mats) in `POST` / `PATCH /trailers`
// needs `fleet.carrier_fields.write` — admin corrects mats in the trailer form
// (decision 2), an opiekun (who holds `fleet.write` but not this right) gets
// 403. The carrier writes them through his own route instead.

import { ForbiddenException } from '@nestjs/common';

import {
  CARRIER_OWNED_FIELD_FORBIDDEN,
  CARRIER_OWNED_FIELD_FORBIDDEN_MESSAGE,
  carrierOwnedKeysIn,
  type CarrierOwnedEntity,
} from '@magguarantee/shared';

import { can, type PermissionHolder } from './can';

/**
 * A capability check (`can()`), not a scope one: the route's ownership guard
 * has already scoped the entity. The services run it FIRST — before any
 * lookup, storage put or DB write — so a refused request changes nothing.
 * Fails closed without an actor. A body without carrier-owned keys passes for
 * every `fleet.write` holder.
 *
 * @throws ForbiddenException 403, `extensions.code` =
 *   `CARRIER_OWNED_FIELD_FORBIDDEN`, `extensions.fields` = the refused keys
 */
export function assertMayWriteCarrierOwnedFields(
  entity: CarrierOwnedEntity,
  body: Readonly<Record<string, unknown>>,
  actor: PermissionHolder | undefined,
): void {
  const fields = carrierOwnedKeysIn(entity, body);
  if (fields.length === 0) return;
  if (actor !== undefined && can(actor, 'fleet.carrier_fields.write')) return;
  throw new ForbiddenException({
    message: CARRIER_OWNED_FIELD_FORBIDDEN_MESSAGE,
    extensions: { code: CARRIER_OWNED_FIELD_FORBIDDEN, fields },
  });
}
