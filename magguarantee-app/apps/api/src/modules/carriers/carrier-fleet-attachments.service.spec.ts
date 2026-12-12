// CarrierFleetAttachmentsService — carrier-scoped uploads into the fleet
// (docs/30 §3 rows 3, 10): 404 unless the entity is a live one of `:id`,
// 400 without a file, status by the uploader's role (przewoznik → pending,
// staff → approved), the expiry rule of the kind (none for a vehicle file
// since 2026-11-12 and for a certyfikat XL since 2026-11-23), delegation to
// the kind's `attachFile`, the audit metadata.

import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { DOCUMENT_EXPIRY_NOT_ALLOWED } from '@magguarantee/shared';

import type { UploadedFile } from '../../common/attachments';
import { AuditContext, type AuditContextStore } from '../../common/audit';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { DriversService } from '../drivers/drivers.service';
import type { TrailersService } from '../trailers/trailers.service';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { CarrierFleetAttachmentsRepository } from './carrier-fleet-attachments.repository';
import { CarrierFleetAttachmentsService } from './carrier-fleet-attachments.service';

const CARRIER = 'c-1';

const FILE: UploadedFile = {
  fieldname: 'file',
  originalname: 'umowa.pdf',
  mimetype: 'application/pdf',
  size: 100,
  buffer: Buffer.from('%PDF'),
};

function harness(belongs = true) {
  const repo = { belongsToCarrier: jest.fn(async () => belongs) };
  const vehicles = { attachFile: jest.fn(async () => ({ id: 'att-v' })) };
  const trailers = { attachFile: jest.fn(async () => ({ id: 'att-t' })) };
  const drivers = { attachFile: jest.fn(async () => ({ id: 'att-d' })) };
  const service = new CarrierFleetAttachmentsService(
    repo as unknown as CarrierFleetAttachmentsRepository,
    vehicles as unknown as VehiclesService,
    trailers as unknown as TrailersService,
    drivers as unknown as DriversService,
  );
  return { service, repo, vehicles, trailers, drivers };
}

const carrierUser = makeAuthUser('przewoznik', { sub: 'u-carrier' });
const opiekun = makeAuthUser('opiekun', { sub: 'u-opiekun' });
const admin = makeAuthUser('admin', { sub: 'u-admin' });

async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
  const store: AuditContextStore = { actor: 'system', ipAddress: null };
  const result = await AuditContext.run(store, fn);
  return { result, store };
}

describe('uploadToVehicle', () => {
  it('a carrier upload is pending, with the uploader and NO expiry (2026-11-12)', async () => {
    const h = harness();

    const { result, store } = await audited(() =>
      h.service.uploadToVehicle(carrierUser, CARRIER, 'veh-1', { category: 'gps' }, FILE),
    );

    expect(result).toEqual({ id: 'att-v' });
    expect(h.repo.belongsToCarrier).toHaveBeenCalledWith('vehicle', 'veh-1', CARRIER);
    expect(h.vehicles.attachFile).toHaveBeenCalledWith('veh-1', 'gps', FILE, {
      status: 'pending',
      uploadedById: 'u-carrier',
    });
    expect(store.metadata).toEqual({ kind: 'vehicle', entityId: 'veh-1', category: 'gps' });
  });

  it.each([
    ['opiekun', opiekun],
    ['admin', admin],
  ])('a staff upload (%s) is approved', async (_label, user) => {
    const h = harness();

    await h.service.uploadToVehicle(user, CARRIER, 'veh-1', { category: 'agreement' }, FILE);

    expect(h.vehicles.attachFile).toHaveBeenCalledWith(
      'veh-1',
      'agreement',
      FILE,
      expect.objectContaining({ status: 'approved', uploadedById: user.sub }),
    );
  });

  it('404 when the vehicle is unknown, deleted or another carrier’s — nothing stored', async () => {
    const h = harness(false);

    await expect(
      h.service.uploadToVehicle(carrierUser, CARRIER, 'veh-x', { category: 'gps' }, FILE),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.vehicles.attachFile).not.toHaveBeenCalled();
  });

  it('400 without a file part', async () => {
    const h = harness();

    await expect(
      h.service.uploadToVehicle(carrierUser, CARRIER, 'veh-1', { category: 'gps' }, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.vehicles.attachFile).not.toHaveBeenCalled();
  });
});

describe('uploadToTrailer', () => {
  it('delegates to the trailer service with the trailer rule (cert_xl, no date since 2026-11-23)', async () => {
    const h = harness();

    const out = await h.service.uploadToTrailer(
      carrierUser,
      CARRIER,
      'tr-1',
      { category: 'cert_xl', expiresAt: null },
      FILE,
    );

    expect(out).toEqual({ id: 'att-t' });
    expect(h.repo.belongsToCarrier).toHaveBeenCalledWith('trailer', 'tr-1', CARRIER);
    expect(h.trailers.attachFile).toHaveBeenCalledWith('tr-1', 'cert_xl', FILE, {
      status: 'pending',
      uploadedById: 'u-carrier',
      expiresAt: null,
    });
  });

  it('a staff upload is approved (the trailer service then turns «nieważny» into «ważny»)', async () => {
    const h = harness();

    await h.service.uploadToTrailer(admin, CARRIER, 'tr-1', { category: 'cert_xl', expiresAt: null }, FILE);

    expect(h.trailers.attachFile).toHaveBeenCalledWith(
      'tr-1',
      'cert_xl',
      FILE,
      expect.objectContaining({ status: 'approved', expiresAt: null }),
    );
  });

  it('404 for a foreign / deleted trailer', async () => {
    const h = harness(false);
    await expect(
      h.service.uploadToTrailer(admin, CARRIER, 'tr-x', { category: 'cert_xl', expiresAt: null }, FILE),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.trailers.attachFile).not.toHaveBeenCalled();
  });

  it('a date is 422 DOCUMENT_EXPIRY_NOT_ALLOWED (the trailer rule, none) even past the schema', async () => {
    const h = harness();

    const err = await h.service
      .uploadToTrailer(carrierUser, CARRIER, 'tr-1', { category: 'cert_xl', expiresAt: '2028-01-15' }, FILE)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      extensions: { code: DOCUMENT_EXPIRY_NOT_ALLOWED, category: 'cert_xl' },
    });
    expect(h.trailers.attachFile).not.toHaveBeenCalled();
  });
});

describe('uploadToDriver', () => {
  it('delegates to the driver service with the driver rule (adr, dated)', async () => {
    const h = harness();

    const { store } = await audited(() =>
      h.service.uploadToDriver(opiekun, CARRIER, 'drv-1', { category: 'adr', expiresAt: '2029-06-30' }, FILE),
    );

    expect(h.repo.belongsToCarrier).toHaveBeenCalledWith('driver', 'drv-1', CARRIER);
    expect(h.drivers.attachFile).toHaveBeenCalledWith('drv-1', 'adr', FILE, {
      status: 'approved',
      uploadedById: 'u-opiekun',
      expiresAt: new Date('2029-06-30T00:00:00.000Z'),
    });
    expect(store.metadata).toEqual({ kind: 'driver', entityId: 'drv-1', category: 'adr' });
  });

  it('404 for a foreign / deleted driver', async () => {
    const h = harness(false);
    await expect(
      h.service.uploadToDriver(carrierUser, CARRIER, 'drv-x', { category: 'adr', expiresAt: '2029-06-30' }, FILE),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.drivers.attachFile).not.toHaveBeenCalled();
  });
});
