import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';

/** The fleet kinds a carrier-scoped upload targets. */
export type FleetEntityKind = 'vehicle' | 'trailer' | 'driver';

/**
 * Ownership lookup of the carrier-scoped fleet uploads (docs/30 §3 row 10):
 * is entity `id` a LIVE vehicle / trailer / driver of the LIVE carrier
 * `carrierId`? Activity plays no part (an inactive vehicle still takes
 * documents, as in its own modal). Nested relation filters bypass the
 * soft-delete extension, so the carrier's `deletedAt: null` is explicit; the
 * top-level `deletedAt` of the entity is the extension's and stated anyway.
 */
@Injectable()
export class CarrierFleetAttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async belongsToCarrier(
    kind: FleetEntityKind,
    entityId: string,
    carrierId: string,
  ): Promise<boolean> {
    const where = {
      id: entityId,
      carrierId,
      deletedAt: null,
      carrier: { deletedAt: null },
    };
    switch (kind) {
      case 'vehicle':
        return (await this.prisma.tx.vehicle.count({ where })) > 0;
      case 'trailer':
        return (await this.prisma.tx.trailer.count({ where })) > 0;
      case 'driver':
        return (await this.prisma.tx.driver.count({ where })) > 0;
    }
  }
}
