/**
 * DB-backed checks of the Frame import's real SQL (docs/34 stage 4) — the unit
 * specs run the service over fakes; this one runs `DailyKmImportRepository`
 * and `VehicleDelegationStatusRepository.vehicleIdsOnTripOnDay` against
 * Postgres with every migration:
 *   - the per-day advisory lock (`pg_advisory_xact_lock(hashtext(…))`) holds
 *     until commit — a second transaction cannot take it;
 *   - the cells of the day, `FOR UPDATE`, DECIMAL(7,1) km back as numbers;
 *   - `createManyAndReturn` + `skipDuplicates` (gps_import, importer) and the
 *     one-statement `UPDATE … FROM unnest(…)` (incl. a NULL km → idle) that
 *     keeps `notes` and the planista's explanation;
 *   - `lastDroveAt` never moves backwards;
 *   - «w wyjeździe» on day D with wall-clock `actual*` (decision 15);
 *   - «already imported» from the audit log, else from the gps_import cells.
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database.
 */

import { prisma } from '@magguarantee/database';

import { makeAuthUser } from '../src/common/testing/make-auth-user';
import { GpsDevicesRepository } from '../src/modules/gps-devices/gps-devices.repository';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { DailyKmImportRepository } from '../src/modules/vehicles/daily-km-import.repository';
import { DailyKmImportService } from '../src/modules/vehicles/daily-km-import.service';
import { fixturePeriod, frameReportXlsx } from '../src/modules/vehicles/frame-report/testing/xlsx-fixture';
import { VehicleDelegationStatusRepository } from '../src/modules/vehicles/vehicle-delegation-status.repository';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `FI-${RUN}-${s}`;
const DATE = '2026-11-05';
const DAY = new Date(`${DATE}T00:00:00.000Z`);
const at = (iso: string): Date => new Date(iso);

describeIfDb('Frame import — real SQL (docs/34 stage 4)', () => {
  const prismaService = new PrismaService();
  const repo = new DailyKmImportRepository(prismaService);
  const trips = new VehicleDelegationStatusRepository(prismaService);

  const ids = {
    users: [] as string[],
    carrier: '',
    trailer: '',
    trailerType: '',
    driver: '',
    vehicles: {} as Record<string, string>,
  };

  async function vehicle(key: string, extra: { lastDroveAt?: Date | null; active?: boolean } = {}): Promise<string> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId: ids.carrier,
        plateNumber: n(key),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        active: extra.active ?? true,
        lastDroveAt: extra.lastDroveAt ?? null,
      },
    });
    ids.vehicles[key] = v.id;
    return v.id;
  }

  async function delegation(
    vehicleKey: string,
    d: {
      status: 'zgloszony' | 'gotowy' | 'w_trasie' | 'zjechal' | 'anulowany';
      dep?: string | null;
      ret?: string | null;
      deleted?: boolean;
    },
  ): Promise<void> {
    await prisma.delegation.create({
      data: {
        vehicleId: ids.vehicles[vehicleKey] as string,
        trailerId: ids.trailer,
        driverId: ids.driver,
        carrierId: ids.carrier,
        departureAt: at('2026-11-01T08:00:00.000Z'),
        departureCountry: 'PL',
        departurePostalCode: '00-001',
        plannedReturnAt: at('2026-11-20T00:00:00.000Z'),
        returnCountry: 'PL',
        returnPostalCode: '00-001',
        status: d.status,
        actualDepartureAt: d.dep ? at(d.dep) : null,
        actualReturnAt: d.ret ? at(d.ret) : null,
        ...(d.status === 'anulowany' ? { cancelledAt: at('2026-11-02T00:00:00Z'), cancelReason: 'manual' } : {}),
        ...(d.deleted ? { deletedAt: at('2026-11-03T00:00:00Z') } : {}),
      },
    });
  }

  beforeAll(async () => {
    const importer = await prisma.user.create({
      data: { login: n('wer'), email: `${n('wer')}@example.com`, passwordHash: 'x', role: 'weryfikator', name: 'Wera FI' },
    });
    const cu = await prisma.user.create({
      data: { login: n('car'), email: `${n('car')}@example.com`, passwordHash: 'x', role: 'przewoznik', name: 'Carrier FI' },
    });
    const op = await prisma.user.create({
      data: { login: n('op'), email: `${n('op')}@example.com`, passwordHash: 'x', role: 'opiekun', name: 'Op FI' },
    });
    ids.users.push(importer.id, cu.id, op.id);
    const carrier = await prisma.carrier.create({
      data: {
        userId: cu.id,
        opiekunId: op.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
      },
    });
    ids.carrier = carrier.id;
    const type = await prisma.trailerType.create({ data: { name: n('type') } });
    ids.trailerType = type.id;
    ids.trailer = (
      await prisma.trailer.create({
        data: { carrierId: carrier.id, trailerTypeId: type.id, plateNumber: n('TR'), sideClearance: 2.5 },
      })
    ).id;
    ids.driver = (
      await prisma.driver.create({
        data: {
          carrierId: carrier.id,
          loginSlug: n('drv'),
          firstName: 'Jan',
          lastName: 'Testowy',
          phone: '+48000000000',
          idDocumentNumber: 'X',
          nationality: 'PL',
        },
      })
    ).id;
  });

  afterAll(async () => {
    // audit_log is append-only (DB trigger) — the spec writes its audit row
    // only inside a rolled-back transaction, so there is nothing to delete.
    const vehicleIds = Object.values(ids.vehicles);
    await prisma.vehicleDailyKm.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
    await prisma.delegation.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    if (ids.driver) await prisma.driver.deleteMany({ where: { id: ids.driver } });
    if (ids.trailer) await prisma.trailer.deleteMany({ where: { id: ids.trailer } });
    if (ids.trailerType) await prisma.trailerType.deleteMany({ where: { id: ids.trailerType } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('the day lock is held until the transaction ends', async () => {
    let probe: boolean | undefined;
    await prismaService.inTransaction(async () => {
      await repo.lockDay(DATE);
      const rows = await prisma.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`magguarantee:daily-km-import:${DATE}`})) AS locked`;
      probe = rows[0]?.locked;
    });
    expect(probe).toBe(false);
    const after = await prisma.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${`magguarantee:daily-km-import:${DATE}`})) AS locked`;
    expect(after[0]?.locked).toBe(true);
  });

  it('writes: insert (skipping an existing row), batched update keeping notes / explanation, read back FOR UPDATE', async () => {
    const importer = ids.users[0] as string;
    const a = await vehicle('A');
    const b = await vehicle('B');
    const c = await vehicle('C');
    const manual = await prisma.vehicleDailyKm.create({
      data: {
        vehicleId: c,
        date: DAY,
        state: 'drove',
        km: 580,
        source: 'manual',
        notedById: importer,
        notes: 'awaria',
        explanation: 'Czekał na załadunek.',
        explainedById: importer,
        explainedAt: at('2026-11-06T09:00:00.000Z'),
      },
    });

    await prismaService.inTransaction(async () => {
      const inserted = await repo.insertCells(
        [
          { vehicleId: a, state: 'drove', km: 632.7 },
          { vehicleId: b, state: 'idle', km: null },
          { vehicleId: c, state: 'drove', km: 1 }, // exists → skipped
        ],
        DAY,
        importer,
      );
      expect(inserted).toEqual(new Set([a, b]));

      const cells = await repo.listCellsForDay([a, b, c], DATE, true);
      expect(cells.sort((x, y) => x.vehicleId.localeCompare(y.vehicleId))).toEqual(
        [
          { id: expect.any(String), vehicleId: a, state: 'drove', km: 632.7, source: 'gps_import' },
          { id: expect.any(String), vehicleId: b, state: 'idle', km: null, source: 'gps_import' },
          { id: manual.id, vehicleId: c, state: 'drove', km: 580, source: 'manual' },
        ].sort((x, y) => x.vehicleId.localeCompare(y.vehicleId)),
      );

      const bCell = cells.find((x) => x.vehicleId === b);
      const updated = await repo.updateCells(
        [
          { id: manual.id, state: 'idle', km: null },
          { id: bCell?.id as string, state: 'drove', km: 0.1 },
        ],
        importer,
      );
      expect(updated).toEqual(new Set([b, c]));
    });

    const rowC = await prisma.vehicleDailyKm.findUniqueOrThrow({ where: { id: manual.id } });
    expect(rowC).toMatchObject({
      state: 'idle',
      km: null,
      source: 'gps_import',
      notedById: importer,
      notes: 'awaria',
      explanation: 'Czekał na załadunek.',
      explainedById: importer,
    });
    expect(rowC.updatedAt.getTime()).toBeGreaterThan(manual.updatedAt.getTime() - 1);
    expect(Math.abs(rowC.updatedAt.getTime() - Date.now())).toBeLessThan(5 * 60 * 1000);
    const rowB = await prisma.vehicleDailyKm.findFirstOrThrow({ where: { vehicleId: b, date: DAY } });
    expect([rowB.state, Number(rowB.km), rowB.source, rowB.notedById]).toEqual(['drove', 0.1, 'gps_import', importer]);
  });

  it('lastDroveAt: set when empty or earlier, never moved backwards; soft-deleted vehicles untouched', async () => {
    const empty = await vehicle('L-EMPTY');
    const earlier = await vehicle('L-EARLIER', { lastDroveAt: at('2026-11-01T00:00:00.000Z') });
    const later = await vehicle('L-LATER', { lastDroveAt: at('2026-11-07T00:00:00.000Z') });
    await expect(repo.bumpLastDroveAt([empty, earlier, later], DAY)).resolves.toBe(2);
    const rows = await prisma.vehicle.findMany({ where: { id: { in: [empty, earlier, later] } }, select: { id: true, lastDroveAt: true } });
    const byId = new Map(rows.map((r) => [r.id, r.lastDroveAt?.toISOString()]));
    expect(byId.get(empty)).toBe(DAY.toISOString());
    expect(byId.get(earlier)).toBe(DAY.toISOString());
    expect(byId.get(later)).toBe('2026-11-07T00:00:00.000Z');
  });

  it('listFleet includes soft-deleted vehicles (flagged) and the carrier name', async () => {
    const gone = await vehicle('GONE');
    await prisma.vehicle.update({ where: { id: gone }, data: { deletedAt: at('2026-11-02T00:00:00.000Z') } });
    const fleet = await repo.listFleet();
    expect(fleet.find((v) => v.id === gone)).toMatchObject({ deleted: true, plateNumber: n('GONE') });
    expect(fleet.find((v) => v.id === ids.vehicles.A)).toMatchObject({
      deleted: false,
      carrier: { id: ids.carrier, name: 'Carrier FI' },
    });
  });

  it('«w wyjeździe» on day D: actual dates only, both ends inclusive, wall-clock compared as is', async () => {
    const cases: Array<[string, Parameters<typeof delegation>[1], boolean]> = [
      ['T-OUT', { status: 'w_trasie', dep: '2026-11-03T10:00:00Z' }, true],
      ['T-RET-SAMEDAY', { status: 'zjechal', dep: '2026-11-02T10:00:00Z', ret: '2026-11-05T01:00:00Z' }, true],
      ['T-RET-BEFORE', { status: 'zjechal', dep: '2026-11-02T10:00:00Z', ret: '2026-11-04T23:59:00Z' }, false],
      ['T-DEP-LATE', { status: 'w_trasie', dep: '2026-11-05T23:30:00Z' }, true],
      ['T-DEP-NEXT', { status: 'w_trasie', dep: '2026-11-06T00:10:00Z' }, false],
      ['T-CANCELLED', { status: 'anulowany', dep: '2026-11-04T10:00:00Z' }, false],
      ['T-DELETED', { status: 'w_trasie', dep: '2026-11-04T10:00:00Z', deleted: true }, false],
      ['T-GOTOWY', { status: 'gotowy' }, false],
      ['T-ZJECHAL-NORET', { status: 'zjechal', dep: '2026-11-04T10:00:00Z' }, false],
    ];
    for (const [key, d] of cases) {
      await vehicle(key);
      await delegation(key, d);
    }
    const onTrip = await trips.vehicleIdsOnTripOnDay(
      cases.map(([key]) => ids.vehicles[key] as string),
      DAY,
    );
    const expected = cases.filter(([, , yes]) => yes).map(([key]) => ids.vehicles[key]);
    expect([...onTrip].sort()).toEqual([...expected].sort());
  });

  it('end to end: the service on a synthetic report, inside one transaction, then a re-import', async () => {
    const importer = makeAuthUser('weryfikator', { sub: ids.users[0] as string });
    const e1 = await vehicle('E1');
    const e2 = await vehicle('E2');
    const e3 = await vehicle('E3', { active: false });
    for (const [key, vehicleId] of [['E1', e1], ['E2', e2], ['E3', e3]] as const) {
      await prisma.gpsDevice.create({ data: { number: n(`MOB-${key}`), status: 'uzywany', vehicleId } });
    }
    const dateIso = '1999-03-04';
    await delegation('E1', { status: 'w_trasie', dep: '1999-03-01T08:00:00Z' });
    const service = new DailyKmImportService(repo, new GpsDevicesRepository(prismaService), trips);
    const report = (km1: number) => ({
      originalname: 'raport.xlsx',
      buffer: frameReportXlsx({
        period: fixturePeriod(dateIso),
        rows: [
          { number: n('mob-e1').toLowerCase(), km: km1 }, // case-insensitive device match, in a trip
          { number: n('MOB-E2'), km: 0 }, // no trip → idle
          { number: n('MOB-E3'), km: 5 }, // disabled → skipped
        ],
      }),
    });

    const first = await prismaService.inTransaction(() =>
      service.import(importer, report(632.7), { overwriteVehicleIds: [] }),
    );
    expect(first).toEqual({ date: dateIso, written: 2, skipped: 1, conflictsKept: 0 });

    const second = await prismaService.inTransaction(() =>
      service.import(importer, report(640.1), { overwriteVehicleIds: [] }),
    );
    expect(second).toEqual({ date: dateIso, written: 1, skipped: 1, conflictsKept: 0 });

    const rows = await prisma.vehicleDailyKm.findMany({
      where: { vehicleId: { in: [e1, e2, e3] }, date: new Date(`${dateIso}T00:00:00.000Z`) },
      orderBy: { vehicleId: 'asc' },
    });
    const byVehicle = new Map(rows.map((r) => [r.vehicleId, r]));
    expect(byVehicle.get(e1)).toMatchObject({ state: 'drove', source: 'gps_import', notedById: importer.sub });
    expect(Number(byVehicle.get(e1)?.km)).toBe(640.1);
    expect(byVehicle.get(e2)).toMatchObject({ state: 'idle', km: null, source: 'gps_import' });
    expect(byVehicle.has(e3)).toBe(false);
    const e1Vehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: e1 } });
    expect(e1Vehicle.lastDroveAt?.toISOString()).toBe(`${dateIso}T00:00:00.000Z`);

    await prisma.gpsDevice.deleteMany({ where: { vehicleId: { in: [e1, e2, e3] } } });
  });

  it('findLastImport: the audit row of the day first, else the newest gps_import cell', async () => {
    const importer = ids.users[0] as string;
    // A day no other run / user has touched (audit_log rows cannot be deleted).
    const day = new Date(Date.UTC(1990, 0, 1) + (Number(RUN) % 9000) * 24 * 60 * 60 * 1000);
    const dateIso = day.toISOString().slice(0, 10);
    await expect(repo.findLastImport(dateIso)).resolves.toBeNull();

    await repo.insertCells([{ vehicleId: ids.vehicles.A as string, state: 'drove', km: 1 }], day, importer);
    const fromCells = await repo.findLastImport(dateIso);
    expect(fromCells?.by).toEqual({ id: importer, name: 'Wera FI' });

    // The audit row is written inside a transaction that is rolled back.
    const sentinel = new Error('rollback');
    const outcome = await prismaService
      .inTransaction(async () => {
        await prismaService.tx.auditLog.create({
          data: {
            userId: importer,
            userRole: 'weryfikator',
            action: 'vehicle.importDailyKm',
            targetType: 'VehicleDailyKm',
            targetKey: dateIso,
            createdAt: at('2099-01-01T00:00:00.000Z'),
          },
        });
        await expect(repo.findLastImport(dateIso)).resolves.toEqual({
          at: at('2099-01-01T00:00:00.000Z'),
          by: { id: importer, name: 'Wera FI' },
        });
        throw sentinel;
      })
      .catch((e: unknown) => e);
    expect(outcome).toBe(sentinel);
    await expect(repo.findLastImport(dateIso)).resolves.toMatchObject({ by: { id: importer } });
  });
});
