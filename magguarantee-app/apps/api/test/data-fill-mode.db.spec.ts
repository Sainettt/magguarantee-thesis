/**
 * DB-backed checks of the two repositories of «Tryb uzupełniania danych»
 * (docs/37) — the unit specs run the services over fakes, this one runs the
 * real Prisma queries:
 *   - `PendingMarksRepository`: the select behind the non-field marks (the
 *     `gpsDevice` relation, GB / IT / FR, `certXl`, `adr`, ONLY approved live
 *     files — the nested read bypasses the soft-delete extension) and the
 *     write of `pendingFields`; `PendingMarksService.dropStale` end to end;
 *   - `DataFillModeRepository`: the two `app_config` rows (no row → null,
 *     upsert both, `until = ''` when cleared) and the newest audit row of the
 *     save.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database.
 */

import { prisma } from '@magguarantee/database';
import { DATA_FILL_MODE_CONFIG_KEYS } from '@magguarantee/shared';

import { DataFillModeRepository } from '../src/modules/data-fill-mode/data-fill-mode.repository';
import { PendingMarksRepository } from '../src/modules/pending-marks/pending-marks.repository';
import { PendingMarksService } from '../src/modules/pending-marks/pending-marks.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `DFM-${RUN}-${s}`;

describeIfDb('data-fill mode — real Prisma queries (docs/37)', () => {
  const prismaService = new PrismaService();
  const marksRepo = new PendingMarksRepository(prismaService);
  const marks = new PendingMarksService(marksRepo);
  const modeRepo = new DataFillModeRepository(prismaService);

  const ids = { users: [] as string[], carrier: '', vehicle: '', trailer: '', driver: '', device: '', type: '' };
  const savedConfig = new Map<string, string>();

  beforeAll(async () => {
    for (const row of await prisma.appConfig.findMany({
      where: { key: { in: [DATA_FILL_MODE_CONFIG_KEYS.enabled, DATA_FILL_MODE_CONFIG_KEYS.until] } },
    })) {
      savedConfig.set(row.key, row.value);
    }
    const op = await prisma.user.create({
      data: { login: n('op'), email: `${n('op')}@example.com`, passwordHash: 'x', role: 'opiekun', name: 'Op' },
    });
    const cu = await prisma.user.create({
      data: { login: n('car'), email: `${n('car')}@example.com`, passwordHash: 'x', role: 'przewoznik', name: 'Car' },
    });
    ids.users.push(op.id, cu.id);
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu.id,
        opiekunId: op.id,
        nip: '',
        contactPerson: '',
        phone: '',
        ordersEmail: `brak+${n('car').toLowerCase()}@myfloat.invalid`,
        accountEur: '',
        insuranceValue: 0,
        companyAddress: '',
        pendingFields: ['nip'],
      },
    });
    ids.carrier = carrier.id;
    const vehicle = await prisma.vehicle.create({
      data: {
        carrierId: carrier.id,
        plateNumber: n('V'),
        certificateL: false,
        euro: 'VI',
        type: 'STD',
        gb: true,
        it: false,
        fr: null,
        pendingFields: ['type', 'gpsAgreementScan', 'countries'],
      },
    });
    ids.vehicle = vehicle.id;
    const device = await prisma.gpsDevice.create({
      data: { number: n('GPS'), status: 'uzywany', vehicleId: vehicle.id },
    });
    ids.device = device.id;
    const type = await prisma.trailerType.create({ data: { name: n('TT'), active: true } });
    ids.type = type.id;
    const trailer = await prisma.trailer.create({
      data: {
        carrierId: carrier.id,
        plateNumber: n('T'),
        trailerTypeId: type.id,
        sideClearance: 0,
        certXl: true,
        // DB CHECK trailer_cert_xl_valid_when_cert_xl (2026-11-23): set with certXl.
        certXlValid: false,
        pendingFields: ['certXlFile'],
      },
    });
    ids.trailer = trailer.id;
    const driver = await prisma.driver.create({
      data: {
        carrierId: carrier.id,
        loginSlug: n('d').toLowerCase(),
        firstName: 'Jan',
        lastName: 'Nowak',
        phone: '',
        idDocumentNumber: '',
        nationality: 'OTHER',
        languages: [],
        adr: true,
        adrClasses: ['3'],
        pendingFields: ['adrCertificateFile'],
      },
    });
    ids.driver = driver.id;
  });

  afterAll(async () => {
    await prisma.gpsDevice.deleteMany({ where: { id: ids.device } });
    await prisma.vehicleAttachment.deleteMany({ where: { vehicleId: ids.vehicle } });
    await prisma.trailerAttachment.deleteMany({ where: { trailerId: ids.trailer } });
    await prisma.driverAttachment.deleteMany({ where: { driverId: ids.driver } });
    await prisma.vehicle.deleteMany({ where: { id: ids.vehicle } });
    await prisma.trailer.deleteMany({ where: { id: ids.trailer } });
    await prisma.driver.deleteMany({ where: { id: ids.driver } });
    await prisma.trailerType.deleteMany({ where: { id: ids.type } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    // Restore the switch as it was before the run.
    await prisma.appConfig.deleteMany({
      where: { key: { in: [DATA_FILL_MODE_CONFIG_KEYS.enabled, DATA_FILL_MODE_CONFIG_KEYS.until] } },
    });
    for (const [key, value] of savedConfig) await prisma.appConfig.create({ data: { key, value } });
    await prisma.$disconnect();
  });

  describe('PendingMarksRepository', () => {
    it('reads the vehicle state: the mounted device, GB / IT / FR, no counting file yet', async () => {
      const found = await marksRepo.findVehicle(ids.vehicle);
      expect(found).toEqual({
        pendingFields: ['type', 'gpsAgreementScan', 'countries'],
        state: { gpsDevice: { status: 'uzywany' }, gb: true, it: false, fr: null, attachments: [] },
      });
    });

    it('only approved live files reach the state (pending / deleted are filtered in SQL)', async () => {
      const base = {
        vehicleId: ids.vehicle,
        category: 'gps' as const,
        fileName: 'u.pdf',
        mimeType: 'application/pdf',
        size: 1,
      };
      await prisma.vehicleAttachment.create({ data: { ...base, storageKey: n('p.pdf'), status: 'pending' } });
      await prisma.vehicleAttachment.create({
        data: { ...base, storageKey: n('d.pdf'), status: 'approved', deletedAt: new Date() },
      });
      const found = await marksRepo.findVehicle(ids.vehicle);
      expect(found?.state.attachments).toEqual([]);
      await expect(marks.dropStale('vehicle', ids.vehicle)).resolves.toBeNull();
    });

    it('dropStale: the second country drops `countries`; an approved umowa drops `gpsAgreementScan`', async () => {
      await prisma.vehicle.update({ where: { id: ids.vehicle }, data: { it: true } });
      await expect(marks.dropStale('vehicle', ids.vehicle)).resolves.toEqual(['type', 'gpsAgreementScan']);
      await prisma.vehicleAttachment.create({
        data: {
          vehicleId: ids.vehicle,
          category: 'gps',
          storageKey: n('a.pdf'),
          fileName: 'u.pdf',
          mimeType: 'application/pdf',
          size: 1,
          status: 'approved',
        },
      });
      await expect(marks.dropStale('vehicle', ids.vehicle)).resolves.toEqual(['type']);
      const row = await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.vehicle } });
      expect(row.pendingFields).toEqual(['type']);
    });

    it('trailer: certXl off drops `certXlFile`', async () => {
      await expect(marks.dropStale('trailer', ids.trailer)).resolves.toBeNull();
      await prisma.trailer.update({ where: { id: ids.trailer }, data: { certXl: false, certXlValid: null } });
      await expect(marks.dropStale('trailer', ids.trailer)).resolves.toEqual([]);
      expect((await prisma.trailer.findUniqueOrThrow({ where: { id: ids.trailer } })).pendingFields).toEqual([]);
    });

    it('driver: an approved świadectwo ADR drops `adrCertificateFile`', async () => {
      await prisma.driverAttachment.create({
        data: {
          driverId: ids.driver,
          category: 'adr',
          storageKey: n('adr.pdf'),
          fileName: 'adr.pdf',
          mimeType: 'application/pdf',
          size: 1,
          status: 'approved',
          expiresAt: new Date('2028-01-01T00:00:00.000Z'),
        },
      });
      await expect(marks.dropStale('driver', ids.driver)).resolves.toEqual([]);
    });

    it('a missing record → null', async () => {
      await expect(marksRepo.findTrailer('00000000-0000-4000-8000-000000000000')).resolves.toBeNull();
    });
  });

  describe('DataFillModeRepository', () => {
    it('no rows → null / null; save writes both, `until` cleared as ""', async () => {
      await prisma.appConfig.deleteMany({
        where: { key: { in: [DATA_FILL_MODE_CONFIG_KEYS.enabled, DATA_FILL_MODE_CONFIG_KEYS.until] } },
      });
      await expect(modeRepo.findRaw()).resolves.toEqual({ enabled: null, until: null });
      await modeRepo.save(true, '2026-12-31');
      await expect(modeRepo.findRaw()).resolves.toEqual({ enabled: 'true', until: '2026-12-31' });
      await modeRepo.save(false, null);
      await expect(modeRepo.findRaw()).resolves.toEqual({ enabled: 'false', until: '' });
    });

    it('the last change is the newest settings.updateDataFillMode row of AppConfig / data-fill-mode', async () => {
      // `audit_log` is append-only (a trigger refuses DELETE): the row is
      // written and read inside ONE transaction that is then rolled back.
      class Rollback extends Error {}
      const [userId] = ids.users;
      let last: unknown;
      await prismaService
        .inTransaction(async () => {
          await prismaService.tx.auditLog.create({
            data: {
              action: 'settings.updateDataFillMode',
              targetType: 'AppConfig',
              targetKey: 'data-fill-mode',
              userId,
              createdAt: new Date('2200-01-01T00:00:00.000Z'),
            },
          });
          last = await modeRepo.findLastChange();
          throw new Rollback();
        })
        .catch((e: unknown) => {
          if (!(e instanceof Rollback)) throw e;
        });
      expect(last).toMatchObject({ at: new Date('2200-01-01T00:00:00.000Z'), by: { id: userId } });
      expect(
        await prisma.auditLog.count({ where: { targetKey: 'data-fill-mode', userId } }),
      ).toBe(0);
    });
  });
});
