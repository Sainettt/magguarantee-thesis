/* eslint-disable no-console */
/**
 * DEV ONLY — a realistic fleet around a REAL Frame report, for testing the
 * weryfikator's «Importuj z Frame» (docs/34) on real data.
 *
 *   cd magguarantee-app/apps/api
 *   npx tsx scripts/seed-frame-fleet.ts <raport_eksploatacji.xlsx> <dokument.pdf>
 *
 * Needs the base dev seed first (`npm run db:seed`: users, team 1.1.13,
 * trailer types) and the Docker stack (Postgres + MinIO). Reads DATABASE_URL
 * and S3_* from the shell or `apps/api/.env`, and refuses to run unless both
 * point at localhost.
 *
 * The report is read at run time and never copied into the repo — it is real
 * company data. For every row («Nr rejestracyjny» = the GPS device number,
 * e.g. MOB124; a row that is not `MOB<digits>` is taken as a plate) the script
 * creates — or, on a re-run, brings back — a tractor with that device mounted,
 * its own trailer and driver, trips around the report day and the documents.
 * Every document file is the given PDF, uploaded to MinIO once per document
 * (umowa GPS + porozumienie per vehicle, certyfikat XL, świadectwo ADR, the
 * carriers' OCP / licencja / KREPTD / KRS-CEIDG / kabotaż DE). The vehicles are
 * spread over 12 generated carriers (users `frame.przewoznik01…12`, the shared
 * dev password from prisma/seed.ts).
 *
 * Everything is derived from the device number (hash), so a re-run with the
 * same file lands on the same rows. A re-run also RESETS the report day: every
 * daily-km cell of the generated vehicles on that day is deleted and the
 * scenario cells below are written again — run it again to repeat the import
 * test from scratch.
 *
 * Scenarios (picked evenly over the rows sorted by number, printed at the end):
 *   onTrip / returned — on a trip that day (w trasie now, or back after it);
 *   noTrip            — a «0.0» row whose last trip ended before the day → idle;
 *   outsideTrip       — km > 0 without a trip → written + flagged;
 *   conflict(Idle)    — a manual cell with another value → needs «Nadpisz»;
 *   sameManual        — a manual cell with the file value → unchanged;
 *   oldImport         — a `gps_import` cell with another value → overwritten;
 *   inactive          — vehicle switched off → skipped;
 *   notInRegistry     — no device, no vehicle → not found;
 *   deviceFree        — the device exists but is `wolny` (not mounted) → not found;
 *   byPlate           — a plate row (no device) → matched by plate.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import bcrypt from 'bcryptjs';

import {
  DelegationStatus,
  GpsDeviceStatus,
  PlannerAssignmentSource,
  PrismaClient,
  Role,
  VehicleDayState,
  VehicleStatusSource,
} from '@magguarantee/database';
import { businessTodayIso, normalizeFleetNumber } from '@magguarantee/shared';

import {
  parseFrameReport,
  type FrameReportRow,
} from '../src/modules/vehicles/frame-report/frame-report.parser';

// Same as DEV_PASSWORD in packages/database/prisma/seed.ts (never printed).
const DEV_PASSWORD = 'Test1234!';
const DEVICE_NUMBER = /^MOB\d+$/;
const UPLOAD_CONCURRENCY = 8;
const DAY_MS = 86_400_000;

// ─── Small helpers ──────────────────────────────────────

function loadDotEnv(file: string): void {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match?.[1] || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = (match[2] ?? '').replace(/^(['"])(.*)\1$/, '$2');
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (shell or apps/api/.env)`);
  return value;
}

/** Dev only: the DB and the bucket must be on this machine. */
function assertLocal(name: string, url: string): void {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`${name} points at «${host}» — this script only runs against a local dev stack`);
  }
}

function hash32(key: string): number {
  return createHash('sha256').update(key).digest().readUInt32BE(0);
}

/** Deterministic PRNG stream for one key (mulberry32). */
function rngFor(key: string): () => number {
  let state = hash32(key);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const int = (r: Rng, min: number, max: number): number => min + Math.floor(r() * (max - min + 1));
const pick = <T>(r: Rng, items: readonly T[]): T => items[Math.floor(r() * items.length)] as T;
const chance = (r: Rng, p: number): boolean => r() < p;
const digits = (r: Rng, n: number): string =>
  Array.from({ length: n }, () => String(int(r, 0, 9))).join('');
const round1 = (x: number): number => Math.round(x * 10) / 10;

/** A v4-shaped uuid fixed by `key` — rows without a business key stay the same rows on a re-run. */
function fixedUuid(key: string): string {
  const h = createHash('sha256').update(`frame-seed:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const dayOf = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const addDays = (day: Date, n: number): Date => new Date(day.getTime() + n * DAY_MS);
const isoOf = (day: Date): string => day.toISOString().slice(0, 10);
const atHour = (day: Date, hour: number): Date => new Date(day.getTime() + hour * 3_600_000);
const maxDate = (a: Date, b: Date): Date => (a > b ? a : b);

/** `MOB105` → 105 (sorting); a plate → Infinity. */
const numericPart = (n: string): number => (DEVICE_NUMBER.test(n) ? Number(n.slice(3)) : Infinity);

async function runPool<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

// ─── Generated reference data ───────────────────────────

interface CarrierSpec {
  company: string;
  contactPerson: string;
  address: string;
  registryKind: 'krs' | 'ceidg';
  cabotageDe: boolean;
  /** Relative fleet size — vehicles are spread by hash with these weights. */
  weight: number;
}

const CARRIERS: readonly CarrierSpec[] = [
  { company: 'Trans-Wol Sp. z o.o.', contactPerson: 'Tomasz Wolski', address: 'ul. Okrężna 14, 05-800 Pruszków', registryKind: 'krs', cabotageDe: true, weight: 8 },
  { company: 'BALT-CARGO Sp. j.', contactPerson: 'Anna Bałtycka', address: 'ul. Portowa 3, 80-601 Gdańsk', registryKind: 'krs', cabotageDe: false, weight: 6 },
  { company: 'Nowak Transport Jan Nowak', contactPerson: 'Jan Nowak', address: 'ul. Polna 22, 62-080 Tarnowo Podgórne', registryKind: 'ceidg', cabotageDe: false, weight: 5 },
  { company: 'Mazowsze Fracht Sp. z o.o.', contactPerson: 'Piotr Mazur', address: 'al. Katowicka 40, 05-830 Nadarzyn', registryKind: 'krs', cabotageDe: true, weight: 4 },
  { company: 'Wiśniewski Trans s.c.', contactPerson: 'Krzysztof Wiśniewski', address: 'ul. Łódzka 7, 95-100 Zgierz', registryKind: 'ceidg', cabotageDe: false, weight: 3.5 },
  { company: 'EuroDrive Polska Sp. z o.o.', contactPerson: 'Marta Zając', address: 'ul. Logistyczna 5, 55-040 Bielany Wrocławskie', registryKind: 'krs', cabotageDe: false, weight: 3 },
  { company: 'Karpaty Trucks Sp. z o.o.', contactPerson: 'Paweł Góral', address: 'ul. Krakowska 101, 33-300 Nowy Sącz', registryKind: 'krs', cabotageDe: false, weight: 2.5 },
  { company: 'Zielińska Spedycja Anna Zielińska', contactPerson: 'Anna Zielińska', address: 'ul. Lipowa 9, 87-100 Toruń', registryKind: 'ceidg', cabotageDe: false, weight: 2 },
  { company: 'Wisła Express Sp. z o.o.', contactPerson: 'Grzegorz Wiślak', address: 'ul. Wiślana 2, 43-460 Wisła', registryKind: 'krs', cabotageDe: true, weight: 1.5 },
  { company: 'Lewandowski Przewozy Marek Lewandowski', contactPerson: 'Marek Lewandowski', address: 'ul. Słoneczna 15, 44-100 Gliwice', registryKind: 'ceidg', cabotageDe: false, weight: 1.2 },
  { company: 'Podlasie Logistic Sp. z o.o.', contactPerson: 'Ewa Sokołowska', address: 'ul. Handlowa 6, 15-399 Białystok', registryKind: 'krs', cabotageDe: false, weight: 1 },
  { company: 'Dąbrowski Transport Piotr Dąbrowski', contactPerson: 'Piotr Dąbrowski', address: 'ul. Kolejowa 30, 58-100 Świdnica', registryKind: 'ceidg', cabotageDe: false, weight: 0.8 },
];

const OPIEKUN_LOGINS = ['opiekun1', 'opiekunlider1'] as const;
const PLANNER_LOGINS = ['planista1', 'planista2', 'planista3', 'planistalider1'] as const;
const DISPATCH_TEAM = '1.1.13';

const PLATE_CODES = ['WGM', 'WPI', 'WZ', 'PO', 'PZ', 'DW', 'KR', 'GD', 'LU', 'EL', 'SK', 'BI', 'CB', 'TO', 'RZ', 'WE'];
const PLATE_LETTERS = 'ACEFGHJKLMNPRSTUVWXY';
const POSTAL_CODES = ['05-800', '62-080', '95-100', '44-100', '87-100', '58-100', '05-830', '55-040', '80-601'];
const BANK_CODES = ['10901014', '11402004', '10201026', '12401037', '10501025', '11602202'];

type Nationality = 'UA' | 'BY' | 'PL' | 'UZB';
const NAMES: Record<Nationality, { first: readonly string[]; last: readonly string[] }> = {
  UA: {
    first: ['Andrii', 'Oleksandr', 'Serhii', 'Mykola', 'Vasyl', 'Ivan', 'Dmytro', 'Yurii', 'Volodymyr', 'Taras', 'Bohdan', 'Roman', 'Viktor', 'Petro', 'Oleh'],
    last: ['Kovalenko', 'Shevchenko', 'Bondarenko', 'Tkachenko', 'Kravchenko', 'Melnyk', 'Boyko', 'Moroz', 'Lysenko', 'Savchenko', 'Rudenko', 'Marchenko', 'Polishchuk', 'Hrytsenko'],
  },
  BY: {
    first: ['Aliaksandr', 'Siarhei', 'Dzmitry', 'Andrei', 'Uladzimir', 'Pavel', 'Approver', 'Ihar', 'Yauhen', 'Mikalai'],
    last: ['Ivanou', 'Kavaleu', 'Navumau', 'Laptsiou', 'Shautsou', 'Bialou', 'Marozau', 'Kazlou', 'Hrynevich', 'Zhuk'],
  },
  PL: {
    first: ['Piotr', 'Tomasz', 'Krzysztof', 'Marek', 'Paweł', 'Grzegorz', 'Michał', 'Adam', 'Rafał', 'Jacek'],
    last: ['Nowak', 'Kowalski', 'Wiśniewski', 'Wójcik', 'Kamiński', 'Lewandowski', 'Zieliński', 'Szymański', 'Woźniak', 'Dąbrowski'],
  },
  UZB: {
    first: ['Bekzod', 'Jasur', 'Sardor', 'Otabek', 'Rustam', 'Akmal'],
    last: ['Karimov', 'Tursunov', 'Yusupov', 'Rakhimov', 'Nazarov'],
  },
};
const LANGUAGES: Record<Nationality, ReadonlyArray<ReadonlyArray<'PL' | 'RU' | 'EN' | 'UA' | 'DE' | 'OTHER'>>> = {
  UA: [['UA', 'RU'], ['UA', 'RU', 'PL'], ['UA', 'PL']],
  BY: [['RU'], ['RU', 'PL'], ['RU', 'EN']],
  PL: [['PL'], ['PL', 'DE'], ['PL', 'EN']],
  UZB: [['RU', 'OTHER'], ['RU']],
};

function polishNip(r: Rng): string {
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  for (;;) {
    const body = `${int(r, 1, 9)}${digits(r, 8)}`;
    const check = weights.reduce((sum, w, i) => sum + w * Number(body[i]), 0) % 11;
    if (check !== 10) return `${body}${check}`;
  }
}

function polishIban(r: Rng): string {
  const bban = `${pick(r, BANK_CODES)}${digits(r, 16)}`;
  const check = 98n - (BigInt(`${bban}252100`) % 97n); // P=25, L=21, then «00»
  return `PL${String(check).padStart(2, '0')}${bban}`;
}

function polishPhone(r: Rng): string {
  return `+48${pick(r, ['5', '6', '7'])}${digits(r, 8)}`;
}

function buildLoginSlug(firstName: string, lastName: string): string {
  // Same transform as apps/api/src/common/utils/login-slug.ts.
  return `${firstName}.${lastName}`
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-');
}

/** «PY2848L» → «PY 2848L» (the plate as a person would type it). */
function formatPlate(raw: string): string {
  const match = /^([A-Z]{2,3})(\d.*)$/.exec(normalizeFleetNumber(raw));
  return match ? `${match[1]} ${match[2]}` : raw.trim();
}

function generatePlate(r: Rng, taken: Set<string>): string {
  for (;;) {
    const code = pick(r, PLATE_CODES);
    const tail = chance(r, 0.5)
      ? digits(r, 5)
      : `${digits(r, 4)}${PLATE_LETTERS[int(r, 0, PLATE_LETTERS.length - 1)]}`;
    const plate = `${code} ${tail}`;
    const key = normalizeFleetNumber(plate);
    if (!taken.has(key)) {
      taken.add(key);
      return plate;
    }
  }
}

// ─── Scenarios ──────────────────────────────────────────

type Scenario =
  | 'onTrip'
  | 'returned'
  | 'noTrip'
  | 'outsideTrip'
  | 'conflict'
  | 'conflictIdle'
  | 'sameManual'
  | 'oldImport'
  | 'inactive'
  | 'notInRegistry'
  | 'deviceFree'
  | 'byPlate';

const ON_TRIP: ReadonlySet<Scenario> = new Set([
  'onTrip',
  'returned',
  'conflict',
  'conflictIdle',
  'sameManual',
  'oldImport',
  'byPlate',
]);
const NO_VEHICLE: ReadonlySet<Scenario> = new Set(['notInRegistry', 'deviceFree']);

/** `n` rows spread evenly over `pool` (fewer if the pool is smaller). */
function pickEvenly<T>(pool: readonly T[], n: number): T[] {
  const count = Math.min(n, pool.length);
  return Array.from({ length: count }, (_, i) => pool[Math.floor(((i + 0.5) * pool.length) / count)] as T);
}

function assignScenarios(rows: readonly FrameReportRow[]): Map<string, Scenario> {
  const out = new Map<string, Scenario>();
  const devices = rows
    .filter((r) => DEVICE_NUMBER.test(normalizeFleetNumber(r.number)))
    .sort((a, b) => numericPart(normalizeFleetNumber(a.number)) - numericPart(normalizeFleetNumber(b.number)));
  for (const row of rows) {
    if (!DEVICE_NUMBER.test(normalizeFleetNumber(row.number))) out.set(row.number, 'byPlate');
  }
  // The special cases come from rows that really drove (≥ 100 km), so a
  // «manual» value derived from the file km is always a different value.
  const driving = devices.filter((r) => r.km !== null && r.km >= 100);
  const zero = devices.filter((r) => r.km === 0);

  const drivingCases: Scenario[] = [
    'outsideTrip', 'conflict', 'sameManual', 'outsideTrip', 'inactive',
    'conflictIdle', 'notInRegistry', 'oldImport', 'conflict', 'outsideTrip',
  ];
  pickEvenly(driving, drivingCases.length).forEach((row, i) => out.set(row.number, drivingCases[i] as Scenario));
  const zeroCases: Scenario[] = ['inactive', 'notInRegistry', 'deviceFree'];
  pickEvenly(zero, zeroCases.length).forEach((row, i) => out.set(row.number, zeroCases[i] as Scenario));

  for (const row of devices) {
    if (out.has(row.number)) continue;
    const h = hash32(`scenario:${normalizeFleetNumber(row.number)}`);
    if (row.km === null) {
      out.set(row.number, 'onTrip');
    } else if (row.km < 5) {
      // Standing truck (0 km or GPS jitter): half on a trip without a load,
      // half at the base — jitter at the base lands as «km outside a trip».
      out.set(row.number, h % 2 === 0 ? 'onTrip' : row.km > 0 ? 'outsideTrip' : 'noTrip');
    } else {
      out.set(row.number, h % 10 < 4 ? 'returned' : 'onTrip');
    }
  }
  return out;
}

interface TripPlan {
  key: string;
  status: DelegationStatus;
  departureDay: Date;
  plannedReturnDay: Date;
  actualReturnDay: Date | null;
}

/** The vehicle's trips relative to the report day `day` (never after `today`). */
function planTrips(number: string, scenario: Scenario, day: Date, today: Date): TripPlan[] {
  const r = rngFor(`trips:${number}`);
  const returned = (key: string, dep: Date, ret: Date): TripPlan => ({
    key,
    status: DelegationStatus.zjechal,
    departureDay: dep,
    plannedReturnDay: addDays(ret, int(r, 0, 1)),
    actualReturnDay: ret,
  });

  if (ON_TRIP.has(scenario)) {
    const dep = addDays(day, -int(r, 1, 9));
    const prevRet = addDays(dep, -int(r, 3, 7));
    const prev = returned('prev', addDays(prevRet, -int(r, 6, 12)), prevRet);
    const ret = addDays(day, int(r, 1, 4));
    if (scenario === 'returned' && ret < today) return [prev, returned('main', dep, ret)];
    const planned = maxDate(addDays(dep, int(r, 9, 16)), addDays(today, int(r, 1, 6)));
    return [
      prev,
      { key: 'main', status: DelegationStatus.w_trasie, departureDay: dep, plannedReturnDay: planned, actualReturnDay: null },
    ];
  }
  if (scenario === 'noTrip' || scenario === 'outsideTrip') {
    const ret = addDays(day, -int(r, 1, 5));
    return [returned('main', addDays(ret, -int(r, 6, 12)), ret)];
  }
  if (scenario === 'inactive') {
    const ret = addDays(day, -int(r, 8, 14));
    return [returned('main', addDays(ret, -int(r, 6, 12)), ret)];
  }
  return [];
}

// ─── Main ───────────────────────────────────────────────

interface UploadJob {
  prefix: string;
  fileName: string;
  create: (storageKey: string) => Promise<unknown>;
}

async function main(): Promise<void> {
  const [xlsxPath, pdfPath] = process.argv.slice(2);
  if (!xlsxPath || !pdfPath) {
    throw new Error('usage: npx tsx scripts/seed-frame-fleet.ts <raport_eksploatacji.xlsx> <dokument.pdf>');
  }
  loadDotEnv(path.resolve(__dirname, '../.env'));
  const databaseUrl = requireEnv('DATABASE_URL');
  const s3Endpoint = requireEnv('S3_ENDPOINT');
  assertLocal('DATABASE_URL', databaseUrl);
  assertLocal('S3_ENDPOINT', s3Endpoint);
  const bucket = requireEnv('S3_BUCKET');

  const report = parseFrameReport(fs.readFileSync(xlsxPath));
  const pdf = fs.readFileSync(pdfPath);
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error(`${pdfPath} is not a PDF`);

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const s3 = new S3Client({
    region: requireEnv('S3_REGION'),
    endpoint: s3Endpoint,
    credentials: { accessKeyId: requireEnv('S3_ACCESS_KEY'), secretAccessKey: requireEnv('S3_SECRET_KEY') },
    forcePathStyle: true,
  });

  try {
    await seed(prisma, s3, bucket, report.date, report.rows, pdf);
  } finally {
    await prisma.$disconnect();
    s3.destroy();
  }
}

async function seed(
  prisma: PrismaClient,
  s3: S3Client,
  bucket: string,
  reportIso: string,
  rows: readonly FrameReportRow[],
  pdf: Buffer,
): Promise<void> {
  const day = dayOf(reportIso);
  const today = dayOf(businessTodayIso());
  if (!(day < today)) throw new Error(`report day ${reportIso} is not in the past`);

  const byLogin = async (login: string) => {
    const user = await prisma.user.findUnique({ where: { login }, select: { id: true } });
    if (!user) throw new Error(`user «${login}» missing — run \`npm run db:seed\` first`);
    return user.id;
  };
  const adminId = await byLogin('admin');
  const eksportId = await byLogin('eksport1');
  const weryfikatorId = await byLogin('weryfikator1');
  const opiekunIds = await Promise.all(OPIEKUN_LOGINS.map(byLogin));
  const plannerIds = await Promise.all(PLANNER_LOGINS.map(byLogin));
  const team = await prisma.team.findUnique({ where: { name: DISPATCH_TEAM }, select: { id: true } });
  if (!team) throw new Error(`team ${DISPATCH_TEAM} missing — run \`npm run db:seed\` first`);
  const trailerTypes = new Map(
    (await prisma.trailerType.findMany({ select: { id: true, name: true } })).map((t) => [t.name, t.id]),
  );
  const trailerTypeId = (name: string): string => {
    const id = trailerTypes.get(name);
    if (!id) throw new Error(`trailer type ${name} missing — run \`npm run db:seed\` first`);
    return id;
  };

  const passwordHash = await bcrypt.hash(DEV_PASSWORD, 12);
  const uploads: UploadJob[] = [];
  const log: string[] = [];
  const fileMeta = (storageKey: string, fileName: string) => ({
    storageKey,
    fileName,
    mimeType: 'application/pdf',
    size: pdf.length,
    status: 'approved' as const,
    uploadedById: adminId,
  });

  // ── Carriers ──────────────────────────────────────────
  const carrierIds: string[] = [];
  const carrierUserIds: string[] = [];
  const carrierOpiekunIds: string[] = [];
  for (const [i, spec] of CARRIERS.entries()) {
    const nn = String(i + 1).padStart(2, '0');
    const r = rngFor(`carrier:${nn}`);
    const login = `frame.przewoznik${nn}`;
    const user = await prisma.user.upsert({
      where: { login },
      create: {
        login,
        email: `przewoznik${nn}@frame-demo.test`,
        name: spec.company,
        role: Role.przewoznik,
        passwordHash,
        active: true,
      },
      update: { name: spec.company, role: Role.przewoznik, active: true },
    });
    const nip = polishNip(r);
    const opiekunId = opiekunIds[i % opiekunIds.length] as string;
    const data = {
      company: spec.company,
      nip,
      vatId: spec.registryKind === 'krs' ? `PL${nip}` : null,
      contactPerson: spec.contactPerson,
      phone: polishPhone(r),
      ordersEmail: `zlecenia.przewoznik${nn}@frame-demo.test`,
      accountEur: polishIban(r),
      accountPln: polishIban(r),
      paymentTerms: pick(r, [30, 45, 60]),
      insuranceValue: pick(r, ['300000.00', '500000.00', '750000.00', '1000000.00']),
      numberOfVehicle: int(r, 5, 60),
      companyAddress: spec.address,
      cabotageDe: spec.cabotageDe,
      registryKind: spec.registryKind,
      opiekunId,
      deletedAt: null,
    };
    const carrier = await prisma.carrier.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...data },
      update: data,
    });
    carrierIds.push(carrier.id);
    carrierUserIds.push(user.id);
    carrierOpiekunIds.push(opiekunId);

    const docs: Array<{ category: 'insurance' | 'license' | 'kreptd' | 'cabotage_de_insurance' | 'krs' | 'ceidg'; expiresAt: Date | null; fileName: string }> = [
      { category: 'insurance', expiresAt: addDays(day, int(r, 60, 365)), fileName: `polisa_OCP_${nn}.pdf` },
      { category: 'license', expiresAt: addDays(day, int(r, 700, 1800)), fileName: `licencja_transportowa_${nn}.pdf` },
      { category: 'kreptd', expiresAt: addDays(day, int(r, 120, 365)), fileName: `wypis_KREPTD_${nn}.pdf` },
      { category: spec.registryKind, expiresAt: null, fileName: `${spec.registryKind.toUpperCase()}_${nn}.pdf` },
    ];
    if (spec.cabotageDe) {
      docs.push({ category: 'cabotage_de_insurance', expiresAt: addDays(day, int(r, 90, 365)), fileName: `ubezpieczenie_kabotaz_DE_${nn}.pdf` });
    }
    for (const doc of docs) {
      const has = await prisma.carrierAttachment.findFirst({
        where: { carrierId: carrier.id, category: doc.category, deletedAt: null },
        select: { id: true },
      });
      if (has) continue;
      uploads.push({
        prefix: `carriers/${carrier.id}/${doc.category}`,
        fileName: doc.fileName,
        create: (storageKey) =>
          prisma.carrierAttachment.create({
            data: { carrierId: carrier.id, category: doc.category, expiresAt: doc.expiresAt, ...fileMeta(storageKey, doc.fileName) },
          }),
      });
    }
  }
  const frameCarrierIds = new Set(carrierIds);

  // ── Vehicles, devices, trailers, drivers, trips ──────
  const scenarios = assignScenarios(rows);
  const sortedRows = [...rows].sort(
    (a, b) =>
      numericPart(normalizeFleetNumber(a.number)) - numericPart(normalizeFleetNumber(b.number)) ||
      a.number.localeCompare(b.number),
  );
  const takenPlates = new Set(
    (await prisma.vehicle.findMany({ where: { deletedAt: null }, select: { plateNumber: true } })).map((v) =>
      normalizeFleetNumber(v.plateNumber),
    ),
  );
  const takenTrailerPlates = new Set(
    (await prisma.trailer.findMany({ select: { plateNumber: true } })).map((t) => normalizeFleetNumber(t.plateNumber)),
  );
  const driverSlugOwners = new Map(
    (await prisma.driver.findMany({ select: { loginSlug: true, carrierId: true } })).map((d) => [d.loginSlug, d.carrierId]),
  );
  const slugsThisRun = new Set<string>();

  const frameVehicleIds: string[] = [];
  const counts = { vehicles: 0, devices: 0, trailers: 0, drivers: 0, trips: 0 };
  const byScenario = new Map<Scenario, string[]>();
  const manualCells: Array<{ vehicleId: string; number: string; scenario: Scenario; fileKm: number }> = [];

  for (const row of sortedRows) {
    const number = normalizeFleetNumber(row.number);
    const scenario = scenarios.get(row.number) ?? 'onTrip';
    byScenario.set(scenario, [...(byScenario.get(scenario) ?? []), number]);
    const isDevice = scenario !== 'byPlate';

    // Devices of the «not found» scenarios: unmounted or absent.
    if (NO_VEHICLE.has(scenario)) {
      const live = await prisma.gpsDevice.findFirst({ where: { number, deletedAt: null } });
      if (scenario === 'deviceFree') {
        if (!live) {
          await prisma.gpsDevice.create({
            data: { number, gpsId: null, status: GpsDeviceStatus.wolny, notes: 'zdjęty, czeka na montaż', statusChangedById: adminId },
          });
          counts.devices += 1;
        } else if (live.vehicleId) {
          await prisma.gpsDevice.update({ where: { id: live.id }, data: { status: GpsDeviceStatus.wolny, vehicleId: null } });
        }
      } else if (live?.vehicleId) {
        log.push(`! ${number}: device is mounted in the registry — the «not found» case will match instead`);
      }
      continue;
    }

    const r = rngFor(`vehicle:${number}`);
    const carrierIndex = weightedCarrier(number);
    const carrierId = carrierIds[carrierIndex] as string;
    const opiekunId = carrierOpiekunIds[carrierIndex] as string;
    const plannerId = pick(r, plannerIds);

    // Identity: the vehicle the device is mounted in (if it is ours), else (carrier, plate).
    const liveDevice = isDevice
      ? await prisma.gpsDevice.findFirst({ where: { number, deletedAt: null } })
      : null;
    let existing = liveDevice?.vehicleId
      ? await prisma.vehicle.findUnique({ where: { id: liveDevice.vehicleId } })
      : null;
    if (existing && !frameCarrierIds.has(existing.carrierId)) {
      log.push(`! ${number}: was mounted in a non-Frame vehicle ${existing.plateNumber} — moved to the Frame fleet`);
      await prisma.gpsDevice.update({ where: { id: liveDevice!.id }, data: { status: GpsDeviceStatus.wolny, vehicleId: null } });
      existing = null;
    }
    const plateNumber = existing?.plateNumber ?? (isDevice ? generatePlate(rngFor(`plate:${number}`), takenPlates) : formatPlate(number));
    if (!existing) {
      existing = await prisma.vehicle.findUnique({ where: { carrier_plate_unique: { carrierId, plateNumber } } });
    }

    const type = pick(r, ['STD', 'STD', 'STD', 'STD', 'STD', 'MEGA', 'MEGA', 'MEGA', 'MEGA', 'COIL'] as const);
    const access = pick(r, [
      { gb: true, it: true, fr: false },
      { gb: true, it: false, fr: true },
      { gb: false, it: true, fr: true },
      { gb: true, it: true, fr: true },
    ]);
    const agreement = chance(r, 0.9);
    const fuelCard = chance(r, 0.5);
    const adr = chance(r, 0.2);
    const waste = chance(r, 0.2);
    const createdAt = existing?.createdAt ?? addDays(day, -int(r, 45, 400));
    const inactive = scenario === 'inactive';
    const vehicleData = {
      carrierId,
      plateNumber,
      active: !inactive,
      deactivatedAt: inactive ? atHour(addDays(day, -3), 9) : null,
      deletedAt: null,
      plannerId,
      dispatchTeamId: team.id,
      certificateL: chance(r, 0.7),
      type,
      ...access,
      agreement,
      agreementSince: agreement ? addDays(dayOf(isoOf(createdAt)), int(r, 1, 14)) : null,
      fuelCard,
      fuelCardNumber: fuelCard ? `70${digits(r, 14)}` : null,
      fuelCardExpiry: fuelCard ? addDays(day, int(r, 200, 900)) : null,
      fuelCardPin: fuelCard ? digits(r, 4) : null,
      rateDe: round4(0.48 + r() * 0.14),
      rateUe: round4(0.45 + r() * 0.12),
      rateExport: round4(0.55 + r() * 0.15),
      rateImport: round4(0.42 + r() * 0.12),
      ratesPlusTolls: chance(r, 0.3),
      wasteAllowed: waste,
      wasteCountries: waste ? pick(r, [['DE', 'PL'], ['DE', 'NL', 'PL'], ['PL']] as const).slice() : [],
      adr,
      adrClasses: adr ? pick(r, [['3'], ['3', '8'], ['2', '3', '9']]).slice() : [],
      sideNumber: isDevice ? number.slice(3) : null,
    };
    const vehicle = existing
      ? await prisma.vehicle.update({ where: { id: existing.id }, data: vehicleData })
      : await prisma.vehicle.create({
          data: { ...vehicleData, createdById: opiekunId, createdAt, addedAt: createdAt },
        });
    counts.vehicles += 1;
    frameVehicleIds.push(vehicle.id);

    // Planista history: one open `create` row (docs/29 R7, invariant with plannerId).
    const assignmentId = fixedUuid(`assign:${number}`);
    await prisma.vehiclePlannerAssignment.updateMany({
      where: { vehicleId: vehicle.id, validTo: null, id: { not: assignmentId } },
      data: { validTo: new Date() },
    });
    const assignment = {
      vehicleId: vehicle.id,
      plannerId,
      validFrom: vehicle.createdAt,
      validTo: null,
      source: PlannerAssignmentSource.create,
      transferId: null,
      actorId: opiekunId,
    };
    await prisma.vehiclePlannerAssignment.upsert({
      where: { id: assignmentId },
      create: { id: assignmentId, ...assignment },
      update: assignment,
    });

    // GPS device mounted in the vehicle (uzywany ⇔ vehicleId).
    let deviceNumber: string | null = null;
    if (isDevice) {
      const other = await prisma.gpsDevice.findUnique({ where: { vehicleId: vehicle.id } });
      if (other && other.number !== number) {
        await prisma.gpsDevice.update({ where: { id: other.id }, data: { status: GpsDeviceStatus.wolny, vehicleId: null } });
      }
      const live = await prisma.gpsDevice.findFirst({ where: { number, deletedAt: null } });
      if (!live) {
        const gpsId = `86${digits(rngFor(`imei:${number}`), 13)}`;
        const idTaken = await prisma.gpsDevice.findFirst({ where: { gpsId, deletedAt: null }, select: { id: true } });
        await prisma.gpsDevice.create({
          data: {
            number,
            gpsId: idTaken ? null : gpsId,
            status: GpsDeviceStatus.uzywany,
            vehicleId: vehicle.id,
            statusChangedAt: vehicle.createdAt,
            statusChangedById: adminId,
          },
        });
        counts.devices += 1;
      } else if (live.vehicleId !== vehicle.id) {
        await prisma.gpsDevice.update({
          where: { id: live.id },
          data: { status: GpsDeviceStatus.uzywany, vehicleId: vehicle.id, statusChangedAt: new Date(), statusChangedById: adminId },
        });
      }
      deviceNumber = number;
    }

    // Trailer (one per tractor).
    const tr = rngFor(`trailer:${number}`);
    const trailerType =
      type === 'COIL' ? 'COIL' : type === 'MEGA' ? pick(tr, ['MEGA', 'MEGA', 'P-MEGA']) : pick(tr, ['STD', 'STD', 'STD', 'IZO', 'CHŁO']);
    const certXl = chance(tr, 0.6);
    // «Jest, ważny» / «Jest, nieważny» (2026-11-23) — its own RNG so the trailer
    // stream above stays as it was; NULL under «Brak» (DB CHECK).
    const certXlValid = certXl ? chance(rngFor(`trailer-xl-valid:${number}`), 0.8) : null;
    const slidingRoof = chance(tr, 0.6);
    const beams = chance(tr, 0.5);
    const trailerPlate =
      (await findTrailerPlate(prisma, carrierId, number)) ?? generatePlate(rngFor(`trailer-plate:${number}`), takenTrailerPlates);
    const trailerData = {
      trailerTypeId: trailerTypeId(trailerType),
      active: true,
      deletedAt: null,
      belts: true,
      beltsCount: int(tr, 12, 24),
      mats: true,
      matsCount: int(tr, 6, 16),
      beams,
      beamsCount: beams ? int(tr, 3, 6) : null,
      innerLength: 13.6,
      innerWidth: 2.48,
      innerHeight: trailerType === 'MEGA' || trailerType === 'P-MEGA' ? 3.0 : 2.7,
      capacity: 24,
      sideClearance: round2(2.4 + tr() * 0.5),
      liftingRoof: trailerType === 'MEGA' ? chance(tr, 0.5) : false,
      slidingRoof,
      edscha: slidingRoof ? chance(tr, 0.5) : null,
      palletBox: chance(tr, 0.7),
      certXl,
      certXlValid,
      multilock: chance(tr, 0.3),
      notes: `Ciągnik: ${number}`,
    };
    const trailer = await prisma.trailer.upsert({
      where: { carrierId_plateNumber: { carrierId, plateNumber: trailerPlate } },
      create: { carrierId, plateNumber: trailerPlate, ...trailerData, addedAt: vehicle.createdAt },
      update: trailerData,
    });
    counts.trailers += 1;

    // Driver (one per tractor).
    const dr = rngFor(`driver:${number}`);
    const nationality = pick(dr, ['UA', 'UA', 'UA', 'UA', 'BY', 'BY', 'BY', 'PL', 'PL', 'UZB'] as const);
    const firstName = pick(dr, NAMES[nationality].first);
    const lastName = pick(dr, NAMES[nationality].last);
    const baseSlug = buildLoginSlug(firstName, lastName);
    let loginSlug = baseSlug;
    for (let n = 2; ; n += 1) {
      const owner = driverSlugOwners.get(loginSlug);
      if (!slugsThisRun.has(loginSlug) && (owner === undefined || frameCarrierIds.has(owner))) break;
      loginSlug = `${baseSlug}-${n}`;
    }
    slugsThisRun.add(loginSlug);
    const driverAdr = chance(dr, 0.25);
    const idPrefix = { UA: 'FE', BY: 'MP', PL: 'AYD', UZB: 'AA' }[nationality];
    const driverData = {
      carrierId,
      firstName,
      lastName,
      phone: polishPhone(dr),
      idDocumentNumber: `${idPrefix}${digits(dr, 7)}`,
      licenseExpiry: addDays(day, int(dr, 300, 3000)),
      nationality,
      languages: pick(dr, LANGUAGES[nationality]).slice(),
      adr: driverAdr,
      adrClasses: driverAdr ? pick(dr, [['3'], ['2', '3'], ['3', '8', '9']]).slice() : [],
      active: true,
      deletedAt: null,
    };
    const driver = await prisma.driver.upsert({
      where: { loginSlug },
      create: { loginSlug, ...driverData, addedAt: vehicle.createdAt },
      update: driverData,
    });
    counts.drivers += 1;

    // Trips around the report day (fixed ids).
    const trips = planTrips(number, scenario, day, today);
    for (const trip of trips) {
      const id = fixedUuid(`trip:${number}:${trip.key}`);
      const departureAt = atHour(trip.departureDay, 5);
      const reportedAt = addDays(departureAt, -4);
      const pr = rngFor(`trip-place:${number}:${trip.key}`);
      const data = {
        vehicleId: vehicle.id,
        trailerId: trailer.id,
        driverId: driver.id,
        carrierId,
        driverNameSnapshot: `${firstName} ${lastName}`,
        driverPhoneSnapshot: driver.phone,
        departureAt,
        departureCountry: 'PL',
        departurePostalCode: pick(pr, POSTAL_CODES),
        plannedReturnAt: trip.plannedReturnDay,
        returnCountry: 'PL',
        returnPostalCode: pick(pr, POSTAL_CODES),
        status: trip.status,
        actualDepartureAt: trip.departureDay,
        actualReturnAt: trip.actualReturnDay,
        reportedById: carrierUserIds[carrierIndex] as string,
        reportedAt,
        readyById: eksportId,
        readyAt: addDays(departureAt, -1),
        spedOrderNumber: `SPED/${reportIso.slice(2, 4)}/${digits(pr, 5)}`,
        verifiedById: weryfikatorId,
        verifiedAt: trip.actualReturnDay ?? trip.departureDay,
        plannerId,
        lateNotice: false,
        gpsDeviceNumberAtDeparture: deviceNumber,
        breakAnchorAt: null,
        breakDeadlineAt: null,
        cancelledAt: null,
        cancelledById: null,
        cancelReason: null,
        restoredAt: null,
        restoredById: null,
        deletedAt: null,
        createdAt: reportedAt,
      };
      await prisma.delegation.upsert({ where: { id }, create: { id, ...data }, update: data });
      counts.trips += 1;
    }
    const lastReturn = trips
      .map((t) => t.actualReturnDay)
      .filter((d): d is Date => d !== null)
      .reduce<Date | null>((a, b) => (a && a > b ? a : b), null);
    await prisma.vehicle.update({ where: { id: vehicle.id }, data: { lastDroveAt: lastReturn } });

    if (['conflict', 'conflictIdle', 'sameManual', 'oldImport'].includes(scenario) && row.km !== null) {
      manualCells.push({ vehicleId: vehicle.id, number, scenario, fileKm: row.km });
    }

    // Documents. Umowa GPS / porozumienie have no expiry (DOCUMENT_EXPIRY_RULE.vehicle = none, 2026-11-12),
    // nor has the certyfikat XL (DOCUMENT_EXPIRY_RULE.trailer = none, 2026-11-23).
    const docs: Array<{ kind: 'vehicle' | 'trailer' | 'driver'; ownerId: string; category: 'gps' | 'agreement' | 'cert_xl' | 'adr'; fileName: string; expiresAt: Date | null }> = [];
    if (deviceNumber) docs.push({ kind: 'vehicle', ownerId: vehicle.id, category: 'gps', fileName: `umowa_GPS_${number}.pdf`, expiresAt: null });
    if (agreement) docs.push({ kind: 'vehicle', ownerId: vehicle.id, category: 'agreement', fileName: `porozumienie_${normalizeFleetNumber(plateNumber)}.pdf`, expiresAt: null });
    if (certXl) docs.push({ kind: 'trailer', ownerId: trailer.id, category: 'cert_xl', fileName: `certyfikat_XL_${normalizeFleetNumber(trailerPlate)}.pdf`, expiresAt: null });
    if (driverAdr) docs.push({ kind: 'driver', ownerId: driver.id, category: 'adr', fileName: `swiadectwo_ADR_${loginSlug}.pdf`, expiresAt: addDays(day, int(dr, 300, 1500)) });
    for (const doc of docs) {
      if (await hasLiveAttachment(prisma, doc.kind, doc.ownerId, doc.category)) continue;
      uploads.push({
        prefix: `${doc.kind}s/${doc.ownerId}/${doc.category}`,
        fileName: doc.fileName,
        create: (storageKey) => createAttachment(prisma, doc, fileMeta(storageKey, doc.fileName)),
      });
    }
  }

  // ── Report day: reset the cells, write the scenario ones ──
  const deleted = await prisma.vehicleDailyKm.deleteMany({ where: { vehicleId: { in: frameVehicleIds }, date: day } });
  for (const cell of manualCells) {
    const value =
      cell.scenario === 'conflictIdle'
        ? { state: VehicleDayState.idle, km: null }
        : cell.scenario === 'sameManual'
          ? { state: VehicleDayState.drove, km: cell.fileKm }
          : cell.scenario === 'conflict'
            ? { state: VehicleDayState.drove, km: round1(cell.fileKm * 0.85) }
            : { state: VehicleDayState.drove, km: round1(Math.max(cell.fileKm - 120.5, 12.3)) };
    const imported = cell.scenario === 'oldImport';
    await prisma.vehicleDailyKm.create({
      data: {
        vehicleId: cell.vehicleId,
        date: day,
        ...value,
        source: imported ? VehicleStatusSource.gps_import : VehicleStatusSource.manual,
        notedById: weryfikatorId,
        notes: imported ? null : 'SpedTrans — wpis ręczny przed importem',
      },
    });
  }

  // ── Files ─────────────────────────────────────────────
  let uploaded = 0;
  await runPool(uploads, UPLOAD_CONCURRENCY, async (job) => {
    const storageKey = `${job.prefix}/${randomUUID()}.pdf`;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey, Body: pdf, ContentType: 'application/pdf' }));
    await job.create(storageKey);
    uploaded += 1;
  });

  printSummary({ reportIso, rows, scenarios, byScenario, counts, uploaded, deletedCells: deleted.count, manualCells, log });
}

function weightedCarrier(number: string): number {
  const total = CARRIERS.reduce((sum, c) => sum + c.weight, 0);
  let x = (hash32(`carrier-of:${number}`) / 4294967296) * total;
  for (const [i, c] of CARRIERS.entries()) {
    x -= c.weight;
    if (x < 0) return i;
  }
  return CARRIERS.length - 1;
}

const round2 = (x: number): number => Math.round(x * 100) / 100;
const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;

/** The trailer this script made for `number` earlier (its notes say so). */
async function findTrailerPlate(prisma: PrismaClient, carrierId: string, number: string): Promise<string | null> {
  const t = await prisma.trailer.findFirst({
    where: { carrierId, notes: `Ciągnik: ${number}` },
    select: { plateNumber: true },
  });
  return t?.plateNumber ?? null;
}

async function hasLiveAttachment(
  prisma: PrismaClient,
  kind: 'vehicle' | 'trailer' | 'driver',
  ownerId: string,
  category: 'gps' | 'agreement' | 'cert_xl' | 'adr',
): Promise<boolean> {
  const select = { id: true } as const;
  if (kind === 'vehicle') {
    return !!(await prisma.vehicleAttachment.findFirst({ where: { vehicleId: ownerId, category: category as 'gps' | 'agreement', deletedAt: null }, select }));
  }
  if (kind === 'trailer') {
    return !!(await prisma.trailerAttachment.findFirst({ where: { trailerId: ownerId, category: 'cert_xl', deletedAt: null }, select }));
  }
  return !!(await prisma.driverAttachment.findFirst({ where: { driverId: ownerId, category: 'adr', deletedAt: null }, select }));
}

async function createAttachment(
  prisma: PrismaClient,
  doc: { kind: 'vehicle' | 'trailer' | 'driver'; ownerId: string; category: 'gps' | 'agreement' | 'cert_xl' | 'adr'; expiresAt: Date | null },
  meta: { storageKey: string; fileName: string; mimeType: string; size: number; status: 'approved'; uploadedById: string },
): Promise<unknown> {
  if (doc.kind === 'vehicle') {
    return prisma.vehicleAttachment.create({
      data: { vehicleId: doc.ownerId, category: doc.category as 'gps' | 'agreement', expiresAt: doc.expiresAt, ...meta },
    });
  }
  if (doc.kind === 'trailer') {
    return prisma.trailerAttachment.create({ data: { trailerId: doc.ownerId, category: 'cert_xl', expiresAt: doc.expiresAt, ...meta } });
  }
  return prisma.driverAttachment.create({ data: { driverId: doc.ownerId, category: 'adr', expiresAt: doc.expiresAt, ...meta } });
}

function printSummary(s: {
  reportIso: string;
  rows: readonly FrameReportRow[];
  scenarios: Map<string, Scenario>;
  byScenario: Map<Scenario, string[]>;
  counts: { vehicles: number; devices: number; trailers: number; drivers: number; trips: number };
  uploaded: number;
  deletedCells: number;
  manualCells: Array<{ number: string; scenario: Scenario; fileKm: number }>;
  log: string[];
}): void {
  const expected = { km: 0, zeroKm: 0, idle: 0, noData: 0, notFound: 0, skipped: 0, conflicts: 0 };
  for (const row of s.rows) {
    const sc = s.scenarios.get(row.number) ?? 'onTrip';
    if (NO_VEHICLE.has(sc)) expected.notFound += 1;
    else if (sc === 'inactive') expected.skipped += 1;
    else {
      if (row.km === null) expected.noData += 1;
      else if (row.km > 0) expected.km += 1;
      else if (ON_TRIP.has(sc)) expected.zeroKm += 1;
      else expected.idle += 1;
      if (sc === 'conflict' || sc === 'conflictIdle') expected.conflicts += 1;
    }
  }
  const list = (sc: Scenario): string => {
    const items = s.byScenario.get(sc) ?? [];
    return items.length > 12 ? `${items.length}` : `${items.length} — ${items.join(', ')}`;
  };
  console.log('');
  console.log(`Frame report ${s.reportIso}: ${s.rows.length} rows`);
  console.log(`  carriers   ${CARRIERS.length} (logins frame.przewoznik01…${String(CARRIERS.length).padStart(2, '0')}, dev password)`);
  console.log(`  vehicles   ${s.counts.vehicles}   GPS devices created ${s.counts.devices}   trailers ${s.counts.trailers}   drivers ${s.counts.drivers}   trips ${s.counts.trips}`);
  console.log(`  documents  ${s.uploaded} uploaded to MinIO (existing ones kept)`);
  console.log(`  report-day cells reset: ${s.deletedCells} deleted, ${s.manualCells.length} scenario cells written`);
  console.log('');
  console.log('Scenarios:');
  for (const sc of ['onTrip', 'returned', 'noTrip', 'outsideTrip', 'conflict', 'conflictIdle', 'sameManual', 'oldImport', 'inactive', 'notInRegistry', 'deviceFree', 'byPlate'] as const) {
    console.log(`  ${sc.padEnd(14)} ${list(sc)}`);
  }
  for (const c of s.manualCells) {
    console.log(`    ${c.number.padEnd(8)} ${c.scenario.padEnd(13)} file ${c.fileKm}`);
  }
  console.log('');
  console.log(
    `Expected «Importuj z Frame» summary for ${s.reportIso}: km ${expected.km} · 0 km in trip ${expected.zeroKm} · ` +
      `idle ${expected.idle} · brak danych ${expected.noData} · not found ${expected.notFound} · skipped ${expected.skipped} · conflicts ${expected.conflicts}`,
  );
  for (const line of s.log) console.log(line);
  console.log('');
}

main().catch((err: unknown) => {
  console.error('[seed-frame-fleet] failed:', err);
  process.exit(1);
});
