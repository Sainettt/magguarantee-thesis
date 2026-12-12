// DocumentExpiryAlertRepository (docs/30 stage 5) — the cron reads the SAME
// file predicates as `GET /alerts`: the exported `*AlertFilesWhere` builders,
// unscoped. Prisma is a recording fake; the behaviour of the predicates over
// data is covered by the service spec (in-memory interpreter).

import {
  AlertsRepository,
  carrierAlertFilesWhere,
  driverAlertFilesWhere,
  trailerAlertFilesWhere,
  vehicleAlertFilesWhere,
} from '../alerts/alerts.repository';
import type { PrismaService } from '../prisma/prisma.service';
import { DocumentExpiryAlertRepository } from './document-expiry-alert.repository';

const CUTOFF = new Date(Date.UTC(2026, 10, 11));
const CARRIER = {
  id: 'car-1',
  userId: 'usr-1',
  opiekunId: 'op-1',
  company: 'Trans-Pol Sp. z o.o.',
  user: { name: null, login: 'transpol' },
};
const FILE = {
  id: 'att-1',
  category: 'insurance',
  status: 'approved',
  expiresAt: new Date(Date.UTC(2026, 10, 7)),
  createdAt: new Date('2026-10-01T10:00:00Z'),
  deletedAt: null,
  fileName: 'ocp.pdf',
  expiryNoticeStage: 'upcoming',
  expiryNoticeFor: new Date(Date.UTC(2026, 10, 7)),
};

type Delegate = { findMany: jest.Mock; updateMany: jest.Mock };

function delegate(rows: unknown[] = []): Delegate {
  return {
    findMany: jest.fn(async () => rows),
    updateMany: jest.fn(async () => ({ count: 1 })),
  };
}

function harness() {
  const client = {
    carrierAttachment: delegate([{ ...FILE, carrierId: 'car-1', carrier: CARRIER }]),
    vehicleAttachment: delegate([
      { ...FILE, id: 'att-v', category: 'gps', vehicleId: 'veh-1', vehicle: { plateNumber: 'WX 11113', sideNumber: '117', carrier: CARRIER } },
    ]),
    trailerAttachment: delegate([
      { ...FILE, id: 'att-t', category: 'cert_xl', trailerId: 'tr-1', trailer: { plateNumber: 'WX 2222A', carrier: CARRIER } },
    ]),
    driverAttachment: delegate([
      {
        ...FILE,
        id: 'att-d',
        category: 'adr',
        driverId: 'drv-1',
        driver: { firstName: 'Jan', lastName: 'Kowalski', carrier: CARRIER },
      },
    ]),
    carrier: {
      findMany: jest.fn(async () => [
        {
          id: 'car-1',
          user: {
            id: 'usr-1',
            email: 'biuro@transpol.pl',
            role: 'przewoznik',
            lider: false,
            extraPermissions: ['carrier_documents.read'],
            deniedPermissions: [],
          },
        },
      ]),
    },
    user: {
      findMany: jest.fn(async () => [{ id: 'op-1', email: 'anna@example.com', name: null, login: 'anna' }]),
    },
  };
  const prisma = { client } as unknown as PrismaService;
  return { repo: new DocumentExpiryAlertRepository(prisma), alerts: new AlertsRepository(prisma), client };
}

function argsOf(m: jest.Mock, i = 0): Record<string, unknown> {
  return (m.mock.calls[i] as unknown as [Record<string, unknown>])[0];
}

describe('findDatedFiles — the predicates of GET /alerts', () => {
  it('queries each table with the shared builder, unscoped', async () => {
    const h = harness();

    await h.repo.findDatedFiles(CUTOFF);

    expect(argsOf(h.client.carrierAttachment.findMany).where).toEqual(carrierAlertFilesWhere(CUTOFF));
    expect(argsOf(h.client.vehicleAttachment.findMany).where).toEqual(vehicleAlertFilesWhere(CUTOFF));
    expect(argsOf(h.client.trailerAttachment.findMany).where).toEqual(trailerAlertFilesWhere(CUTOFF));
    expect(argsOf(h.client.driverAttachment.findMany).where).toEqual(driverAlertFilesWhere(CUTOFF));
  });

  it('is the very same where as AlertsRepository (minus the opiekun scope)', async () => {
    const h = harness();

    await h.repo.findDatedFiles(CUTOFF);
    await h.alerts.carrierFiles(CUTOFF, {});
    await h.alerts.vehicleFiles(CUTOFF, {});
    await h.alerts.trailerFiles(CUTOFF, {});
    await h.alerts.driverFiles(CUTOFF, {});

    for (const d of [
      h.client.carrierAttachment,
      h.client.vehicleAttachment,
      h.client.trailerAttachment,
      h.client.driverAttachment,
    ]) {
      expect(argsOf(d.findMany, 0).where).toEqual(argsOf(d.findMany, 1).where);
    }
  });

  it('the shared predicates: approved, live, dated, dated category; kabotaż by flag; active login / entity; candidate ≤ cutoff', () => {
    const carrierCategory = { in: ['insurance', 'license', 'kreptd', 'cabotage_de_insurance', 'other'] };
    const candidate = (category: { in: string[] }) => ({
      status: 'approved',
      deletedAt: null,
      expiresAt: { not: null, lte: CUTOFF },
      category,
    });
    expect(carrierAlertFilesWhere(CUTOFF)).toEqual({
      status: 'approved',
      deletedAt: null,
      expiresAt: { not: null },
      category: carrierCategory,
      OR: [{ category: { not: 'cabotage_de_insurance' } }, { carrier: { cabotageDe: true } }],
      carrier: { deletedAt: null, user: { active: true }, attachments: { some: candidate(carrierCategory) } },
    });
    // No vehicle category is dated since 2026-11-12 → `IN ()` matches nothing.
    expect(vehicleAlertFilesWhere(CUTOFF)).toEqual({
      status: 'approved',
      deletedAt: null,
      expiresAt: { not: null },
      category: { in: [] },
      vehicle: {
        active: true,
        deletedAt: null,
        carrier: { deletedAt: null },
        attachments: { some: candidate({ in: [] }) },
      },
    });
    // No trailer category is dated since 2026-11-23 (certyfikat XL) → `IN ()`.
    expect(trailerAlertFilesWhere(CUTOFF, { opiekunId: 'op-9' })).toMatchObject({
      category: { in: [] },
      trailer: { active: true, deletedAt: null, carrier: { deletedAt: null, opiekunId: 'op-9' } },
    });
    expect(driverAlertFilesWhere(CUTOFF)).toMatchObject({
      category: { in: ['adr'] },
      driver: { active: true, deletedAt: null, carrier: { deletedAt: null } },
    });
  });

  it('selects the dedup stamp and the vehicle side number (docs/32)', async () => {
    const h = harness();

    await h.repo.findDatedFiles(CUTOFF);

    const select = argsOf(h.client.vehicleAttachment.findMany).select as Record<string, unknown>;
    expect(select).toMatchObject({ expiryNoticeStage: true, expiryNoticeFor: true, fileName: true });
    expect(select).toMatchObject({ vehicle: { select: { plateNumber: true, sideNumber: true } } });
    // Trailers have no side number.
    const trailerSelect = argsOf(h.client.trailerAttachment.findMany).select as Record<string, unknown>;
    expect(JSON.stringify(trailerSelect)).not.toContain('sideNumber');
  });

  it('maps rows of the four tables with entity labels and the carrier refs', async () => {
    const h = harness();

    const rows = await h.repo.findDatedFiles(CUTOFF);

    expect(
      rows.map((r) => [r.kind, r.attachmentId, r.entityId, r.entityLabel, r.entitySideNumber]),
    ).toEqual([
      ['carrier', 'att-1', 'car-1', 'Trans-Pol Sp. z o.o.', null],
      ['vehicle', 'att-v', 'veh-1', 'WX 11113', '117'],
      ['trailer', 'att-t', 'tr-1', 'WX 2222A', null],
      ['driver', 'att-d', 'drv-1', 'Jan Kowalski', null],
    ]);
    expect(rows[0]).toMatchObject({
      notice: { stage: 'upcoming', for: FILE.expiryNoticeFor },
      carrier: { id: 'car-1', name: 'Trans-Pol Sp. z o.o.', userId: 'usr-1', opiekunId: 'op-1' },
    });
  });
});

describe('stamps', () => {
  it('stampNotice writes stage + date by id on the table of the kind', async () => {
    const h = harness();
    const forDate = new Date(Date.UTC(2026, 10, 7));

    await h.repo.stampNotice('trailer', 'att-t', { stage: 'warning', for: forDate });

    expect(argsOf(h.client.trailerAttachment.updateMany)).toEqual({
      where: { id: 'att-t' },
      data: { expiryNoticeStage: 'warning', expiryNoticeFor: forDate },
    });
    expect(h.client.carrierAttachment.updateMany).not.toHaveBeenCalled();
  });

  it('restoreNoticeIfUnchanged is a compare-and-restore on the claimed values', async () => {
    const h = harness();
    const forDate = new Date(Date.UTC(2026, 10, 7));
    h.client.driverAttachment.updateMany.mockResolvedValueOnce({ count: 0 });

    const changed = await h.repo.restoreNoticeIfUnchanged(
      'driver',
      'att-d',
      { stage: 'critical', for: forDate },
      { stage: null, for: null },
    );

    expect(changed).toBe(false);
    expect(argsOf(h.client.driverAttachment.updateMany)).toEqual({
      where: { id: 'att-d', expiryNoticeStage: 'critical', expiryNoticeFor: forDate },
      data: { expiryNoticeStage: null, expiryNoticeFor: null },
    });
  });
});

describe('recipients', () => {
  it('carrier mailboxes come from the login user, with the permission inputs', async () => {
    const h = harness();

    const map = await h.repo.findCarrierMailboxes(['car-1']);

    expect(argsOf(h.client.carrier.findMany).where).toEqual({ id: { in: ['car-1'] } });
    expect(map.get('car-1')).toEqual({
      userId: 'usr-1',
      email: 'biuro@transpol.pl',
      role: 'przewoznik',
      lider: false,
      extraPermissions: ['carrier_documents.read'],
      deniedPermissions: [],
    });
  });

  it('opiekun mailboxes: active and not deleted only; name falls back to the login', async () => {
    const h = harness();

    const map = await h.repo.findOpiekunMailboxes(['op-1']);

    expect(argsOf(h.client.user.findMany).where).toEqual({
      id: { in: ['op-1'] },
      active: true,
      deletedAt: null,
    });
    expect(map.get('op-1')).toEqual({ email: 'anna@example.com', name: 'anna' });
  });

  it('no ids → no query', async () => {
    const h = harness();

    expect((await h.repo.findCarrierMailboxes([])).size).toBe(0);
    expect((await h.repo.findOpiekunMailboxes([])).size).toBe(0);
    expect(h.client.carrier.findMany).not.toHaveBeenCalled();
    expect(h.client.user.findMany).not.toHaveBeenCalled();
  });
});
