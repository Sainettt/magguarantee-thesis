// Chat ZESTAW source (docs/16 «Google Chat notifications», docs/31 stage 10):
// the GPS segment is the number of the device MOUNTED in the vehicle (registry
// «Urządzenia GPS»); the old vehicle column `gpsMobilePhone` (dropped in
// docs/31 stage 12) is never selected.

import type { PrismaService } from '../../prisma/prisma.service';
import { ChatContextBuilder } from './chat-context.builder';
import { ChatRepository } from './chat.repository';

type Vehicle = {
  plateNumber: string;
  sideNumber: string | null;
  gpsDevice: { number: string } | null;
  dispatchTeam: { members: { user: { id: string; name: string | null; login: string } }[] } | null;
};

function delegationRow(vehicle: Vehicle) {
  return {
    id: 'd-1',
    departureAt: new Date('2026-11-04T08:00:00.000Z'),
    departureCountry: 'PL',
    departurePostalCode: '00-001',
    plannedReturnAt: new Date('2026-11-10T00:00:00.000Z'),
    returnCountry: 'DE',
    returnPostalCode: '10115',
    driverNameSnapshot: 'Jan Kowalski',
    driverPhoneSnapshot: '+48700200300',
    driver: { firstName: 'Jan', lastName: 'Kowalski', phone: '+48700200300' },
    trailer: { plateNumber: 'WT67890' },
    planner: { name: 'Anna Planista' },
    vehicle,
    carrier: { opiekun: { name: 'Damian Opiekun' } },
  };
}

function harness(vehicle: Vehicle) {
  const findFirst = jest.fn(async (_args: unknown) => delegationRow(vehicle));
  const prisma = { tx: { delegation: { findFirst } } } as unknown as PrismaService;
  return { repo: new ChatRepository(prisma), findFirst };
}

const VEHICLE: Vehicle = {
  plateNumber: 'WX 11113',
  sideNumber: '7',
  gpsDevice: { number: '4412 553 101' },
  dispatchTeam: { members: [{ user: { id: 'u-b', name: 'Bartek', login: 'bartek' } }] },
};

describe('ChatRepository.findWyjazdRow — GPS device number (docs/31 stage 10)', () => {
  it('selects the mounted device, not the deprecated column', async () => {
    const h = harness(VEHICLE);
    await h.repo.findWyjazdRow('d-1');
    const args = h.findFirst.mock.calls[0]![0] as {
      select: { vehicle: { select: Record<string, unknown> } };
    };
    expect(args.select.vehicle.select.gpsDevice).toEqual({ select: { number: true } });
    expect(args.select.vehicle.select).not.toHaveProperty('gpsMobilePhone');
  });

  it('maps the device number; no device → null', async () => {
    expect((await harness(VEHICLE).repo.findWyjazdRow('d-1'))?.gpsDeviceNumber).toBe('4412 553 101');
    expect(
      (await harness({ ...VEHICLE, gpsDevice: null }).repo.findWyjazdRow('d-1'))?.gpsDeviceNumber,
    ).toBeNull();
  });

  it('the builder hands it to the ZESTAW line', async () => {
    const ctx = await new ChatContextBuilder(harness(VEHICLE).repo).build('d-1');
    expect(ctx?.gpsDeviceNumber).toBe('4412 553 101');
  });
});

describe('ChatRepository.findWyjazdRow — dispatcher names from team_members (T3, 2026-11-13)', () => {
  it('selects the dispatcher roster rows of the vehicle team, never the deprecated relation', async () => {
    const h = harness(VEHICLE);
    await h.repo.findWyjazdRow('d-1');
    const args = h.findFirst.mock.calls[0]![0] as {
      select: { vehicle: { select: { dispatchTeam: { select: Record<string, unknown> } } } };
    };
    const teamSelect = args.select.vehicle.select.dispatchTeam.select;
    expect(teamSelect).toEqual({
      members: {
        where: { kind: 'dyspozytor' },
        select: { user: { select: { id: true, name: true, login: true } } },
      },
    });
    expect(teamSelect).not.toHaveProperty('dispatchers');
  });

  it('lists every dispatcher of the team by login, blanks kept for the formatter', async () => {
    const row = await harness({
      ...VEHICLE,
      dispatchTeam: {
        members: [
          { user: { id: 'u-z', name: 'Zofia', login: 'zofia' } },
          { user: { id: 'u-a', name: null, login: 'adam' } },
          { user: { id: 'u-b', name: 'Bartek', login: 'bartek' } },
        ],
      },
    }).repo.findWyjazdRow('d-1');
    expect(row?.dyspozytorNames).toEqual([null, 'Bartek', 'Zofia']);
  });

  it('no team → no names', async () => {
    const row = await harness({ ...VEHICLE, dispatchTeam: null }).repo.findWyjazdRow('d-1');
    expect(row?.dyspozytorNames).toEqual([]);
  });
});
