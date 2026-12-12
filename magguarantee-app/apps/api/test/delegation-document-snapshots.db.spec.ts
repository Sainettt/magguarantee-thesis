/**
 * DB-backed checks of the document snapshots at departure (user decision
 * 2026-11-18, migration 20261118120000_delegation_documents_at_departure;
 * docs/33 §4.7, docs/36 decision 16). The unit specs run the services over
 * fakes; this one runs the real Prisma queries against Postgres:
 *   - `DelegationsRepository.findDepartureSnapshotInputs` — the departing
 *     trip's own vehicle / carrier, LIVE files only (nested reads bypass the
 *     soft-delete extension, so the explicit `deletedAt: null` is what keeps a
 *     soft-deleted scan out);
 *   - `DelegationsService.markInTransit` writes `agreementEffectiveAtDeparture`
 *     / `carrierDocsCompleteAtDeparture` with the status;
 *   - the user's example end to end: porozumienie scan and OCP there at
 *     departure, deleted after it → the porozumienie gate and the «braki
 *     danych» block still let the wniosek through (`claimIneligibleReasonOf`,
 *     `CarrierReadinessService.claimDataIncomplete` over
 *     `CarriersRepository.findTripClaimData`);
 *   - docs/37 decision 7 (2026-11-20) — departure readiness over the real
 *     `CarriersRepository.findById`: a mark on an active fleet record is the
 *     non-blocking `pendingFleet` (the carrier stays ready), the carrier's own
 *     mark is `pendingData` (not ready).
 *
 * Creates its own rows (unique suffix) and removes them. Skipped when
 * `DATABASE_URL` is not set. Run it against a scratch database.
 */

import { prisma } from '@magguarantee/database';
import { VEHICLE_NOT_GUARANTEED } from '@magguarantee/shared';

import { CarrierReadinessService } from '../src/modules/carriers/carrier-readiness.service';
import { CarriersRepository } from '../src/modules/carriers/carriers.repository';
import { claimIneligibleReasonOf } from '../src/modules/delegations/delegation-claim-gate';
import { DelegationsRepository } from '../src/modules/delegations/delegations.repository';
import { DelegationsService } from '../src/modules/delegations/delegations.service';
import type { DriversRepository } from '../src/modules/drivers/drivers.repository';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import type { TrailersRepository } from '../src/modules/trailers/trailers.repository';
import type { VehiclesRepository } from '../src/modules/vehicles/vehicles.repository';
import { makeAuthUser } from '../src/common/testing/make-auth-user';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

const RUN = `${Date.now()}`;
const n = (s: string): string => `SNAP-${RUN}-${s}`;
const DAY = 86_400_000;

describeIfDb('Document snapshots at departure — real Prisma queries (decision 2026-11-18)', () => {
  const prismaService = new PrismaService();
  const delegationsRepo = new DelegationsRepository(prismaService);
  const carriersRepo = new CarriersRepository(prismaService);
  const readiness = new CarrierReadinessService(carriersRepo);
  const service = new DelegationsService(
    delegationsRepo,
    carriersRepo,
    {} as VehiclesRepository,
    {} as DriversRepository,
    {} as TrailersRepository,
    readiness,
  );

  const ids = {
    users: [] as string[],
    carrier: '',
    trailerType: '',
    trailer: '',
    driver: '',
    vehicles: [] as string[],
    delegations: [] as string[],
  };
  let weryfikator: ReturnType<typeof makeAuthUser>;

  async function user(tag: string, role: 'opiekun' | 'przewoznik' | 'weryfikator'): Promise<string> {
    const u = await prisma.user.create({
      data: { login: n(tag), email: `${n(tag)}@example.com`, passwordHash: 'x', role, name: tag },
      select: { id: true },
    });
    ids.users.push(u.id);
    return u.id;
  }

  function file(tag: string) {
    return {
      storageKey: `snap/${RUN}/${tag}.pdf`,
      fileName: `${tag}.pdf`,
      mimeType: 'application/pdf',
      size: 1,
    };
  }

  /** A vehicle on porozumienie (flag + approved scan) with a `gotowy` trip. */
  async function readyTrip(plate: string): Promise<{ vehicleId: string; delegationId: string; scanId: string }> {
    const v = await prisma.vehicle.create({
      data: {
        carrierId: ids.carrier,
        plateNumber: n(plate),
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        agreement: true,
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
      select: { id: true },
    });
    ids.vehicles.push(v.id);
    const scan = await prisma.vehicleAttachment.create({
      data: { vehicleId: v.id, category: 'agreement', status: 'approved', ...file(`${plate}-scan`) },
      select: { id: true },
    });
    const d = await prisma.delegation.create({
      data: {
        vehicleId: v.id,
        trailerId: ids.trailer,
        driverId: ids.driver,
        carrierId: ids.carrier,
        departureAt: new Date(Date.now() - 2 * DAY),
        departureCountry: 'PL',
        departurePostalCode: '00-001',
        plannedReturnAt: new Date(Date.now() + 3 * DAY),
        returnCountry: 'PL',
        returnPostalCode: '00-001',
        status: 'gotowy',
      },
      select: { id: true },
    });
    ids.delegations.push(d.id);
    return { vehicleId: v.id, delegationId: d.id, scanId: scan.id };
  }

  const departNow = (delegationId: string) =>
    prismaService.inTransaction(() =>
      service.markInTransit(weryfikator, delegationId, {
        // Yesterday — inside [reported day, Warsaw wall-clock now].
        actualDepartureAt: new Date(Date.now() - DAY).toISOString(),
      }),
    );

  beforeAll(async () => {
    const op = await user('op', 'opiekun');
    const car = await user('car', 'przewoznik');
    weryfikator = makeAuthUser('weryfikator', { sub: await user('wer', 'weryfikator') });
    const c = await prisma.carrier.create({
      data: {
        userId: car,
        opiekunId: op,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'T',
        phone: '+480000',
        ordersEmail: 'o@example.com',
        accountEur: 'PL00',
        insuranceValue: 1,
        companyAddress: 'ul. Testowa 1',
        registryKind: 'ceidg',
      },
      select: { id: true },
    });
    ids.carrier = c.id;
    await prisma.carrierAttachment.create({
      data: { carrierId: c.id, category: 'insurance', status: 'approved', ...file('ocp') },
    });
    await prisma.carrierAttachment.create({
      data: { carrierId: c.id, category: 'ceidg', status: 'approved', ...file('ceidg') },
    });
    // A soft-deleted kabotaż file must not count anywhere.
    await prisma.carrierAttachment.create({
      data: {
        carrierId: c.id,
        category: 'cabotage_de_insurance',
        status: 'approved',
        deletedAt: new Date(),
        ...file('kab-deleted'),
      },
    });
    ids.trailerType = (await prisma.trailerType.create({ data: { name: n('type') }, select: { id: true } })).id;
    ids.trailer = (
      await prisma.trailer.create({
        data: { carrierId: c.id, trailerTypeId: ids.trailerType, plateNumber: n('TR'), sideClearance: 2.5 },
        select: { id: true },
      })
    ).id;
    ids.driver = (
      await prisma.driver.create({
        data: {
          carrierId: c.id,
          loginSlug: n('drv'),
          firstName: 'Jan',
          lastName: 'Testowy',
          phone: '+48000000000',
          idDocumentNumber: 'X',
          nationality: 'PL',
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    // RESTRICT FKs: trips → vehicles (attachments cascade) → fleet → carrier → users.
    await prisma.delegation.deleteMany({ where: { id: { in: ids.delegations } } });
    await prisma.vehicle.deleteMany({ where: { id: { in: ids.vehicles } } });
    if (ids.carrier) {
      await prisma.driver.deleteMany({ where: { carrierId: ids.carrier } });
      await prisma.trailer.deleteMany({ where: { carrierId: ids.carrier } });
    }
    if (ids.trailerType) await prisma.trailerType.deleteMany({ where: { id: ids.trailerType } });
    if (ids.carrier) await prisma.carrier.deleteMany({ where: { id: ids.carrier } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  it('findDepartureSnapshotInputs reads the trip’s own vehicle / carrier, live files only', async () => {
    const { vehicleId, delegationId } = await readyTrip('INPUTS');
    // A second, soft-deleted porozumienie scan — must not be read.
    await prisma.vehicleAttachment.create({
      data: { vehicleId, category: 'agreement', status: 'approved', deletedAt: new Date(), ...file('scan-deleted') },
    });
    const inputs = await delegationsRepo.findDepartureSnapshotInputs(vehicleId, delegationId);
    expect(inputs.agreement.agreement).toBe(true);
    expect(inputs.agreement.attachments).toHaveLength(1);
    expect(inputs.agreement.attachments[0]).toMatchObject({ category: 'agreement', status: 'approved', deletedAt: null });
    expect(inputs.carrierDocuments.registryKind).toBe('ceidg');
    expect(inputs.carrierDocuments.cabotageDe).toBe(false);
    expect(inputs.carrierDocuments.files.map((f) => f.category).sort()).toEqual(['ceidg', 'insurance']);
  });

  it('markInTransit stores true / true in the same update as the status', async () => {
    const { delegationId } = await readyTrip('DEPART');
    const out = await departNow(delegationId);
    expect(out.status).toBe('w_trasie');
    const stored = await prisma.delegation.findUniqueOrThrow({
      where: { id: delegationId },
      select: { status: true, agreementEffectiveAtDeparture: true, carrierDocsCompleteAtDeparture: true },
    });
    expect(stored).toEqual({
      status: 'w_trasie',
      agreementEffectiveAtDeparture: true,
      carrierDocsCompleteAtDeparture: true,
    });
  });

  it('a pending-only porozumienie scan at departure → false; approving it later does not help', async () => {
    const { delegationId, scanId } = await readyTrip('PENDING');
    await prisma.vehicleAttachment.update({ where: { id: scanId }, data: { status: 'pending' } });
    await departNow(delegationId);
    // Approved after the departure — the vehicle is on porozumienie NOW.
    await prisma.vehicleAttachment.update({ where: { id: scanId }, data: { status: 'approved' } });
    const row = await delegationsRepo.findById(delegationId);
    expect(row?.agreementEffectiveAtDeparture).toBe(false);
    expect(claimIneligibleReasonOf({ ...row!, gpsDeviceNumberAtDeparture: 'GPS-1', lateNotice: false })).toBe(
      VEHICLE_NOT_GUARANTEED,
    );
  });

  it('the user’s example: scan and OCP there at departure, deleted since → the wniosek stays allowed', async () => {
    const { delegationId, scanId } = await readyTrip('EXAMPLE');
    await departNow(delegationId);
    await prisma.delegation.update({
      where: { id: delegationId },
      data: { status: 'zjechal', actualReturnAt: new Date() },
    });
    // After the trip: the porozumienie scan and the OCP are soft-deleted.
    await prisma.vehicleAttachment.update({ where: { id: scanId }, data: { deletedAt: new Date() } });
    const ocp = await prisma.carrierAttachment.findFirstOrThrow({
      where: { carrierId: ids.carrier, category: 'insurance', deletedAt: null },
      select: { id: true },
    });
    await prisma.carrierAttachment.update({ where: { id: ocp.id }, data: { deletedAt: new Date() } });
    try {
      const row = await delegationsRepo.findById(delegationId);
      expect(row?.vehicle?.agreementScans).toEqual([]);
      expect(claimIneligibleReasonOf({ ...row!, gpsDeviceNumberAtDeparture: 'GPS-1', lateNotice: false })).toBeNull();
      await expect(carriersRepo.findTripClaimData(delegationId)).resolves.toEqual({
        pendingRecords: false,
        carrierDocsCompleteAtDeparture: true,
      });
      await expect(readiness.claimDataIncomplete(ids.carrier, delegationId)).resolves.toBe(false);
      // A legacy wniosek without a trip — documents «now»: blocked.
      await expect(readiness.claimDataIncomplete(ids.carrier, null)).resolves.toBe(true);
      // Departure readiness stays «now».
      await expect(readiness.forCarrier(ids.carrier)).resolves.toMatchObject({ pendingData: true });
    } finally {
      await prisma.carrierAttachment.update({ where: { id: ocp.id }, data: { deletedAt: null } });
    }
  });

  it('docs/37 decision 7 — fleet marks leave the carrier ready (pendingFleet); its own marks do not', async () => {
    await readyTrip('READY');
    try {
      await expect(readiness.forCarrier(ids.carrier)).resolves.toMatchObject({
        incompleteFleet: false,
        pendingData: false,
        pendingFleet: false,
        ready: true,
      });
      await prisma.driver.update({ where: { id: ids.driver }, data: { pendingFields: ['phone'] } });
      await prisma.trailer.update({ where: { id: ids.trailer }, data: { pendingFields: ['certXlFile'] } });
      await expect(readiness.forCarrier(ids.carrier)).resolves.toMatchObject({
        pendingData: false,
        pendingFleet: true,
        ready: true,
      });
      await prisma.carrier.update({ where: { id: ids.carrier }, data: { pendingFields: ['nip'] } });
      await expect(readiness.forCarrier(ids.carrier)).resolves.toMatchObject({
        pendingData: true,
        pendingFleet: true,
        ready: false,
      });
    } finally {
      await prisma.carrier.update({ where: { id: ids.carrier }, data: { pendingFields: [] } });
      await prisma.driver.update({ where: { id: ids.driver }, data: { pendingFields: [] } });
      await prisma.trailer.update({ where: { id: ids.trailer }, data: { pendingFields: [] } });
    }
  });
});
