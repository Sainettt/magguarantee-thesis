/**
 * docs/40 stage 3 — the third registry kind `foreign` against real Postgres
 * (migration 20261125120000_carrier_foreign_registry). The unit specs run the
 * rules over fakes; this one runs the real repositories and the service's
 * update transaction:
 *   - `CarriersRepository.create` writes `registryKind = 'foreign'` with
 *     `registryCountry` / `registryDetails`; `findById` reads them back and a
 *     `foreign` file (enum value added BEFORE `other`) counts as the registry;
 *   - `CarriersService.update` CEIDG → foreign soft-deletes the CEIDG AND KRS
 *     files (`CarrierAttachmentsRepository.softDeleteCategories`, one
 *     `category IN (…)`), stores the new `foreign` file and the details in ONE
 *     transaction;
 *   - staying `foreign`: new details alone, no file, nothing removed;
 *   - foreign → KRS: both columns NULL, the `foreign` file soft-deleted.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database migrated to the
 * worktree's schema.
 */

import { prisma } from '@magguarantee/database';

import { makeAuthUser } from '../src/common/testing/make-auth-user';
import type { AuthUser } from '../src/modules/auth/decorators/current-user.decorator';
import type { PasswordService } from '../src/modules/auth/password.service';
import { CarrierAttachmentsRepository } from '../src/modules/carriers/carrier-attachments.repository';
import { CarrierAttachmentsService } from '../src/modules/carriers/carrier-attachments.service';
import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { CarriersService } from '../src/modules/carriers/carriers.service';
import { pdfFile } from '../src/modules/carriers/testing/carrier-form.fixtures';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { VehicleGpsLinkService } from '../src/modules/gps-devices/vehicle-gps-link.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { StorageService } from '../src/modules/storage/storage.service';
import type { UsersRepository } from '../src/modules/users/users.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `FRDB-${RUN}-${s}`;
const HRB = 'HRB 19445, Amtsgericht Frankfurt (Oder)';

describeIfDb('foreign carrier registry (real Postgres, docs/40 stage 3)', () => {
  const prismaService = new PrismaService();
  const carriersRepo = new CarriersRepository(prismaService);
  const attachmentsRepo = new CarrierAttachmentsRepository(prismaService);
  /** MinIO stand-in — staging only needs `put`. */
  const storage = {
    put: async () => undefined,
    delete: async () => undefined,
  } as unknown as StorageService;
  const carrierFiles = new CarrierAttachmentsService(carriersRepo, attachmentsRepo, storage);
  const svc = new CarriersService(
    carriersRepo,
    {} as UsersRepository,
    {} as PasswordService,
    carrierFiles,
    new VehicleGpsLinkService(new GpsDevicesRepository(prismaService)),
  );
  /** The staff uploader — a real user (`uploadedById` is a FK), set in `beforeAll`. */
  let admin: AuthUser = makeAuthUser('admin');

  const ids = { users: [] as string[], carriers: [] as string[] };
  let opiekunId = '';

  async function newCarrier(tag: string): Promise<string> {
    const row = await carriersRepo.create({
      login: n(tag),
      email: `${n(tag)}@example.com`,
      name: tag,
      passwordHash: 'x',
      nip: 'DE123456789',
      contactPerson: 'Leo',
      phone: '+49 30 1234567',
      ordersEmail: `${n(tag)}-orders@example.com`,
      accountEur: 'DE89370400440532013000',
      insuranceValue: 300_000,
      companyAddress: 'Frankfurt (Oder)',
      opiekunId,
      cabotageDe: false,
      registryKind: 'ceidg',
    });
    ids.carriers.push(row.id);
    ids.users.push(row.userId);
    return row.id;
  }

  async function file(carrierId: string, category: 'insurance' | 'ceidg' | 'krs' | 'foreign'): Promise<string> {
    const row = await attachmentsRepo.create({
      carrierId,
      category,
      storageKey: `carriers/${carrierId}/${category}/${n(category)}.pdf`,
      fileName: `${category}.pdf`,
      mimeType: 'application/pdf',
      size: 10,
      uploadedById: null,
      expiresAt: category === 'insurance' ? new Date('2027-03-31T00:00:00.000Z') : null,
      status: 'approved',
    });
    return row.id;
  }

  async function liveCategories(carrierId: string): Promise<string[]> {
    const rows = await prisma.carrierAttachment.findMany({
      where: { carrierId, deletedAt: null },
      select: { category: true },
      orderBy: { category: 'asc' },
    });
    return rows.map((r) => r.category);
  }

  beforeAll(async () => {
    const op = await prisma.user.create({
      data: { login: n('op'), email: `${n('op')}@example.com`, passwordHash: 'x', role: 'opiekun', name: 'Op' },
      select: { id: true },
    });
    opiekunId = op.id;
    ids.users.push(op.id);
    const ad = await prisma.user.create({
      data: { login: n('admin'), email: `${n('admin')}@example.com`, passwordHash: 'x', role: 'admin', name: 'Ad' },
      select: { id: true },
    });
    ids.users.push(ad.id);
    admin = makeAuthUser('admin', { sub: ad.id });
  });

  afterAll(async () => {
    // Raw singleton — real deletes; attachments go with the carrier (CASCADE).
    await prisma.carrier.deleteMany({ where: { id: { in: ids.carriers } } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('create + read: foreign kind with country and details; a `foreign` file closes the registry gap', async () => {
    const row = await carriersRepo.create({
      login: n('leo'),
      email: `${n('leo')}@example.com`,
      name: 'LEO-TRANS',
      passwordHash: 'x',
      nip: 'DE123456789',
      contactPerson: 'Leo',
      phone: '+49 30 1234567',
      ordersEmail: `${n('leo')}-orders@example.com`,
      accountEur: 'DE89370400440532013000',
      insuranceValue: 300_000,
      companyAddress: 'Frankfurt (Oder)',
      opiekunId,
      cabotageDe: false,
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: HRB,
    });
    ids.carriers.push(row.id);
    ids.users.push(row.userId);
    expect(row).toMatchObject({ registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB });
    expect(svc.toDto(row).missingDocuments).toEqual(['insurance', 'registry_foreign']);

    await file(row.id, 'insurance');
    await file(row.id, 'foreign');
    const back = await carriersRepo.findById(row.id);
    expect(back?.approvedDocuments.map((d) => d.category).sort()).toEqual(['foreign', 'insurance']);
    expect(svc.toDto(back!)).toMatchObject({
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: HRB,
      missingDocuments: [],
    });
  });

  it('CEIDG → foreign: the CEIDG and KRS files go, the foreign file and the details land in one transaction', async () => {
    const id = await newCarrier('switch');
    await file(id, 'insurance');
    await file(id, 'ceidg');
    await file(id, 'krs');

    const out = await svc.update(
      admin,
      id,
      { registryKind: 'foreign', registryCountry: 'DE', registryDetails: HRB },
      { registry: pdfFile('gewerbe.pdf', 'registry') },
    );

    expect(out).toMatchObject({
      registryKind: 'foreign',
      registryCountry: 'DE',
      registryDetails: HRB,
      missingDocuments: [],
    });
    expect(await liveCategories(id)).toEqual(['insurance', 'foreign']);
    // Soft-deleted, not gone: both old registry rows still exist.
    expect(
      await prisma.carrierAttachment.count({ where: { carrierId: id, category: { in: ['ceidg', 'krs'] } } }),
    ).toBe(2);

    // Staying foreign: new details alone — no file, nothing removed.
    const fixed = await svc.update(admin, id, { registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' });
    expect(fixed).toMatchObject({ registryCountry: 'DE', registryDetails: 'HRB 19445 B, Amtsgericht Frankfurt (Oder)' });
    expect(await liveCategories(id)).toEqual(['insurance', 'foreign']);

    // foreign → KRS: both columns NULL, the foreign file soft-deleted.
    const krs = await svc.update(admin, id, { registryKind: 'krs' }, { registry: pdfFile('krs.pdf', 'registry') });
    expect(krs).toMatchObject({ registryKind: 'krs', registryCountry: null, registryDetails: null, missingDocuments: [] });
    expect(await liveCategories(id)).toEqual(['insurance', 'krs']);
    const stored = await prisma.carrier.findUniqueOrThrow({
      where: { id },
      select: { registryKind: true, registryCountry: true, registryDetails: true },
    });
    expect(stored).toEqual({ registryKind: 'krs', registryCountry: null, registryDetails: null });
  });

  it('softDeleteCategories with an empty list touches nothing', async () => {
    const id = await newCarrier('empty');
    await file(id, 'ceidg');
    expect(await attachmentsRepo.softDeleteCategories(id, [])).toBe(0);
    expect(await liveCategories(id)).toEqual(['ceidg']);
  });
});
