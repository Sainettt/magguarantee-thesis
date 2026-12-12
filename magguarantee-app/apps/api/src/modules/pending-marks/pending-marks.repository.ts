import { Injectable } from '@nestjs/common';

import type {
  DriverPendingState,
  TrailerPendingState,
  VehiclePendingState,
} from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';

/** The records that may carry a non-field mark (docs/37 §4.5). */
export type MarkableEntity = 'vehicle' | 'trailer' | 'driver';

/** A live record's marks + the state the non-field marks depend on. */
export interface MarkedState<S> {
  pendingFields: string[];
  state: S;
}

/**
 * Only approved, live files decide a file mark (`effectiveDocument` — they drop
 * it, and their absence lets a sync add it); the nested read bypasses the
 * soft-delete extension, so `deletedAt` is explicit.
 */
const COUNTING_FILES = {
  where: { deletedAt: null, status: 'approved' },
  select: { category: true, status: true, expiresAt: true, deletedAt: true },
} as const;

/**
 * Reads the state behind the non-field marks of ONE vehicle / trailer / driver
 * and writes its `pendingFields` (docs/37 §4.6) — for the paths that live
 * outside the fleet modules: the approval in «Weryfikacja dokumentów», taking
 * a device off and mounting one in the GPS registry. One small select per call (the
 * mark columns, the approved live files); `null` for a missing or
 * soft-deleted record. Goes through `prisma.tx`, so the caller's `@Audit`
 * transaction covers the read and the write.
 */
@Injectable()
export class PendingMarksRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findVehicle(id: string): Promise<MarkedState<VehiclePendingState> | null> {
    const row = await this.prisma.tx.vehicle.findFirst({
      where: { id, deletedAt: null },
      select: {
        pendingFields: true,
        gb: true,
        it: true,
        fr: true,
        gpsDevice: { select: { status: true } },
        attachments: COUNTING_FILES,
      },
    });
    if (row === null) return null;
    return {
      pendingFields: row.pendingFields,
      state: {
        gpsDevice: row.gpsDevice ?? null,
        gb: row.gb,
        it: row.it,
        fr: row.fr,
        attachments: row.attachments,
      },
    };
  }

  async findTrailer(id: string): Promise<MarkedState<TrailerPendingState> | null> {
    const row = await this.prisma.tx.trailer.findFirst({
      where: { id, deletedAt: null },
      select: { pendingFields: true, certXl: true, attachments: COUNTING_FILES },
    });
    if (row === null) return null;
    return {
      pendingFields: row.pendingFields,
      state: { certXl: row.certXl, attachments: row.attachments },
    };
  }

  async findDriver(id: string): Promise<MarkedState<DriverPendingState> | null> {
    const row = await this.prisma.tx.driver.findFirst({
      where: { id, deletedAt: null },
      select: { pendingFields: true, adr: true, attachments: COUNTING_FILES },
    });
    if (row === null) return null;
    return {
      pendingFields: row.pendingFields,
      state: { adr: row.adr, attachments: row.attachments },
    };
  }

  /** Writes the new marks of one record (only the column; the caller decided it changed). */
  async writePendingFields(
    entity: MarkableEntity,
    id: string,
    pendingFields: string[],
  ): Promise<void> {
    const data = { pendingFields };
    switch (entity) {
      case 'vehicle':
        await this.prisma.tx.vehicle.update({ where: { id }, data });
        return;
      case 'trailer':
        await this.prisma.tx.trailer.update({ where: { id }, data });
        return;
      case 'driver':
        await this.prisma.tx.driver.update({ where: { id }, data });
        return;
    }
  }
}
