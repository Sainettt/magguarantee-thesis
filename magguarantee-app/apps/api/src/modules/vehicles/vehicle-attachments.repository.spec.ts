// VehicleAttachmentsRepository.create — umowa GPS / porozumienie have no
// expiry since 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`): a new row
// is ALWAYS written with `expiresAt = null`, whoever uploads it and through
// whichever path (vehicle form, «Dokumenty» tab). Prisma is a recording fake.

import type { PrismaService } from '../prisma/prisma.service';
import {
  VehicleAttachmentsRepository,
  type CreateVehicleAttachmentInput,
} from './vehicle-attachments.repository';

const NOW = new Date('2026-11-12T10:00:00.000Z');

function harness() {
  const create = jest.fn(async (args: { data: Record<string, unknown> }) => ({
    id: 'att-1',
    ...args.data,
    uploadedBy: null,
    reviewedAt: null,
    rejectReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  }));
  const prisma = { tx: { vehicleAttachment: { create } } } as unknown as PrismaService;
  return { repo: new VehicleAttachmentsRepository(prisma), create };
}

const INPUT: CreateVehicleAttachmentInput = {
  vehicleId: 'v-1',
  category: 'gps',
  storageKey: 'vehicles/v-1/gps/x.pdf',
  fileName: 'umowa.pdf',
  mimeType: 'application/pdf',
  size: 10,
  uploadedById: 'u-1',
  status: 'pending',
};

describe('VehicleAttachmentsRepository.create — no expiry on vehicle files (2026-11-12)', () => {
  it.each(['gps', 'agreement'] as const)('a new %s row is written with expiresAt = null', async (category) => {
    const h = harness();

    const row = await h.repo.create({ ...INPUT, category });

    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ category, expiresAt: null, status: 'pending', uploadedById: 'u-1' }),
      }),
    );
    expect(row).toMatchObject({ id: 'att-1', category, expiresAt: null });
  });
});
