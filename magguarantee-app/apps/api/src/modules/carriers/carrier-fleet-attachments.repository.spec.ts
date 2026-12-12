// CarrierFleetAttachmentsRepository.belongsToCarrier — the entity-of-`:id`
// predicate of the carrier-scoped fleet uploads (docs/30 §3 row 10): live
// entity of a live carrier, activity ignored, one table per kind.

import type { PrismaService } from '../prisma/prisma.service';
import { CarrierFleetAttachmentsRepository } from './carrier-fleet-attachments.repository';

function harness(counts: { vehicle?: number; trailer?: number; driver?: number } = {}) {
  const tx = {
    vehicle: { count: jest.fn(async () => counts.vehicle ?? 0) },
    trailer: { count: jest.fn(async () => counts.trailer ?? 0) },
    driver: { count: jest.fn(async () => counts.driver ?? 0) },
  };
  const repo = new CarrierFleetAttachmentsRepository({ tx } as unknown as PrismaService);
  return { repo, tx };
}

describe('CarrierFleetAttachmentsRepository.belongsToCarrier', () => {
  it.each(['vehicle', 'trailer', 'driver'] as const)(
    '%s: id + carrierId + live entity + live carrier (no active filter)',
    async (kind) => {
      const h = harness({ [kind]: 1 });

      await expect(h.repo.belongsToCarrier(kind, 'e-1', 'c-1')).resolves.toBe(true);
      expect(h.tx[kind].count).toHaveBeenCalledWith({
        where: { id: 'e-1', carrierId: 'c-1', deletedAt: null, carrier: { deletedAt: null } },
      });
    },
  );

  it('false when nothing matches (unknown, deleted or another carrier’s)', async () => {
    const h = harness();

    await expect(h.repo.belongsToCarrier('vehicle', 'e-1', 'c-2')).resolves.toBe(false);
    expect(h.tx.trailer.count).not.toHaveBeenCalled();
    expect(h.tx.driver.count).not.toHaveBeenCalled();
  });
});
