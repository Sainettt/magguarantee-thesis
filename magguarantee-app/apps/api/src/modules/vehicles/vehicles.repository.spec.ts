// VehiclesRepository.list — `enabledOnly`, the Kontrola denominator
// «włączone» (docs/31 §2) the service sets for the `inRoute` / `gps` /
// `agreement` drill-down: the same narrowing as the Kontrola loader
// (`ENABLED_VEHICLE_WHERE` — active vehicle of a live, aktywny carrier).

import type { PrismaService } from '../prisma/prisma.service';
import { NO_MATCH_ID } from '../../common/utils/no-match-id';
import { ENABLED_VEHICLE_WHERE } from './vehicle-enabled.where';
import { VehiclesRepository } from './vehicles.repository';

function harness() {
  const findMany = jest.fn(async (_a: unknown) => []);
  const repo = new VehiclesRepository({ tx: { vehicle: { findMany } } } as unknown as PrismaService);
  return { repo, findMany };
}

const whereOf = (findMany: jest.Mock): Record<string, unknown> =>
  (findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;

describe('VehiclesRepository.list — enabledOnly', () => {
  it('adds active = true and the live, aktywny carrier to the WHERE', async () => {
    const h = harness();
    await h.repo.list({ carrierId: 'c-1', enabledOnly: true, limit: 50 });
    expect(whereOf(h.findMany)).toEqual({
      carrierId: 'c-1',
      active: true,
      carrier: { deletedAt: null, user: { active: true } },
    });
  });

  it('keeps the opiekun carrier set next to the carrier relation filter', async () => {
    const h = harness();
    await h.repo.list({ carrierIds: ['c-1', 'c-2'], enabledOnly: true, limit: 50 });
    expect(whereOf(h.findMany)).toMatchObject({
      carrierId: { in: ['c-1', 'c-2'] },
      carrier: ENABLED_VEHICLE_WHERE.carrier,
    });
  });

  it('without it the WHERE is untouched', async () => {
    const h = harness();
    await h.repo.list({ limit: 50 });
    expect(whereOf(h.findMany)).toEqual({});
  });
});

// docs/32 (2026-11-05) — the side number is part of the vehicle's label (after
// the plate since 2026-11-19), so the `q` search box matches it as well as the
// plate.
describe('VehiclesRepository.list — q', () => {
  it('matches the plate OR the side number, case-insensitive substring', async () => {
    const h = harness();
    await h.repo.list({ q: '117', limit: 50 });
    expect(whereOf(h.findMany)).toEqual({
      OR: [
        { plateNumber: { contains: '117', mode: 'insensitive' } },
        { sideNumber: { contains: '117', mode: 'insensitive' } },
      ],
    });
  });

  it('keeps the scope filters next to the OR', async () => {
    const h = harness();
    await h.repo.list({ carrierId: 'c-1', q: 'wgm', limit: 50 });
    expect(whereOf(h.findMany)).toMatchObject({
      carrierId: 'c-1',
      OR: expect.arrayContaining([{ sideNumber: { contains: 'wgm', mode: 'insensitive' } }]),
    });
  });
});

// T3 (2026-11-13) — the dyspozytor scope is a LIST of teams; the dispatcher
// roster and the planista's team come from `team_members`.
describe('VehiclesRepository — dyspozytor team scope (T3)', () => {
  it('list: dispatchTeamIds → dispatchTeamId IN (...)', async () => {
    const h = harness();
    await h.repo.list({ dispatchTeamIds: ['t-1', 't-2'], limit: 50 });
    expect(whereOf(h.findMany)).toEqual({ dispatchTeamId: { in: ['t-1', 't-2'] } });
  });

  it('list: [] → the impossible id (0 rows), never "no filter"', async () => {
    const h = harness();
    await h.repo.list({ dispatchTeamIds: [], limit: 50 });
    expect(whereOf(h.findMany)).toEqual({ dispatchTeamId: NO_MATCH_ID });
  });

  it('list: the scope wins over a single dispatchTeamId; that one alone still works (admin filter)', async () => {
    const both = harness();
    await both.repo.list({ dispatchTeamIds: ['t-1'], dispatchTeamId: 't-9', limit: 50 });
    expect(whereOf(both.findMany)).toEqual({ dispatchTeamId: { in: ['t-1'] } });
    const single = harness();
    await single.repo.list({ dispatchTeamId: 't-9', limit: 50 });
    expect(whereOf(single.findMany)).toEqual({ dispatchTeamId: 't-9' });
  });

  it('listActiveForBoard: the same IN / impossible-id mapping', async () => {
    const h = harness();
    await h.repo.listActiveForBoard({ dispatchTeamIds: ['t-1', 't-2'] });
    await h.repo.listActiveForBoard({ dispatchTeamIds: [] });
    expect(whereOf(h.findMany)).toEqual({ active: true, dispatchTeamId: { in: ['t-1', 't-2'] } });
    expect((h.findMany.mock.calls[1]![0] as { where: unknown }).where).toEqual({
      active: true,
      dispatchTeamId: NO_MATCH_ID,
    });
  });
});

describe('VehiclesRepository — team rosters in the vehicle row (T3)', () => {
  const NOW = new Date('2026-11-13T10:00:00.000Z');
  const raw = {
    id: 'v-1',
    carrierId: 'c-1',
    plateNumber: 'WA1',
    active: true,
    notes: null,
    certificateL: true,
    euro: 'VI',
    fuelCard: false,
    fuelCardNumber: null,
    fuelCardExpiry: null,
    fuelCardPin: null,
    type: 'STD',
    gb: true,
    it: true,
    fr: null,
    agreement: null,
    rateDe: null,
    rateUe: null,
    rateExport: null,
    rateImport: null,
    ratesPlusTolls: false,
    wasteAllowed: false,
    wasteCountries: [],
    adr: false,
    adrClasses: [],
    gpsDevice: null,
    sideNumber: null,
    lastDroveAt: null,
    plannerId: 'u-pl',
    planner: {
      id: 'u-pl',
      login: 'pl',
      name: 'Pl',
      teamMemberships: [{ team: { id: 't-9', name: '9.9.9', active: false } }],
    },
    dispatchTeamId: 't-1',
    dispatchTeam: {
      id: 't-1',
      name: '1.2.3',
      active: true,
      members: [
        { user: { id: 'd-2', name: 'Zofia', login: 'zofia' } },
        { user: { id: 'd-1', name: null, login: 'adam' } },
      ],
    },
    carrier: { id: 'c-1', user: { login: 'pwz', name: 'Pwz' }, opiekun: null },
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };

  function findHarness(row: unknown) {
    const findFirst = jest.fn(async (_a: unknown) => row);
    const repo = new VehiclesRepository({ tx: { vehicle: { findFirst } } } as unknown as PrismaService);
    return { repo, findFirst };
  }

  it('reads the dispatchers through team_members and the planista team through his membership', async () => {
    const h = findHarness(raw);
    const out = await h.repo.findById('v-1');
    const include = (h.findFirst.mock.calls[0]![0] as { include: Record<string, { select: Record<string, unknown> }> })
      .include;
    expect(include.dispatchTeam!.select).toHaveProperty('members');
    expect(include.dispatchTeam!.select).not.toHaveProperty('dispatchers');
    expect(include.planner!.select).toHaveProperty('teamMemberships');
    expect(out?.dispatchTeam?.dispatchers).toEqual([
      { id: 'd-1', name: null, login: 'adam' },
      { id: 'd-2', name: 'Zofia', login: 'zofia' },
    ]);
    expect(out?.planner).toEqual({
      id: 'u-pl',
      login: 'pl',
      name: 'Pl',
      team: { id: 't-9', name: '9.9.9', active: false },
    });
  });

  it('a planista in no team → planner.team null; no planista → planner null', async () => {
    const noTeam = await findHarness({ ...raw, planner: { ...raw.planner, teamMemberships: [] } }).repo.findById('v-1');
    expect(noTeam?.planner?.team).toBeNull();
    const none = await findHarness({ ...raw, plannerId: null, planner: null }).repo.findById('v-1');
    expect(none?.planner).toBeNull();
  });
});
