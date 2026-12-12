import { ForbiddenException } from '@nestjs/common';

import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { PrismaService } from '../prisma/prisma.service';
import { AlertsService } from './alerts.service';
import {
  AlertsRepository,
  type AlertFileRow,
  type AlertScope,
  type AlertSourceRow,
} from './alerts.repository';
import { makeAuthUser } from '../../common/testing/make-auth-user';

// Fixed "now" so day-diffs are deterministic (Europe/Warsaw, summer = UTC+2).
const NOW = new Date('2026-08-03T09:00:00Z'); // Warsaw calendar day = 2026-08-03

/** Build a date-only (UTC-midnight) value N calendar days from NOW's day.
 *  `Date.UTC` normalizes month/day overflow + underflow, so negative offsets
 *  and month crossings are safe. */
function dateOffset(days: number): Date {
  return new Date(Date.UTC(2026, 7, 3 + days)); // month 7 = August
}

function makeAuth(role: AuthUser['role'], sub = 'u-1'): AuthUser {
  return makeAuthUser(role, {
    sub,
    login: `${role}1`,
    email: `${role}@example.com`,
    name: role,
    mustChangePassword: false,
  });
}

type FileSourceName = 'carrierFiles' | 'vehicleFiles' | 'trailerFiles' | 'driverFiles';
type FieldSourceName = 'vehicleFuelCard' | 'driverLicense';

/**
 * Fake repository. Records the scope it was called with (to assert opiekun
 * scoping) and returns configured rows per source method.
 */
function makeRepo(
  rows: Partial<Record<FileSourceName, AlertFileRow[]>> &
    Partial<Record<FieldSourceName, AlertSourceRow[]>>,
): { repo: AlertsRepository; scopes: AlertScope[] } {
  const scopes: AlertScope[] = [];
  const source =
    <T>(list: T[] | undefined) =>
    (_c: Date, s: AlertScope): Promise<T[]> => {
      scopes.push(s);
      return Promise.resolve(list ?? []);
    };
  const repo = {
    carrierFiles: source(rows.carrierFiles),
    vehicleFiles: source(rows.vehicleFiles),
    trailerFiles: source(rows.trailerFiles),
    driverFiles: source(rows.driverFiles),
    vehicleFuelCard: source(rows.vehicleFuelCard),
    driverLicense: source(rows.driverLicense),
  } as unknown as AlertsRepository;
  return { repo, scopes };
}

function fieldRow(
  entityId: string,
  label: string,
  offsetDays: number,
  sideNumber: string | null = null,
): AlertSourceRow {
  return {
    entityId,
    entityLabel: label,
    entitySideNumber: sideNumber,
    expiry: dateOffset(offsetDays),
    carrierId: `c-${entityId}`,
    carrierName: 'Firma X',
  };
}

function fileRow(
  attachmentId: string,
  entityId: string,
  category: string,
  offsetDays: number,
  label = entityId,
  sideNumber: string | null = null,
): AlertFileRow {
  return {
    attachmentId,
    entityId,
    category,
    status: 'approved',
    expiresAt: dateOffset(offsetDays),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    entityLabel: label,
    entitySideNumber: sideNumber,
    carrierId: `c-${entityId}`,
    carrierName: 'Firma X',
  };
}

function allItems(res: Awaited<ReturnType<AlertsService['list']>>) {
  return res.groups.flatMap((g) => g.items);
}

describe('AlertsService', () => {
  it('classifies each severity bucket from days-to-expiry (7 / 3 / 0 + expired)', async () => {
    const { repo } = makeRepo({
      carrierFiles: [
        fileRow('f1', 'c1', 'insurance', -2, 'expired'),
        fileRow('f2', 'c2', 'insurance', 0, 'today'),
        fileRow('f3', 'c3', 'insurance', 2, 'warn'),
        fileRow('f4', 'c4', 'insurance', 7, 'soon'),
      ],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);

    expect(Object.fromEntries(allItems(res).map((i) => [i.entityLabel, i.severity]))).toEqual({
      expired: 'expired',
      today: 'critical',
      warn: 'warning',
      soon: 'upcoming',
    });
    expect(res.meta.totals).toEqual({
      expired: 1,
      critical: 1,
      warning: 1,
      upcoming: 1,
      total: 4,
    });
    expect(res.meta.warnDays).toBe(7);
  });

  it('only the EFFECTIVE file signals — an old expired OCP next to a newer valid one is silent', async () => {
    const { repo } = makeRepo({
      carrierFiles: [
        fileRow('old', 'c1', 'insurance', -30),
        fileRow('new', 'c1', 'insurance', 300),
      ],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(allItems(res)).toEqual([]);
  });

  it('the effective file inside the window alerts with its attachmentId; categories are independent', async () => {
    const { repo } = makeRepo({
      carrierFiles: [
        fileRow('ocp-old', 'c1', 'insurance', -40),
        fileRow('ocp-new', 'c1', 'insurance', 3),
        fileRow('lic', 'c1', 'license', -1),
      ],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    const items = allItems(res);
    expect(items.map((i) => [i.docType, i.attachmentId, i.severity])).toEqual([
      ['carrier.license', 'lic', 'expired'],
      ['carrier.insurance', 'ocp-new', 'warning'],
    ]);
    expect(items[0]?.id).toBe('carrier.license:c1');
  });

  it('kind-qualified docTypes for every dated attachment category', async () => {
    const { repo } = makeRepo({
      carrierFiles: [fileRow('k', 'c1', 'cabotage_de_insurance', 1)],
      driverFiles: [fileRow('d', 'd1', 'adr', 5)],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(res.groups.map((g) => g.category)).toEqual(['carrier', 'driver']);
    expect(allItems(res).map((i) => [i.docType, i.entityKind])).toEqual([
      ['carrier.cabotage_de_insurance', 'carrier'],
      ['driver.adr', 'driver'],
    ]);
  });

  // 2026-11-23 — certyfikat XL has no expiry (`DOCUMENT_EXPIRY_RULE.trailer` =
  // `none`); its validity is `Trailer.certXlValid`, which never alerts. A row
  // still holding an (old, pre-migration) date never alerts either.
  it('certyfikat XL never alerts, even with a stale date in the row — no trailer group', async () => {
    const { repo } = makeRepo({
      trailerFiles: [fileRow('x-exp', 't1', 'cert_xl', -3, 'WX 1A'), fileRow('x-soon', 't2', 'cert_xl', 4, 'WX 2A')],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(res.groups).toEqual([]);
    expect(res.meta.totals.total).toBe(0);
  });

  // 2026-11-12 — umowa GPS / porozumienie have no expiry
  // (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`). The filter is the RULE, not only
  // the date: a row that still holds an (old, pre-migration) date never alerts.
  it('vehicle documents never alert, even with a stale date in the row — the rule filters, not the column', async () => {
    const { repo } = makeRepo({
      vehicleFiles: [
        fileRow('g-exp', 'v1', 'gps', -3, 'WX 1'),
        fileRow('a-today', 'v2', 'agreement', 0, 'WX 2'),
        fileRow('a-soon', 'v3', 'agreement', 5, 'WX 3'),
      ],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(res.groups).toEqual([]);
    expect(res.meta.totals.total).toBe(0);
  });

  it('a vehicle keeps only its fuel-card alert (an entity field, untouched)', async () => {
    const { repo } = makeRepo({
      vehicleFiles: [fileRow('g', 'v1', 'gps', 1, 'WX 1')],
      vehicleFuelCard: [fieldRow('v1', 'WX 1', 1, '117')],
    });
    const res = await new AlertsService(repo).list(makeAuth('opiekun', 'op-1'), NOW);
    expect(allItems(res).map((i) => [i.docType, i.entityId, i.attachmentId])).toEqual([
      ['vehicle_fuel_card', 'v1', null],
    ]);
  });

  it('other none-rule categories (CEIDG / KRS) never alert either', async () => {
    const { repo } = makeRepo({
      carrierFiles: [fileRow('ceidg', 'c1', 'ceidg', -1), fileRow('krs', 'c2', 'krs', 0)],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(allItems(res)).toEqual([]);
  });

  it('the entity-field sources keep their docTypes and carry attachmentId: null', async () => {
    const { repo } = makeRepo({
      vehicleFuelCard: [fieldRow('v1', 'DW1', 2)],
      driverLicense: [fieldRow('d1', 'Jan Kowalski', 0)],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    const items = allItems(res);
    expect(items.map((i) => [i.id, i.attachmentId])).toEqual([
      ['vehicle_fuel_card:v1', null],
      ['driver_license:d1', null],
    ]);
  });

  it('vehicle alerts carry the side number beside the plate; other kinds carry null (docs/32)', async () => {
    const { repo } = makeRepo({
      vehicleFuelCard: [fieldRow('v1', 'WGM1234', 2, '117'), fieldRow('v2', 'WX 2222', 3, '42')],
      driverFiles: [fileRow('a', 'd2', 'adr', 4, 'Anna Nowak')],
      driverLicense: [fieldRow('d1', 'Jan Kowalski', 0)],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(
      allItems(res).map((i) => [i.entityKind, i.entityLabel, i.entitySideNumber]),
    ).toEqual([
      ['vehicle', 'WGM1234', '117'],
      ['vehicle', 'WX 2222', '42'],
      ['driver', 'Jan Kowalski', null],
      ['driver', 'Anna Nowak', null],
    ]);
  });

  it('vehicles tied on urgency stay sorted by PLATE, not by side number (docs/32 R5)', async () => {
    const { repo } = makeRepo({
      vehicleFuelCard: [fieldRow('v-b', 'BBB 2', 2, '1'), fieldRow('v-a', 'AAA 1', 2, '9')],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(allItems(res).map((i) => i.entityLabel)).toEqual(['AAA 1', 'BBB 2']);
  });

  it('groups by category and sorts most-urgent first', async () => {
    const { repo } = makeRepo({
      carrierFiles: [
        fileRow('ins', 'c1', 'insurance', 6, 'OCP soon'),
        fileRow('lic', 'c2', 'license', -5, 'Licencja expired'),
      ],
      vehicleFuelCard: [fieldRow('veh', 'DW1234', 1)],
      driverLicense: [fieldRow('drv', 'Jan Kowalski', 0)],
    });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);

    const carrier = res.groups.find((g) => g.category === 'carrier');
    expect(carrier?.total).toBe(2);
    expect(carrier?.items[0]?.entityLabel).toBe('Licencja expired');
    expect(carrier?.items[1]?.entityLabel).toBe('OCP soon');
    expect(res.groups.map((g) => g.category)).toEqual(['carrier', 'vehicle', 'driver']);
  });

  it('drops empty categories from the response', async () => {
    const { repo } = makeRepo({ driverLicense: [fieldRow('drv', 'Kierowca', 3)] });
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(res.groups.map((g) => g.category)).toEqual(['driver']);
  });

  it('scopes opiekun to their own id, admin to none — on every source', async () => {
    const opiekun = makeRepo({});
    await new AlertsService(opiekun.repo).list(makeAuth('opiekun', 'op-7'), NOW);
    expect(opiekun.scopes).toHaveLength(6);
    expect(opiekun.scopes.every((s) => s.opiekunId === 'op-7')).toBe(true);

    const admin = makeRepo({});
    await new AlertsService(admin.repo).list(makeAuth('admin'), NOW);
    expect(admin.scopes.every((s) => s.opiekunId === undefined)).toBe(true);
  });

  it.each(['pracownik', 'planista', 'dyspozytor', 'przewoznik', 'eksport', 'weryfikator'] as const)(
    'rejects role %s with 403',
    async (role) => {
      const { repo } = makeRepo({});
      await expect(
        new AlertsService(repo).list(makeAuth(role), NOW),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it('returns an empty, well-formed response when nothing expires', async () => {
    const { repo } = makeRepo({});
    const res = await new AlertsService(repo).list(makeAuth('admin'), NOW);
    expect(res.groups).toEqual([]);
    expect(res.meta.totals.total).toBe(0);
  });
});

// ── The SQL-side filters of the four attachment sources (docs/30 §3 rows 3, 12) ──
describe('AlertsRepository — attachment sources', () => {
  function capture() {
    const calls: Record<string, { where: Record<string, unknown> }> = {};
    const model = (name: string) => ({
      findMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
        calls[name] = args;
        return [];
      }),
    });
    const prisma = {
      client: {
        carrierAttachment: model('carrier'),
        vehicleAttachment: model('vehicle'),
        trailerAttachment: model('trailer'),
        driverAttachment: model('driver'),
      },
    } as unknown as PrismaService;
    return { repo: new AlertsRepository(prisma), calls };
  }

  const CUTOFF = dateOffset(7);

  it('every source takes only approved, live, dated files of a dated category, of entities with a candidate ≤ cutoff', async () => {
    const { repo, calls } = capture();
    await repo.carrierFiles(CUTOFF, {});
    await repo.vehicleFiles(CUTOFF, { opiekunId: 'op-1' });
    await repo.trailerFiles(CUTOFF, {});
    await repo.driverFiles(CUTOFF, {});

    // The dated categories per kind — the rule table (rule ≠ none), not the column.
    const dated: Record<string, string[]> = {
      carrier: ['insurance', 'license', 'kreptd', 'cabotage_de_insurance', 'other'],
      vehicle: [],
      trailer: [],
      driver: ['adr'],
    };
    for (const name of ['carrier', 'vehicle', 'trailer', 'driver']) {
      const where = calls[name]!.where;
      const category = { in: dated[name] };
      // pending / rejected / soft-deleted / undated / none-rule files never reach the service.
      expect(where).toMatchObject({ status: 'approved', deletedAt: null, expiresAt: { not: null }, category });
      const parent = where[name] as { attachments: { some: unknown } };
      expect(parent.attachments.some).toEqual({
        status: 'approved',
        deletedAt: null,
        expiresAt: { not: null, lte: CUTOFF },
        category,
      });
    }
    expect(calls.vehicle!.where).toMatchObject({
      vehicle: { active: true, deletedAt: null, carrier: { deletedAt: null, opiekunId: 'op-1' } },
    });
  });

  it('umowa GPS / porozumienie (no expiry since 2026-11-12): the vehicle source asks for `category IN ()` — nothing, whatever the dates', async () => {
    const { repo, calls } = capture();
    await repo.vehicleFiles(CUTOFF, {});
    const where = calls.vehicle!.where as { category: { in: string[] }; vehicle: { attachments: { some: { category: unknown } } } };
    expect(where.category).toEqual({ in: [] });
    expect(where.vehicle.attachments.some.category).toEqual({ in: [] });
  });

  it('certyfikat XL (no expiry since 2026-11-23): the trailer source asks for `category IN ()` — nothing, whatever the dates', async () => {
    const { repo, calls } = capture();
    await repo.trailerFiles(CUTOFF, {});
    const where = calls.trailer!.where as { category: { in: string[] }; trailer: { attachments: { some: { category: unknown } } } };
    expect(where.category).toEqual({ in: [] });
    expect(where.trailer.attachments.some.category).toEqual({ in: [] });
  });

  it('carrier kabotaż DE insurance only while Carrier.cabotageDe, and only for an active carrier login', async () => {
    const { repo, calls } = capture();
    await repo.carrierFiles(CUTOFF, { opiekunId: 'op-9' });
    const where = calls.carrier!.where;
    expect(where.OR).toEqual([
      { category: { not: 'cabotage_de_insurance' } },
      { carrier: { cabotageDe: true } },
    ]);
    expect(where.carrier).toMatchObject({
      deletedAt: null,
      user: { active: true },
      opiekunId: 'op-9',
    });
  });
});
