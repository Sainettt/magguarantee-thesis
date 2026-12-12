// The four create routes in «Tryb uzupełniania danych» (docs/37 §4.3): the
// controller takes ONE snapshot of the mode per request, BEFORE parsing — on →
// the relaxed body and `createInFillMode`; off → the strict body and `create`,
// exactly as before. The client never sends the mode. Services are mocked —
// their fill-mode behaviour lives in the four service specs.

import { BadRequestException } from '@nestjs/common';

import { fakeDataFillMode } from '../../common/testing/fake-data-fill-mode';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type { CarrierDocumentsService } from '../carriers/carrier-documents.service';
import { CarriersController } from '../carriers/carriers.controller';
import type { CarriersService } from '../carriers/carriers.service';
import { DriversController } from '../drivers/drivers.controller';
import type { DriversService } from '../drivers/drivers.service';
import { TrailersController } from '../trailers/trailers.controller';
import type { TrailersService } from '../trailers/trailers.service';
import type { VehicleDailyKmService } from '../vehicles/vehicle-daily-km.service';
import { VehiclesController } from '../vehicles/vehicles.controller';
import type { VehiclesService } from '../vehicles/vehicles.service';

const UUID = '11111111-1111-4111-8111-111111111111';
const OPIEKUN = makeAuthUser('opiekun', { sub: UUID });

interface Route {
  name: string;
  /** Builds the controller over a mocked service and the given mode. */
  build(active: boolean): {
    call(body: Record<string, unknown>): Promise<unknown>;
    create: jest.Mock;
    createInFillMode: jest.Mock;
    calls(): number;
  };
  /** The identity minimum as multipart text parts — valid only in the mode. */
  minimal: Record<string, string>;
  /** A strict-valid body. */
  full: Record<string, string>;
  /** A supplied value that is invalid in both modes. */
  invalid: Record<string, string>;
}

function services() {
  return {
    create: jest.fn(async () => ({ id: 'new' })),
    createInFillMode: jest.fn(async () => ({ id: 'new' })),
  };
}

const ROUTES: Route[] = [
  {
    name: 'POST /carriers',
    build(active) {
      const svc = services();
      const mode = fakeDataFillMode(active);
      const controller = new CarriersController(
        svc as unknown as CarriersService,
        {} as CarrierDocumentsService,
        mode,
      );
      return { call: (body) => controller.create(OPIEKUN, body, {}), ...svc, calls: mode.calls };
    },
    minimal: { login: 'trans-pol', name: 'Trans-Pol', opiekunId: UUID, nip: '', email: '' },
    full: {
      login: 'trans-pol',
      name: 'Trans-Pol',
      opiekunId: UUID,
      email: 'biuro@trans-pol.pl',
      nip: '5250001009',
      contactPerson: 'Jan Nowak',
      phone: '+48 600 000 000',
      ordersEmail: 'zlecenia@trans-pol.pl',
      accountEur: 'PL61109010140000071219812874',
      insuranceValue: '300000',
      companyAddress: 'ul. Prosta 1',
      registryKind: 'ceidg',
      insuranceExpiresAt: '2027-03-31',
    },
    invalid: { login: 'trans-pol', name: 'Trans-Pol', opiekunId: UUID, insuranceValue: '100000' },
  },
  {
    name: 'POST /vehicles',
    build(active) {
      const svc = services();
      const mode = fakeDataFillMode(active);
      const controller = new VehiclesController(
        svc as unknown as VehiclesService,
        {} as VehicleDailyKmService,
        mode,
      );
      return { call: (body) => controller.create(OPIEKUN, body, {}), ...svc, calls: mode.calls };
    },
    minimal: { carrierId: UUID, plateNumber: 'WX 11113', certificateL: '', gb: 'true' },
    full: {
      carrierId: UUID,
      plateNumber: 'WX 11113',
      certificateL: 'true',
      type: 'STD',
      gb: 'true',
      it: 'true',
      rateDe: '0.5',
      rateUe: '0.5',
      rateExport: '0.5',
      rateImport: '0.5',
    },
    invalid: { carrierId: UUID, plateNumber: 'WX 11113', type: 'BIG' },
  },
  {
    name: 'POST /trailers',
    build(active) {
      const svc = services();
      const mode = fakeDataFillMode(active);
      const controller = new TrailersController(svc as unknown as TrailersService, mode);
      return { call: (body) => controller.create(OPIEKUN, body, {}), ...svc, calls: mode.calls };
    },
    minimal: { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: '' },
    full: { carrierId: UUID, plateNumber: 'NA 0001', trailerTypeId: UUID, sideClearance: '2.7' },
    invalid: { carrierId: UUID, plateNumber: 'NA 0001', sideClearance: '5.5' },
  },
  {
    name: 'POST /drivers',
    build(active) {
      const svc = services();
      const mode = fakeDataFillMode(active);
      const controller = new DriversController(svc as unknown as DriversService, mode);
      return { call: (body) => controller.create(OPIEKUN, body, {}), ...svc, calls: mode.calls };
    },
    minimal: { carrierId: UUID, firstName: 'Jan', lastName: 'Kowalski', phone: '' },
    full: {
      carrierId: UUID,
      firstName: 'Jan',
      lastName: 'Kowalski',
      phone: '+48 600 000 001',
      idDocumentNumber: 'DL1',
      licenseExpiry: '2030-01-01',
      nationality: 'PL',
      languages: JSON.stringify(['PL']),
    },
    invalid: { carrierId: UUID, firstName: 'Jan', lastName: 'Kowalski', nationality: 'XX' },
  },
];

describe.each(ROUTES)('$name in the data-fill mode', (route) => {
  it('mode off: the identity minimum is refused by the strict body (400), nothing created', async () => {
    const r = route.build(false);
    await expect(r.call(route.minimal)).rejects.toBeInstanceOf(BadRequestException);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.createInFillMode).not.toHaveBeenCalled();
    expect(r.calls()).toBe(1);
  });

  it('mode off: a strict-valid body goes to the strict create', async () => {
    const r = route.build(false);
    await r.call(route.full);
    expect(r.create).toHaveBeenCalledTimes(1);
    expect(r.createInFillMode).not.toHaveBeenCalled();
    expect(r.calls()).toBe(1);
  });

  it('mode on: the identity minimum goes to createInFillMode — empty parts arrive as «not given»', async () => {
    const r = route.build(true);
    await r.call(route.minimal);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.createInFillMode).toHaveBeenCalledTimes(1);
    const dto = r.createInFillMode.mock.calls[0]![1] as Record<string, unknown>;
    for (const [key, value] of Object.entries(route.minimal)) {
      if (value === '') expect(dto[key]).toBeUndefined();
    }
    expect(r.calls()).toBe(1);
  });

  it('mode on: a strict-valid body is fine too (no mark will be written for it)', async () => {
    const r = route.build(true);
    await r.call(route.full);
    expect(r.createInFillMode).toHaveBeenCalledTimes(1);
    expect(r.create).not.toHaveBeenCalled();
  });

  it.each([false, true])('mode %s: an invalid supplied value is refused (400)', async (active) => {
    const r = route.build(active);
    await expect(r.call(route.invalid)).rejects.toBeInstanceOf(BadRequestException);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.createInFillMode).not.toHaveBeenCalled();
  });

  it('mode on: the client cannot write pendingFields (strict body)', async () => {
    const r = route.build(true);
    await expect(r.call({ ...route.minimal, pendingFields: '[]' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(r.createInFillMode).not.toHaveBeenCalled();
  });
});
