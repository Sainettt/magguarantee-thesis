// Document-expiry alert cron (docs/30 stage 5; docs/16 «Document-expiry
// alert»). Modelled on the guarantee-watchdog spec: `runDaily(NOW)`, a fake
// mail service (records the batches), a fake compensation registry (captures
// the handler) and a fake ops-alert service.
//
// One difference: the repository is the REAL `DocumentExpiryAlertRepository`
// over an in-memory Prisma fake that INTERPRETS the `where` it is given. The
// file predicates are the ones `GET /alerts` uses (`*AlertFilesWhere`), so the
// exclusions below (pending / rejected / deleted files, kabotaż without the
// flag, a blocked carrier login, an inactive vehicle, a deleted carrier) are
// exercised through the shared predicates themselves, not re-stated in a fake;
// the stamp writes and the compare-and-restore run through the real queries.
//
// Every date is a UTC-midnight `@db.Date` value and every "today" is the
// Warsaw calendar day, so the suite holds under `TZ=UTC` and
// `TZ=Europe/Warsaw` alike.

import { Logger } from '@nestjs/common';

import type { DocumentAlertSeverity, DocumentKind, Role } from '@magguarantee/shared';

import type { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import type { MailCompensation } from '../mail/email-send.job';
import type {
  MailCompensationHandler,
  MailCompensationRegistry,
} from '../mail/mail-compensation.registry';
import type { DocumentExpiryMail, MailEnqueueOptions, MailService } from '../mail/mail.service';
import type { DocumentExpiryCarrierDigestProps } from '../mail/templates/document-expiry-carrier-digest';
import type { DocumentExpiryOpiekunDigestProps } from '../mail/templates/document-expiry-opiekun-digest';
import type { PrismaService } from '../prisma/prisma.service';
import { recordingLiveBus, type RecordingLiveBus } from '../live/testing/recording-live-bus';
import { DocumentExpiryAlertRepository } from './document-expiry-alert.repository';
import {
  DocumentExpiryAlertService,
  NOTICE_RELEASE_KIND,
  isExpiryNoticeDue,
} from './document-expiry-alert.service';

// Wed 2026-11-04, 07:30 Europe/Warsaw (CET = UTC+1) — the cron's own tick.
const NOW = new Date('2026-11-04T06:30:00.000Z');
const APP_URL = 'http://localhost:3000';

/** UTC midnight of the Warsaw day `n` days from 2026-11-04 (NOW's day). */
function day(n: number): Date {
  return new Date(Date.UTC(2026, 10, 4 + n));
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ── In-memory world ───────────────────────────────────────

interface UserFx {
  id: string;
  login: string;
  name: string | null;
  email: string;
  role: Role;
  lider: boolean;
  extraPermissions: string[];
  deniedPermissions: string[];
  active: boolean;
  deletedAt: Date | null;
}

interface CarrierFx {
  id: string;
  userId: string;
  opiekunId: string;
  company: string | null;
  cabotageDe: boolean;
  deletedAt: Date | null;
}

interface FleetFx {
  id: string;
  carrierId: string;
  plateNumber: string;
  sideNumber: string | null;
  firstName: string;
  lastName: string;
  active: boolean;
  deletedAt: Date | null;
}

interface FileFx {
  kind: DocumentKind;
  id: string;
  ownerId: string;
  category: string;
  status: 'pending' | 'approved' | 'rejected';
  expiresAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  fileName: string;
  expiryNoticeStage: DocumentAlertSeverity | null;
  expiryNoticeFor: Date | null;
}

interface World {
  users: UserFx[];
  carriers: CarrierFx[];
  fleet: Record<Exclude<DocumentKind, 'carrier'>, FleetFx[]>;
  files: FileFx[];
}

let seq = 0;
const nextId = (p: string): string => `${p}-${++seq}`;

function emptyWorld(): World {
  return { users: [], carriers: [], fleet: { vehicle: [], trailer: [], driver: [] }, files: [] };
}

function addOpiekun(
  w: World,
  o: Partial<UserFx> & { id: string },
): string {
  w.users.push({
    login: o.id,
    name: `Opiekun ${o.id}`,
    email: `${o.id}@example.com`,
    role: 'opiekun',
    lider: false,
    extraPermissions: [],
    deniedPermissions: [],
    active: true,
    deletedAt: null,
    ...o,
  });
  return o.id;
}

function addCarrier(
  w: World,
  c: {
    id: string;
    name?: string;
    opiekunId?: string;
    email?: string;
    loginActive?: boolean;
    cabotageDe?: boolean;
    extraPermissions?: string[];
    deletedAt?: Date | null;
  },
): string {
  const userId = `usr-${c.id}`;
  w.users.push({
    id: userId,
    login: `login-${c.id}`,
    name: c.name ?? `Firma ${c.id}`,
    email: c.email ?? `${c.id}@trans.pl`,
    role: 'przewoznik',
    lider: false,
    extraPermissions: c.extraPermissions ?? ['carrier_documents.read', 'carrier_documents.add'],
    deniedPermissions: [],
    active: c.loginActive ?? true,
    deletedAt: null,
  });
  w.carriers.push({
    id: c.id,
    userId,
    opiekunId: c.opiekunId ?? 'op-1',
    company: null,
    cabotageDe: c.cabotageDe ?? false,
    deletedAt: c.deletedAt ?? null,
  });
  return c.id;
}

function addFleet(
  w: World,
  kind: Exclude<DocumentKind, 'carrier'>,
  carrierId: string,
  e: Partial<FleetFx> = {},
): string {
  const id = e.id ?? nextId(kind);
  w.fleet[kind].push({
    id,
    carrierId,
    plateNumber: `WX ${11110 + seq}`,
    sideNumber: '777',
    firstName: 'Jan',
    lastName: 'Kowalski',
    active: true,
    deletedAt: null,
    ...e,
  });
  return id;
}

function addFile(
  w: World,
  kind: DocumentKind,
  ownerId: string,
  category: string,
  expiresInDays: number | null,
  o: Partial<Omit<FileFx, 'expiryNoticeFor'>> & { noticeFor?: number | null } = {},
): string {
  const { noticeFor, ...rest } = o;
  const id = rest.id ?? nextId(`att-${kind}`);
  w.files.push({
    kind,
    id,
    ownerId,
    category,
    status: 'approved',
    expiresAt: expiresInDays === null ? null : day(expiresInDays),
    createdAt: new Date('2026-10-01T10:00:00Z'),
    deletedAt: null,
    fileName: `${category}-${id}.pdf`,
    expiryNoticeStage: null,
    expiryNoticeFor: noticeFor === undefined || noticeFor === null ? null : day(noticeFor),
    ...rest,
  });
  return id;
}

/** The current stamp of a file, dates as ISO days. */
function stampOf(w: World, id: string): { stage: DocumentAlertSeverity | null; for: string | null } {
  const f = w.files.find((x) => x.id === id);
  if (!f) throw new Error(`no file ${id}`);
  return { stage: f.expiryNoticeStage, for: f.expiryNoticeFor ? iso(f.expiryNoticeFor) : null };
}

// ── `where` interpreter (the subset of Prisma the repositories use) ──

const OPERATORS = new Set(['not', 'lte', 'in', 'some', 'equals']);

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return (a ?? null) === (b ?? null);
}

function test(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) return same(value, cond);
  const c = cond as Record<string, unknown>;
  const keys = Object.keys(c);
  if (keys.length > 0 && keys.every((k) => OPERATORS.has(k))) {
    if ('not' in c && same(value, c.not)) return false;
    if ('equals' in c && !same(value, c.equals)) return false;
    if ('lte' in c && !(value instanceof Date && value.getTime() <= (c.lte as Date).getTime())) return false;
    if ('in' in c && !(c.in as unknown[]).some((x) => same(value, x))) return false;
    if ('some' in c && !(value as unknown[]).some((row) => matches(row, c.some))) return false;
    return true;
  }
  // A to-one relation filter.
  return value !== null && value !== undefined && matches(value, c);
}

function matches(obj: unknown, where: unknown): boolean {
  const row = obj as Record<string, unknown>;
  for (const [key, cond] of Object.entries(where as Record<string, unknown>)) {
    if (key === 'OR') {
      if (!(cond as unknown[]).some((c) => matches(row, c))) return false;
      continue;
    }
    if (!test(row[key], cond)) return false;
  }
  return true;
}

const FK: Record<DocumentKind, string> = {
  carrier: 'carrierId',
  vehicle: 'vehicleId',
  trailer: 'trailerId',
  driver: 'driverId',
};

const DELEGATE: Record<DocumentKind, string> = {
  carrier: 'carrierAttachment',
  vehicle: 'vehicleAttachment',
  trailer: 'trailerAttachment',
  driver: 'driverAttachment',
};

interface FakePrismaHooks {
  /** Throw from a stamp write (claim) when it returns true. */
  failUpdate?: (data: Record<string, unknown>) => boolean;
}

function fakePrisma(w: World, hooks: FakePrismaHooks): PrismaService {
  const user = (id: string) => w.users.find((u) => u.id === id);
  const filesOf = (kind: DocumentKind, ownerId: string) =>
    w.files.filter((f) => f.kind === kind && f.ownerId === ownerId);
  const carrierView = (id: string) => {
    const c = w.carriers.find((x) => x.id === id);
    return c ? { ...c, user: user(c.userId), attachments: filesOf('carrier', c.id) } : undefined;
  };
  const fleetView = (kind: Exclude<DocumentKind, 'carrier'>, id: string) => {
    const e = w.fleet[kind].find((x) => x.id === id);
    return e ? { ...e, carrier: carrierView(e.carrierId), attachments: filesOf(kind, e.id) } : undefined;
  };
  const fileView = (f: FileFx) => ({
    ...f,
    [FK[f.kind]]: f.ownerId,
    ...(f.kind === 'carrier'
      ? { carrier: carrierView(f.ownerId) }
      : { [f.kind]: fleetView(f.kind, f.ownerId) }),
  });

  const client: Record<string, unknown> = {
    carrier: {
      findMany: jest.fn(async ({ where }: { where: unknown }) =>
        w.carriers.map((c) => carrierView(c.id)).filter((c) => matches(c, where)),
      ),
    },
    user: {
      findMany: jest.fn(async ({ where }: { where: unknown }) => w.users.filter((u) => matches(u, where))),
    },
  };
  for (const kind of Object.keys(DELEGATE) as DocumentKind[]) {
    client[DELEGATE[kind]] = {
      findMany: jest.fn(async ({ where }: { where: unknown }) =>
        w.files.filter((f) => f.kind === kind).map(fileView).filter((v) => matches(v, where)),
      ),
      updateMany: jest.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (hooks.failUpdate?.(data)) throw new Error('db: lock timeout');
          let count = 0;
          // The soft-delete extension splices `deletedAt: null` into updateMany.
          for (const f of w.files.filter((x) => x.kind === kind && matches(x, { ...where, deletedAt: null }))) {
            Object.assign(f, data);
            count += 1;
          }
          return { count };
        },
      ),
    };
  }
  return { client } as unknown as PrismaService;
}

// ── Harness ───────────────────────────────────────────────

interface BatchCall {
  mails: DocumentExpiryMail[];
  opts: MailEnqueueOptions;
}

interface Harness {
  service: DocumentExpiryAlertService;
  world: World;
  batches: BatchCall[];
  enqueue: jest.Mock;
  handlers: Map<string, MailCompensationHandler>;
  alertSend: jest.Mock;
  prisma: PrismaService;
  live: RecordingLiveBus;
}

function makeHarness(
  world: World,
  opts: {
    enabled?: boolean;
    enqueueImpl?: (mails: DocumentExpiryMail[], o: MailEnqueueOptions) => Promise<number>;
    hooks?: FakePrismaHooks;
  } = {},
): Harness {
  const prisma = fakePrisma(world, opts.hooks ?? {});
  const repo = new DocumentExpiryAlertRepository(prisma);
  const batches: BatchCall[] = [];
  const enqueue = jest.fn(async (mails: DocumentExpiryMail[], o: MailEnqueueOptions) => {
    if (opts.enqueueImpl) return opts.enqueueImpl(mails, o);
    batches.push({ mails, opts: o });
    return mails.length;
  });
  const mail = { enqueueDocumentExpiryBatch: enqueue } as unknown as MailService;
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'DOCUMENT_EXPIRY_ALERT_ENABLED') return opts.enabled ?? true;
      if (key === 'APP_URL') return `${APP_URL}/`;
      return undefined;
    }),
  } as never;
  const handlers = new Map<string, MailCompensationHandler>();
  const compensations = {
    register: jest.fn((kind: string, handler: MailCompensationHandler) => {
      handlers.set(kind, handler);
    }),
  } as unknown as MailCompensationRegistry;
  const alertSend = jest.fn(async () => 'log-only');
  const alerts = { send: alertSend } as unknown as OpsAlertService;

  const live = recordingLiveBus();
  const service = new DocumentExpiryAlertService(repo, mail, config, compensations, alerts, live);
  service.onModuleInit();
  return { service, world, batches, enqueue, handlers, alertSend, prisma, live };
}

/** Default world: opiekun `op-1` + carrier `car-1` (holds `carrier_documents.read`). */
function baseWorld(): World {
  const w = emptyWorld();
  addOpiekun(w, { id: 'op-1', name: 'Anna Opiekun' });
  addCarrier(w, { id: 'car-1', name: 'TransLogis Sp. z o.o.' });
  return w;
}

function mailsOf<T extends DocumentExpiryMail['template']>(
  h: Harness,
  template: T,
): Extract<DocumentExpiryMail, { template: T }>[] {
  return h.batches
    .flatMap((b) => b.mails)
    .filter((m): m is Extract<DocumentExpiryMail, { template: T }> => m.template === template);
}

function carrierDigest(h: Harness, i = 0): { email: string; props: DocumentExpiryCarrierDigestProps } {
  const m = mailsOf(h, 'document-expiry-carrier-digest')[i];
  if (!m) throw new Error('no carrier digest');
  return m;
}

function opiekunDigest(h: Harness, i = 0): { email: string; props: DocumentExpiryOpiekunDigestProps } {
  const m = mailsOf(h, 'document-expiry-opiekun-digest')[i];
  if (!m) throw new Error('no opiekun digest');
  return m;
}

let warnSpy: jest.SpyInstance;
let logSpy: jest.SpyInstance;

beforeEach(() => {
  seq = 0;
  warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

function warnMessages(): string[] {
  return warnSpy.mock.calls.map((c) => (c[0] as { msg: string }).msg);
}

function summary(): Record<string, unknown> {
  const call = logSpy.mock.calls.find(
    (c) => (c[0] as { msg?: string }).msg === 'document expiry alert run complete',
  );
  if (!call) throw new Error('no summary line');
  return call[0] as Record<string, unknown>;
}

// ── Tests ─────────────────────────────────────────────────

describe('DocumentExpiryAlertService.runDaily — threshold matrix', () => {
  it.each([
    [8, null],
    [7, 'upcoming'],
    [5, 'upcoming'],
    [3, 'warning'],
    [1, 'warning'],
    [0, 'critical'],
    [-1, 'expired'],
  ] as const)('expiresAt = today + %i days → stage %s', async (offset, stage) => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', offset);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    if (stage === null) {
      expect(h.enqueue).not.toHaveBeenCalled();
      expect(stampOf(w, id)).toEqual({ stage: null, for: null });
      expect(summary()).toMatchObject({ candidates: 0, due: 0 });
      return;
    }
    expect(stampOf(w, id)).toEqual({ stage, for: iso(day(offset)) });
    const { props } = carrierDigest(h);
    expect(props.documents).toEqual([
      {
        heading: 'Ubezpieczenie/OCP',
        files: [
          { fileName: `insurance-${id}.pdf`, expiresAt: iso(day(offset)).split('-').reverse().join('.'), daysToExpiry: offset },
        ],
      },
    ]);
    expect(summary()).toMatchObject({ candidates: 1, due: 1, carriersMailed: 1, opiekunowieMailed: 1 });
  });
});

describe('Warsaw day boundaries (process TZ independent)', () => {
  it('07:30 Warsaw: a file expiring today is critical («Wygasa dziś»)', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'license', 0);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, id).stage).toBe('critical');
    expect(carrierDigest(h).props.documents[0]?.files[0]?.daysToExpiry).toBe(0);
  });

  it('00:30 Warsaw = 23:30 UTC the day before (CET): the Warsaw date is "today"', async () => {
    const w = baseWorld();
    // Warsaw 2026-11-05 00:30 — the UTC date is still 2026-11-04.
    const late = new Date('2026-11-04T23:30:00.000Z');
    const today = addFile(w, 'carrier', 'car-1', 'insurance', 1); // 2026-11-05
    const yesterday = addFile(w, 'carrier', 'car-1', 'license', 0); // 2026-11-04
    const h = makeHarness(w);

    await h.service.runDaily(late);

    expect(stampOf(w, today)).toEqual({ stage: 'critical', for: '2026-11-05' });
    expect(stampOf(w, yesterday)).toEqual({ stage: 'expired', for: '2026-11-04' });
  });

  it('CEST: 22:30 UTC = 00:30 Warsaw next day; the 7-day edge is counted from the Warsaw date', async () => {
    const w = baseWorld();
    const late = new Date('2026-06-10T22:30:00.000Z'); // Warsaw 2026-06-11 00:30
    const todayId = addFile(w, 'carrier', 'car-1', 'insurance', null, {
      expiresAt: new Date(Date.UTC(2026, 5, 11)),
    });
    // 7 Warsaw days out (8 from the UTC date) → still in the window.
    const edgeId = addFile(w, 'carrier', 'car-1', 'license', null, {
      expiresAt: new Date(Date.UTC(2026, 5, 18)),
    });
    const outId = addFile(w, 'carrier', 'car-1', 'kreptd', null, {
      expiresAt: new Date(Date.UTC(2026, 5, 19)),
    });
    const h = makeHarness(w);

    await h.service.runDaily(late);

    expect(stampOf(w, todayId)).toEqual({ stage: 'critical', for: '2026-06-11' });
    expect(stampOf(w, edgeId)).toEqual({ stage: 'upcoming', for: '2026-06-18' });
    expect(stampOf(w, outId)).toEqual({ stage: null, for: null });
  });
});

describe('scope — the predicates of GET /alerts', () => {
  it('pending, rejected and deleted files never mail', async () => {
    const w = baseWorld();
    const ids = [
      addFile(w, 'carrier', 'car-1', 'insurance', 0, { status: 'pending' }),
      addFile(w, 'carrier', 'car-1', 'license', 0, { status: 'rejected' }),
      addFile(w, 'carrier', 'car-1', 'kreptd', 0, { deletedAt: new Date('2026-10-20T10:00:00Z') }),
    ];
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    for (const id of ids) expect(stampOf(w, id)).toEqual({ stage: null, for: null });
  });

  it('only the EFFECTIVE file (latest date) of a document counts', async () => {
    const w = baseWorld();
    // OCP: an old expired file next to a newer valid one → silent.
    const oldOcp = addFile(w, 'carrier', 'car-1', 'insurance', -3);
    addFile(w, 'carrier', 'car-1', 'insurance', 30);
    // Licence: an old expired file next to a newer one due in 2 days → the newer mails.
    const oldLicence = addFile(w, 'carrier', 'car-1', 'license', -3);
    const newLicence = addFile(w, 'carrier', 'car-1', 'license', 2);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, oldOcp).stage).toBeNull();
    expect(stampOf(w, oldLicence).stage).toBeNull();
    expect(stampOf(w, newLicence)).toEqual({ stage: 'warning', for: iso(day(2)) });
    expect(carrierDigest(h).props.documents.map((d) => d.heading)).toEqual(['Licencja']);
  });

  it('kabotaż DE insurance only while Carrier.cabotageDe (row 12)', async () => {
    const w = baseWorld();
    addCarrier(w, { id: 'car-2', cabotageDe: true });
    const off = addFile(w, 'carrier', 'car-1', 'cabotage_de_insurance', 1);
    const on = addFile(w, 'carrier', 'car-2', 'cabotage_de_insurance', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, off).stage).toBeNull();
    expect(stampOf(w, on).stage).toBe('warning');
    const headings = mailsOf(h, 'document-expiry-carrier-digest').flatMap((m) =>
      m.props.documents.map((d) => d.heading),
    );
    expect(headings).toEqual(['Ubezpieczenie kabotażowe DE']);
  });

  it('company documents need an active carrier login; fleet files only a live carrier', async () => {
    const w = emptyWorld();
    addOpiekun(w, { id: 'op-1' });
    addCarrier(w, { id: 'car-1', loginActive: false });
    const company = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const drv = addFleet(w, 'driver', 'car-1');
    const adr = addFile(w, 'driver', drv, 'adr', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, company).stage).toBeNull();
    expect(stampOf(w, adr).stage).toBe('warning');
    // A blocked login is still addressed (like the watchdog / rejection mail).
    expect(carrierDigest(h).email).toBe('car-1@trans.pl');
  });

  it('inactive / deleted fleet entities and deleted carriers are skipped', async () => {
    const w = baseWorld();
    addCarrier(w, { id: 'car-dead', deletedAt: new Date('2026-10-01T00:00:00Z') });
    const inactive = addFleet(w, 'driver', 'car-1', { active: false });
    const deletedDriver = addFleet(w, 'driver', 'car-1', { deletedAt: new Date('2026-10-01T00:00:00Z') });
    const onDeadCarrier = addFleet(w, 'driver', 'car-dead');
    const ids = [
      addFile(w, 'driver', inactive, 'adr', 1),
      addFile(w, 'driver', deletedDriver, 'adr', 1),
      addFile(w, 'driver', onDeadCarrier, 'adr', 1),
      addFile(w, 'carrier', 'car-dead', 'insurance', 1),
    ];
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    for (const id of ids) expect(stampOf(w, id).stage).toBeNull();
  });

  // 2026-11-12 — umowa GPS / porozumienie have no expiry
  // (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`). The filter is the RULE, not only
  // the date: rows that still hold an (old, pre-migration) date, at any stage
  // and with any stamp, never mail and are never stamped.
  it('vehicle documents never mail and are never stamped, even with a stale date in the row', async () => {
    const w = baseWorld();
    const veh = addFleet(w, 'vehicle', 'car-1', { plateNumber: 'WX 11113', sideNumber: '117' });
    const ids = [
      addFile(w, 'vehicle', veh, 'gps', -2),
      addFile(w, 'vehicle', veh, 'agreement', 0),
      addFile(w, 'vehicle', veh, 'agreement', 5, { expiryNoticeStage: 'upcoming', noticeFor: 6 }),
    ];
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf(w, ids[0]!)).toEqual({ stage: null, for: null });
    expect(stampOf(w, ids[1]!)).toEqual({ stage: null, for: null });
    // A stamp written before the release is left as it was — nothing reads it.
    expect(stampOf(w, ids[2]!)).toEqual({ stage: 'upcoming', for: iso(day(6)) });
    expect(summary()).toMatchObject({ candidates: 0, due: 0 });
  });

  // 2026-11-23 — certyfikat XL has no expiry (`DOCUMENT_EXPIRY_RULE.trailer`
  // = `none`; validity is `Trailer.certXlValid`, never mailed). Same as the
  // vehicle documents: rows that still hold a date never mail, never stamped.
  it('certyfikat XL never mails and is never stamped, even with a stale date in the row', async () => {
    const w = baseWorld();
    const tr = addFleet(w, 'trailer', 'car-1', { plateNumber: 'WX 2222A' });
    const ids = [
      addFile(w, 'trailer', tr, 'cert_xl', -2),
      addFile(w, 'trailer', tr, 'cert_xl', 3, { expiryNoticeStage: 'upcoming', noticeFor: 6 }),
    ];
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf(w, ids[0]!)).toEqual({ stage: null, for: null });
    expect(stampOf(w, ids[1]!)).toEqual({ stage: 'upcoming', for: iso(day(6)) });
    expect(summary()).toMatchObject({ candidates: 0, due: 0 });
  });

  it('a tractor with a stale-dated umowa GPS and a trailer with a stale-dated XL next to a due driver: only the driver mails', async () => {
    const w = baseWorld();
    const veh = addFleet(w, 'vehicle', 'car-1', { plateNumber: 'WX 11113', sideNumber: '117' });
    const tr = addFleet(w, 'trailer', 'car-1', { plateNumber: 'WX 2222A' });
    const drv = addFleet(w, 'driver', 'car-1', { firstName: 'Jan', lastName: 'Kowalski' });
    const gps = addFile(w, 'vehicle', veh, 'gps', 1);
    const xl = addFile(w, 'trailer', tr, 'cert_xl', 1);
    addFile(w, 'driver', drv, 'adr', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(carrierDigest(h).props.documents.map((d) => d.heading)).toEqual([
      'Świadectwo ADR kierowcy · Jan Kowalski',
    ]);
    expect(stampOf(w, gps).stage).toBeNull();
    expect(stampOf(w, xl).stage).toBeNull();
    expect(JSON.stringify(h.batches)).not.toContain('WX 11113');
    expect(JSON.stringify(h.batches)).not.toContain('WX 2222A');
  });

  // docs/32 (2026-11-05): drivers keep their name. (The tractor branch —
  // `formatVehicleLabel` — has no dated document to show since 2026-11-12,
  // the trailer branch — plate — none since 2026-11-23.)
  it('a driver is labelled by full name — in both digests', async () => {
    const w = baseWorld();
    const drv = addFleet(w, 'driver', 'car-1', { firstName: 'Jan', lastName: 'Kowalski' });
    addFile(w, 'driver', drv, 'adr', 3);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    const expected = ['Świadectwo ADR kierowcy · Jan Kowalski'];
    expect(carrierDigest(h).props.documents.map((d) => d.heading)).toEqual(expected);
    expect(opiekunDigest(h).props.carriers[0]?.rows.map((r) => r.document)).toEqual(expected);
  });
});

describe('dedup — expiryNoticeStage / expiryNoticeFor (row 9)', () => {
  it('same stage, same date → nothing', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 3, { expiryNoticeStage: 'warning', noticeFor: 3 });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf(w, id)).toEqual({ stage: 'warning', for: iso(day(3)) });
    expect(summary()).toMatchObject({ candidates: 1, due: 0 });
  });

  it('a recorded deeper stage is never re-sent shallower', async () => {
    const w = baseWorld();
    addFile(w, 'carrier', 'car-1', 'insurance', 3, { expiryNoticeStage: 'critical', noticeFor: 3 });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('a deeper stage → mail, and the stamp advances', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 3, { expiryNoticeStage: 'upcoming', noticeFor: 3 });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, id)).toEqual({ stage: 'warning', for: iso(day(3)) });
    expect(carrierDigest(h).props.documents[0]?.files[0]?.daysToExpiry).toBe(3);
  });

  it('the date changed → the count restarts: mails at its new stage, stamps reset', async () => {
    const w = baseWorld();
    // Stamped `critical` for 2026-11-04; staff moved the date to +5 days.
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 5, { expiryNoticeStage: 'critical', noticeFor: 0 });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(stampOf(w, id)).toEqual({ stage: 'upcoming', for: iso(day(5)) });
    expect(carrierDigest(h).props.documents[0]?.files[0]?.daysToExpiry).toBe(5);
  });

  it('first seen at a deep stage → only that stage is stamped; the shallower ones never fire', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', -1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);
    expect(stampOf(w, id)).toEqual({ stage: 'expired', for: iso(day(-1)) });
    expect(h.enqueue).toHaveBeenCalledTimes(1);

    // The next morning: still `expired`, same date → nothing.
    await h.service.runDaily(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });

  it('a second run the same day mails nothing', async () => {
    const w = baseWorld();
    addFile(w, 'carrier', 'car-1', 'insurance', 7);
    addFile(w, 'carrier', 'car-1', 'license', 0);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);
    await h.service.runDaily(NOW);

    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });

  it('walks 7 → 3 → 0 → expired: one mail per stage, none in between', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 7);
    const h = makeHarness(w);
    const at = (d: number): Date => new Date(NOW.getTime() + d * 24 * 60 * 60 * 1000);

    for (let d = 0; d <= 8; d += 1) await h.service.runDaily(at(d));

    // Day 0 (7 left) upcoming, day 4 (3 left) warning, day 7 (0) critical, day 8 expired.
    expect(h.enqueue).toHaveBeenCalledTimes(4);
    expect(h.batches.map((b) => (b.opts.compensation?.payload as { files: { claimed: { stage: string } }[] }).files[0]?.claimed.stage)).toEqual([
      'upcoming',
      'warning',
      'critical',
      'expired',
    ]);
    expect(stampOf(w, id)).toEqual({ stage: 'expired', for: iso(day(7)) });
  });

  it('isExpiryNoticeDue — the rule in isolation', () => {
    const d = day(3);
    expect(isExpiryNoticeDue({ stage: null, for: null }, d, 'upcoming')).toBe(true);
    expect(isExpiryNoticeDue({ stage: 'warning', for: d }, d, 'warning')).toBe(false);
    expect(isExpiryNoticeDue({ stage: 'upcoming', for: d }, d, 'warning')).toBe(true);
    expect(isExpiryNoticeDue({ stage: 'expired', for: day(1) }, d, 'upcoming')).toBe(true);
    expect(isExpiryNoticeDue({ stage: null, for: d }, d, 'upcoming')).toBe(true);
  });
});

describe('recipients and batches', () => {
  it('one opiekun digest groups several carriers; one batch per opiekun with ONE compensation', async () => {
    const w = baseWorld();
    addOpiekun(w, { id: 'op-2', name: 'Piotr Opiekun' });
    addCarrier(w, { id: 'car-2', name: 'Alfa Trans', opiekunId: 'op-1' });
    addCarrier(w, { id: 'car-3', name: 'Beta Trans', opiekunId: 'op-2' });
    const a = addFile(w, 'carrier', 'car-1', 'insurance', 5);
    const b1 = addFile(w, 'carrier', 'car-2', 'license', 7);
    const b2 = addFile(w, 'carrier', 'car-2', 'insurance', -2);
    addFile(w, 'carrier', 'car-3', 'kreptd', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.batches).toHaveLength(2);
    const [first, second] = h.batches;
    expect(first?.mails.map((m) => `${m.template}:${m.email}`)).toEqual([
      'document-expiry-opiekun-digest:op-1@example.com',
      // Carriers by their most urgent file: car-2 (−2) before car-1 (+5).
      'document-expiry-carrier-digest:car-2@trans.pl',
      'document-expiry-carrier-digest:car-1@trans.pl',
    ]);
    expect(second?.mails.map((m) => `${m.template}:${m.email}`)).toEqual([
      'document-expiry-opiekun-digest:op-2@example.com',
      'document-expiry-carrier-digest:car-3@trans.pl',
    ]);

    const op1 = opiekunDigest(h, 0).props;
    expect(op1.opiekunName).toBe('Anna Opiekun');
    expect(op1.alertsUrl).toBe(`${APP_URL}/employee/alerts`);
    expect(op1.carriers.map((c) => c.carrierName)).toEqual(['Alfa Trans', 'TransLogis Sp. z o.o.']);
    // Most urgent first inside a group.
    expect(op1.carriers[0]?.rows.map((r) => [r.document, r.daysToExpiry])).toEqual([
      ['Ubezpieczenie/OCP', -2],
      ['Licencja', 7],
    ]);

    const files = (first?.opts.compensation?.payload as { files: { id: string }[] }).files.map((f) => f.id);
    expect(files.sort()).toEqual([a, b1, b2].sort());
    expect(summary()).toMatchObject({ due: 4, carriersMailed: 3, opiekunowieMailed: 2, skippedNoRecipient: 0 });
  });

  it('the compensation names every claimed file with its previous and its claimed values', async () => {
    const w = baseWorld();
    const fresh = addFile(w, 'carrier', 'car-1', 'insurance', 3);
    const drv = addFleet(w, 'driver', 'car-1');
    const deeper = addFile(w, 'driver', drv, 'adr', 0, { expiryNoticeStage: 'warning', noticeFor: 0 });
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    const compensation = h.batches[0]?.opts.compensation as MailCompensation;
    expect(compensation.kind).toBe(NOTICE_RELEASE_KIND);
    expect(compensation.payload).toEqual({
      files: [
        {
          kind: 'driver',
          id: deeper,
          previous: { stage: 'warning', for: iso(day(0)) },
          claimed: { stage: 'critical', for: iso(day(0)) },
        },
        {
          kind: 'carrier',
          id: fresh,
          previous: { stage: null, for: null },
          claimed: { stage: 'warning', for: iso(day(3)) },
        },
      ],
    });
  });

  it('carrier without a plausible mailbox → opiekun digest only, stamps written', async () => {
    const w = emptyWorld();
    addOpiekun(w, { id: 'op-1' });
    addCarrier(w, { id: 'car-1', email: 'brak-maila' });
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]?.mails.map((m) => m.template)).toEqual(['document-expiry-opiekun-digest']);
    expect(stampOf(w, id).stage).toBe('warning');
    expect(warnMessages()).toContain(
      'document expiry alert: carrier has no deliverable mailbox — opiekun digest only',
    );
    expect(summary()).toMatchObject({ carriersMailed: 0, opiekunowieMailed: 1 });
  });

  it('opiekun inactive → the carrier digest alone, stamps written', async () => {
    const w = emptyWorld();
    addOpiekun(w, { id: 'op-1', active: false });
    addCarrier(w, { id: 'car-1' });
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]?.mails.map((m) => m.template)).toEqual(['document-expiry-carrier-digest']);
    expect(stampOf(w, id).stage).toBe('warning');
    expect(warnMessages()).toContain(
      'document expiry alert: opiekun has no deliverable mailbox — carrier digest only',
    );
  });

  it('neither recipient → no mail, no stamp, one warn per carrier (retried next run)', async () => {
    const w = emptyWorld();
    addOpiekun(w, { id: 'op-1', deletedAt: new Date('2026-10-01T00:00:00Z') });
    addCarrier(w, { id: 'car-1', email: '' });
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf(w, id)).toEqual({ stage: null, for: null });
    const skip = warnSpy.mock.calls.find((c) =>
      (c[0] as { msg: string }).msg.includes('no deliverable recipient'),
    )?.[0] as Record<string, unknown>;
    expect(skip).toMatchObject({ carrierId: 'car-1', opiekunId: 'op-1', attachmentIds: [id] });
    expect(summary()).toMatchObject({ due: 1, skippedNoRecipient: 1, carriersMailed: 0, opiekunowieMailed: 0 });
  });

  it('the skip warn masks the addresses', async () => {
    const w = emptyWorld();
    // Both implausible (no dot in the domain) → neither recipient.
    addOpiekun(w, { id: 'op-1', email: 'anna.nowak@myfloat' });
    addCarrier(w, { id: 'car-1', email: 'jan.kowalski@firma' });
    addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain('jan.kowalski@');
    expect(logged).not.toContain('anna.nowak@');
    expect(logged).toContain('ja***@firma');
    expect(logged).toContain('an***@myfloat');
  });

  it('CTA «Otwórz dokumenty» only with an EFFECTIVE carrier_documents.read', async () => {
    const w = baseWorld();
    addCarrier(w, { id: 'car-2', extraPermissions: [] });
    addCarrier(w, { id: 'car-3', extraPermissions: ['carrier_documents.read'] });
    w.users.find((u) => u.id === 'usr-car-3')?.deniedPermissions.push('carrier_documents.read');
    addFile(w, 'carrier', 'car-1', 'insurance', 1);
    addFile(w, 'carrier', 'car-2', 'insurance', 2);
    addFile(w, 'carrier', 'car-3', 'insurance', 3);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    const urls = Object.fromEntries(
      mailsOf(h, 'document-expiry-carrier-digest').map((m) => [m.email, m.props.documentsUrl]),
    );
    expect(urls).toEqual({
      'car-1@trans.pl': `${APP_URL}/carrier/dokumenty`,
      'car-2@trans.pl': null,
      'car-3@trans.pl': null, // denial wins over the grant
    });
  });
});

describe('claim / release', () => {
  it('enqueue throws → the claimed stamps are restored to their previous values', async () => {
    const w = baseWorld();
    const fresh = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const advanced = addFile(w, 'carrier', 'car-1', 'license', 0, { expiryNoticeStage: 'warning', noticeFor: 0 });
    const h = makeHarness(w, {
      enqueueImpl: async () => {
        throw new Error('redis: connection refused');
      },
    });

    await h.service.runDaily(NOW);

    expect(stampOf(w, fresh)).toEqual({ stage: null, for: null });
    expect(stampOf(w, advanced)).toEqual({ stage: 'warning', for: iso(day(0)) });
    expect(warnMessages()).toContain(
      'document expiry alert: batch could not be dispatched — stamps restored',
    );
    expect(summary()).toMatchObject({ carriersMailed: 0, opiekunowieMailed: 0, batchesFailed: 1 });
  });

  it('a claim that throws midway → nothing enqueued, the stamps already written are restored', async () => {
    const w = baseWorld();
    const a = addFile(w, 'carrier', 'car-1', 'insurance', 1);
    const b = addFile(w, 'carrier', 'car-1', 'license', 2);
    let writes = 0;
    const h = makeHarness(w, {
      // The first claim write succeeds, the second throws; restores pass.
      hooks: { failUpdate: (data) => data.expiryNoticeStage !== null && ++writes === 2 },
    });

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    expect(stampOf(w, a)).toEqual({ stage: null, for: null });
    expect(stampOf(w, b)).toEqual({ stage: null, for: null });
  });

  it('one failing batch does not stop the next one', async () => {
    const w = baseWorld();
    addOpiekun(w, { id: 'op-2' });
    addCarrier(w, { id: 'car-2', opiekunId: 'op-2' });
    const a = addFile(w, 'carrier', 'car-1', 'insurance', 0);
    const b = addFile(w, 'carrier', 'car-2', 'insurance', 1);
    let calls = 0;
    const h = makeHarness(w, {
      enqueueImpl: async (mails) => {
        calls += 1;
        if (calls === 1) throw new Error('redis: timeout');
        return mails.length;
      },
    });

    await h.service.runDaily(NOW);

    expect(h.enqueue).toHaveBeenCalledTimes(2);
    expect(stampOf(w, a).stage).toBeNull();
    expect(stampOf(w, b).stage).toBe('warning');
    expect(summary()).toMatchObject({ batchesFailed: 1, carriersMailed: 1, opiekunowieMailed: 1 });
    // Partial failure → one ops alert, like the watchdog.
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'cron-partial:document-expiry-alert',
        severity: 'warning',
        fields: { job: 'document-expiry-alert', due: 2, batchesFailed: 1 },
      }),
    );
  });

  it('the compensation handler restores the previous values; the next run mails again', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 3, { expiryNoticeStage: 'upcoming', noticeFor: 3 });
    const h = makeHarness(w);
    await h.service.runDaily(NOW);
    expect(stampOf(w, id).stage).toBe('warning');

    const compensation = h.batches[0]?.opts.compensation as MailCompensation;
    await h.handlers.get(compensation.kind)?.(compensation.payload);

    expect(stampOf(w, id)).toEqual({ stage: 'upcoming', for: iso(day(3)) });
    await h.service.runDaily(NOW);
    expect(h.enqueue).toHaveBeenCalledTimes(2);
  });

  it('the handler restores only rows still holding the claimed values', async () => {
    const w = baseWorld();
    const kept = addFile(w, 'carrier', 'car-1', 'insurance', 3);
    const moved = addFile(w, 'carrier', 'car-1', 'license', 3);
    const h = makeHarness(w);
    await h.service.runDaily(NOW);
    const compensation = h.batches[0]?.opts.compensation as MailCompensation;

    // Before the queue gave up, a later run stamped `moved` deeper (critical).
    const later = w.files.find((f) => f.id === moved);
    if (later) later.expiryNoticeStage = 'critical';

    await h.handlers.get(NOTICE_RELEASE_KIND)?.(compensation.payload);

    expect(stampOf(w, kept)).toEqual({ stage: null, for: null });
    expect(stampOf(w, moved)).toEqual({ stage: 'critical', for: iso(day(3)) });
  });

  it('a malformed compensation payload restores nothing and does not throw', async () => {
    const w = baseWorld();
    const id = addFile(w, 'carrier', 'car-1', 'insurance', 3, { expiryNoticeStage: 'warning', noticeFor: 3 });
    const h = makeHarness(w);

    await expect(
      h.handlers.get(NOTICE_RELEASE_KIND)?.({ files: [{ kind: 'boat', id }] }),
    ).resolves.toBeUndefined();
    expect(stampOf(w, id)).toEqual({ stage: 'warning', for: iso(day(3)) });
  });
});

describe('kill-switch and guard', () => {
  it('DOCUMENT_EXPIRY_ALERT_ENABLED=false → no query, no mail', async () => {
    const w = baseWorld();
    addFile(w, 'carrier', 'car-1', 'insurance', 0);
    const h = makeHarness(w, { enabled: false });

    await h.service.runDaily(NOW);

    expect(h.enqueue).not.toHaveBeenCalled();
    const client = (h.prisma as unknown as { client: Record<string, { findMany: jest.Mock }> }).client;
    expect(client.carrierAttachment?.findMany).not.toHaveBeenCalled();
  });

  it('a crash of the file query is caught: never rejects, ops alert sent', async () => {
    const w = baseWorld();
    const h = makeHarness(w);
    const client = (h.prisma as unknown as { client: Record<string, { findMany: jest.Mock }> }).client;
    client.vehicleAttachment?.findMany.mockRejectedValueOnce(new Error('db: connection reset'));

    await expect(h.service.runDaily(NOW)).resolves.toBeUndefined();
    expect(h.alertSend).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'cron-failed:document-expiry-alert', severity: 'error' }),
    );
  });

  it('logs one summary line with the run counters', async () => {
    const w = baseWorld();
    addFile(w, 'carrier', 'car-1', 'insurance', 2);
    addFile(w, 'carrier', 'car-1', 'license', 40);
    const h = makeHarness(w);

    await h.service.runDaily(NOW);

    expect(summary()).toEqual({
      msg: 'document expiry alert run complete',
      candidates: 1,
      due: 1,
      carriersMailed: 1,
      opiekunowieMailed: 1,
      skippedNoRecipient: 0,
      batchesFailed: 0,
      durationMs: expect.any(Number),
    });
    expect(h.alertSend).not.toHaveBeenCalled();
  });
});

// docs/35 §2, decision 8 — a run that kept stamps publishes `carrier` once.
describe('live event `carrier`', () => {
  it('a dispatched batch → one event, after the enqueue', async () => {
    const w = baseWorld();
    addFile(w, 'carrier', 'car-1', 'insurance', 1);
    addFile(w, 'carrier', 'car-1', 'license', 0);
    let publishedAtEnqueue: number | null = null;
    const h = makeHarness(w, {
      enqueueImpl: async (mails) => {
        publishedAtEnqueue = h.live.published.length;
        return mails.length;
      },
    });

    await h.service.runDaily(NOW);

    expect(publishedAtEnqueue).toBe(0);
    expect(h.live.published).toEqual([{ topics: ['carrier'] }]);
  });

  it('nothing due, no recipient, a failed batch, the kill-switch, a crash → no event', async () => {
    const quietWorld = baseWorld();
    addFile(quietWorld, 'carrier', 'car-1', 'insurance', 40);
    const quiet = makeHarness(quietWorld);

    const lonelyWorld = emptyWorld();
    addOpiekun(lonelyWorld, { id: 'op-1', deletedAt: new Date('2026-10-01T00:00:00Z') });
    addCarrier(lonelyWorld, { id: 'car-1', email: '' });
    addFile(lonelyWorld, 'carrier', 'car-1', 'insurance', 1);
    const lonely = makeHarness(lonelyWorld);

    const failedWorld = baseWorld();
    addFile(failedWorld, 'carrier', 'car-1', 'insurance', 1);
    const failed = makeHarness(failedWorld, {
      enqueueImpl: async () => {
        throw new Error('redis: connection refused');
      },
    });

    const offWorld = baseWorld();
    addFile(offWorld, 'carrier', 'car-1', 'insurance', 0);
    const off = makeHarness(offWorld, { enabled: false });

    const crashWorld = baseWorld();
    const crash = makeHarness(crashWorld);
    const client = (crash.prisma as unknown as { client: Record<string, { findMany: jest.Mock }> }).client;
    client.vehicleAttachment?.findMany.mockRejectedValueOnce(new Error('db: connection reset'));

    for (const h of [quiet, lonely, failed, off, crash]) {
      await h.service.runDaily(NOW);
      expect(h.live.published).toEqual([]);
    }
  });
});
