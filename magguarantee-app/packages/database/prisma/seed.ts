// Phase 2 seed — auth slice + reference data.
//
// Idempotent: every upsert keys on a unique business field (login / email /
// config-key / trailer-type-name / (isoYear, isoWeek)), so re-running the
// script will not duplicate rows. Existing rows are kept in sync with the seed
// source-of-truth where it makes sense (users), or left untouched where the
// admin is expected to edit through the UI (weekly limits).
//
// Out of scope: real claims and the bulk of carriers / vehicles — those are
// created via the API. The seed only builds a small demo fleet: one carrier,
// three vehicles, and the docs/29 planner-transfer scenario (transfer requests
// in every status, a vehicle with two planista-history rows and delegations on
// both sides of the transfer); plus a second, fleet-less carrier whose user
// holds a per-user permission grant (docs/25 B6). Rows without a unique
// business key (history, transfer requests, delegations) use FIXED ids, so a
// re-run upserts the same rows instead of appending new ones. Team memberships
// (`team_members`, planiści and dispatchers) upsert by their (team, user)
// primary key. Plus three GPS
// devices (docs/31 część C) — one per status, CREATE-ONLY by device number;
// two carry a demo «ID urządzenia» (`gpsId`), filled only where it is missing.

import bcrypt from 'bcryptjs';

import {
  DelegationStatus,
  GpsDeviceStatus,
  PlannerAssignmentSource,
  PlannerTransferStatus,
  type Prisma,
  PrismaClient,
  Role,
  TeamMemberKind,
} from '../src/generated';
import {
  WEEKLY_LIMIT_ISO_YEARS,
  WEEKLY_LIMIT_KM_PER_DAY,
  WEEKLY_LIMIT_KM_PER_SATURDAY,
  WEEKLY_LIMIT_RATE_PER_KM,
  seedAppConfig,
  seedStanowiskoRoles,
  seedTrailerTypes,
  seedWeeklyLimits,
} from './seed-data';

const prisma = new PrismaClient();

const DEV_PASSWORD = 'Test1234!';
const BCRYPT_ROUNDS = 12; // matches docs/15-auth-strategy.md

// ─── Users ──────────────────────────────────────────────

type SeedUser = {
  login: string;
  email: string;
  name: string;
  role: Role;
  // Leader flag (docs/28) — an add-on over `role`, NOT a role of its own. Only
  // valid for roles in `LIDER_ROLES` (planista, dyspozytor, opiekun, pracownik,
  // eksport); anything else fails CHECK `user_lider_requires_lider_role`.
  // Omitted = false.
  lider?: boolean;
  // planista only (docs/29 U9) — login of this planista's leader, written to
  // `User.liderId`. Must be a planista with `lider: true`, not the user himself.
  // Omitted = no leader (then only an admin decides his transfer requests, R4).
  liderLogin?: string;
  // Per-user grant ON TOP of the role (docs/25 B6, `User.extraPermissions`).
  // Keys of the shared catalog; the api honours only those in
  // `GRANTABLE_EXTRA[role]`, anything else is inert. Omitted = none.
  extraPermissions?: string[];
};

const SEED_USERS: SeedUser[] = [
  { login: 'admin', email: 'admin@example.com', name: 'Admin', role: Role.admin },
  { login: 'pracownik1', email: 'pracownik1@example.com', name: 'Pracownik 1', role: Role.pracownik },
  { login: 'opiekun1', email: 'opiekun1@example.com', name: 'Opiekun 1', role: Role.opiekun },
  // Planisci (docs/29): planista1 and planista2 report to planistalider1, whose
  // transfer decisions cover their vehicles; planista3 has NO leader, so only an
  // admin decides his requests (R4).
  { login: 'planista1', email: 'planista1@example.com', name: 'Planista 1', role: Role.planista, liderLogin: 'planistalider1' },
  { login: 'planista2', email: 'planista2@example.com', name: 'Planista 2', role: Role.planista, liderLogin: 'planistalider1' },
  { login: 'planista3', email: 'planista3@example.com', name: 'Planista 3 (bez lidera)', role: Role.planista },
  // Two shift dispatchers — both members of dispatch team 1.1.13 (Phase 11). A
  // team normally has 2 dispatchers (by shift); the dispatchers' lead
  // `dyspozytorlider1` below sits in the same team (docs/28 §3.1).
  { login: 'dyspozytor1', email: 'dyspozytor1@example.com', name: 'Dyspozytor 1', role: Role.dyspozytor },
  { login: 'dyspozytor2', email: 'dyspozytor2@example.com', name: 'Dyspozytor 2', role: Role.dyspozytor },
  // The main demo carrier: fleet, trips and the «Dokumenty» tab (read + upload).
  {
    login: 'przewoznik1',
    email: 'przewoznik1@example.com',
    name: 'Przewoznik 1',
    role: Role.przewoznik,
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
  },
  // docs/25 B6, first real case: a carrier picked by an admin sees his firm's
  // documents like an opiekun does and may only UPLOAD (no delete).
  // Backed by its own fleet-less Carrier (seedDocumentsCarrier).
  {
    login: 'przewoznik2',
    email: 'przewoznik2@example.com',
    name: 'Przewoznik 2 (dokumenty)',
    role: Role.przewoznik,
    extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
  },
  { login: 'eksport1', email: 'eksport1@example.com', name: 'Eksport 1', role: Role.eksport },
  { login: 'weryfikator1', email: 'weryfikator1@example.com', name: 'Weryfikator 1', role: Role.weryfikator },
  // Leaders (docs/28) — one per role in `LIDER_ROLES`. Same base role, same
  // scope and panel as the plain accounts above; `lider: true` only adds
  // permissions on top — so far one: planistalider1 decides the vehicle-transfer
  // requests of the planisci whose `liderId` points at him (docs/29 R3).
  { login: 'planistalider1', email: 'planistalider1@example.com', name: 'Planista lider 1', role: Role.planista, lider: true },
  { login: 'dyspozytorlider1', email: 'dyspozytorlider1@example.com', name: 'Dyspozytor lider 1', role: Role.dyspozytor, lider: true },
  { login: 'opiekunlider1', email: 'opiekunlider1@example.com', name: 'Opiekun lider 1', role: Role.opiekun, lider: true },
  { login: 'pracowniklider1', email: 'pracowniklider1@example.com', name: 'Pracownik lider 1', role: Role.pracownik, lider: true },
  { login: 'eksportlider1', email: 'eksportlider1@example.com', name: 'Eksport lider 1', role: Role.eksport, lider: true },
];

// ─── Teams (Phase 11; company-wide since 2026-11-12) ────
// Two teams seeded end-to-end so the team / dispatch UI is populated right
// after `db seed`, with no manual setup. A team has two rosters, both in
// `team_members`: planiści (kind=planista, at most one team per planista) and,
// since T3 (2026-11-13), dispatchers (kind=dyspozytor, one or more teams per
// dispatcher).
//   - `1.1.13` — fully staffed: dyspozytor1 + dyspozytor2 on shifts, plus the
//     dispatchers' lead dyspozytorlider1 (docs/28 §3.1; whether a lead
//     belongs to one team or spans all is still open, docs/28 §8 q.3); and
//     the planiści planista1, planista2 and their lider planistalider1.
//     Assigned the demo vehicles below.
//   - `9.9.9`  — intentionally empty (no dispatchers, no planiści) to exercise
//     the UI's "Brak dyspozytorów" / no-planiści state.
//   planista3 is deliberately in NO team — the state every prod planista
//   starts in after the T1 migration.
// `Team` uses an `active` flag, not soft-delete (see docs/04-data-model.md).
// A team has ONE identifier, `name` («Nazwa zespołu», 2026-10-29) — the demo
// names just keep the myfloat numbering convention.

const DEMO_TEAM_NAME = '1.1.13';
const EMPTY_TEAM_NAME = '9.9.9';

type SeedTeam = {
  name: string;
  active: boolean;
  // dispatcher logins (must exist in SEED_USERS with role=dyspozytor; a login
  // may appear in several SEED_TEAMS entries — T3)
  dispatcherLogins: string[];
  // planista logins (must exist in SEED_USERS with role=planista; each login
  // in at most one SEED_TEAMS entry — partial unique
  // "TeamMember_planista_one_team_key")
  plannerLogins: string[];
};

const SEED_TEAMS: SeedTeam[] = [
  {
    name: DEMO_TEAM_NAME,
    active: true,
    dispatcherLogins: ['dyspozytor1', 'dyspozytor2', 'dyspozytorlider1'],
    plannerLogins: ['planista1', 'planista2', 'planistalider1'],
  },
  {
    name: EMPTY_TEAM_NAME,
    active: true,
    dispatcherLogins: [],
    plannerLogins: [],
  },
];

// ─── Demo carrier + vehicle (Phase 11 end-to-end) ───────
// A minimal Carrier (extends przewoznik1) plus one Vehicle assigned to the
// demo team, so the full dispatch flow (vehicle form, modals, dispatcher
// panel) is visible immediately after seeding.

// Fields the vehicle EDIT form requires to save (shared `VehicleEditFormSchema`
// + the api's post-update rules), applied to every demo vehicle on create AND
// update so an already-seeded dev DB is repaired by the next seed run:
//   - all four EUR/km rates (the form has no "leave empty" for them);
//   - at least 2 of the gb / it / fr access flags.
// The GPS tracker is not a vehicle field: `seedGpsDevices` mounts a registry
// device at the end of the run (docs/31 część C). Every demo vehicle without a
// device saves its edit form without a umowa GPS scan (the seed uploads no
// files to MinIO). The one demo vehicle WITH a device (GPS_DEMO_MOUNT_PLATE)
// needs that scan to save its edit form — exactly like a real vehicle with a
// tracker; it is also the "device without an approved umowa GPS" case for
// Kontrola A2.
const DEMO_VEHICLE_EDITABLE = {
  rateDe: 0.55,
  rateUe: 0.5,
  rateExport: 0.6,
  rateImport: 0.45,
  gb: true,
  it: true,
  fr: false,
} as const;

const DEMO_CARRIER_USER_LOGIN = 'przewoznik1';
const DEMO_CARRIER_OPIEKUN_LOGIN = 'opiekun1';
const DEMO_VEHICLE_PLATE = 'WX 11113';
const DEMO_VEHICLE_PLANNER_LOGIN = 'planista1';
// One trailer + one driver per demo tractor: the api refuses a wyjazd whose
// trailer or driver is already on another active one, so a shared pair would
// block every new trip of the demo carrier. The first pair belongs to WX 11113,
// the second to the WX 22224 story (seedPlannerTransfers), the third is free.
const DEMO_TRAILER_PLATES = ['WX 99999', 'WX 88888', 'WX 77777'] as const;
const DEMO_DRIVERS = [
  { loginSlug: 'andrii.kowal', firstName: 'Andrii', lastName: 'Kowal', phone: '+48600300400', idDocumentNumber: 'AB1234567', nationality: 'UA', languages: ['UA', 'PL', 'RU'] },
  { loginSlug: 'piotr.testowy', firstName: 'Piotr', lastName: 'Testowy', phone: '+48600300401', idDocumentNumber: 'AB1234568', nationality: 'PL', languages: ['PL'] },
  { loginSlug: 'marek.przykladowy', firstName: 'Marek', lastName: 'Przykładowy', phone: '+48600300402', idDocumentNumber: 'AB1234569', nationality: 'PL', languages: ['PL', 'EN'] },
] satisfies Omit<Prisma.DriverUncheckedCreateInput, 'carrierId'>[];

// Second demo carrier (docs/25 B6) — backs przewoznik2, the user with the
// `carrier_documents.read` / `.add` grant. No vehicles / drivers / trailers:
// the case is about the firm's documents, and the fleet-documents overview may
// just as well be empty. Same opiekun as the first carrier.
const DOCUMENTS_CARRIER_USER_LOGIN = 'przewoznik2';

// Company documents of the two demo carriers (docs/30 §3 rows 5–7). The
// registry kind alternates — przewoznik1 `ceidg`, przewoznik2 `krs` — so both
// variants of the CEIDG / KRS block are visible; kabotaż DE is off on both.
// The seed uploads no files to MinIO (see DEMO_VEHICLE_EDITABLE above), so the
// seeded carriers show «brak» for their mandatory documents (OCP and the
// CEIDG / KRS file). Expiry dates live on the files now (no carrier columns).
const DEMO_CARRIER_REGISTRY_KIND = 'ceidg' as const;
const DOCUMENTS_CARRIER_REGISTRY_KIND = 'krs' as const;

// ─── Planner transfer demo (docs/29) ────────────────────
// Two more vehicles of the demo carrier:
//   - TRANSFERRED — planista1 → planista2 via an APPROVED request (decided by
//     planistalider1, the lider of planista1). Two history rows (closed
//     `create` + open `transfer`) and four delegations: two led by planista1
//     (one of them was `w_trasie` at approval, so it stayed with him — R6), two
//     by planista2 (one still `zgloszony`). Plus a PENDING request
//     planista2 → planista3 filed by opiekun1 — decidable by admin or
//     planistalider1.
//   - LEADERLESS — led by planista3 (no lider): a REJECTED, a CANCELLED and a
//     PENDING request; the pending one only an admin can decide (R4).
// Timestamps are offsets from each vehicle's `createdAt`, which the seed sets
// in the past on first insert and never moves — a re-run rewrites the same
// values (deterministic, no drift). One exception: the `zgloszony` trip is
// anchored on the run, so the docs/33 stale-cancel cron never finds it stale
// right after a seed (see seedPlannerTransferDemo).
const TRANSFERRED_VEHICLE_PLATE = 'WX 22224';
const LEADERLESS_VEHICLE_PLATE = 'WX 33335';
const TRANSFERRED_VEHICLE_AGE_DAYS = 60;
const LEADERLESS_VEHICLE_AGE_DAYS = 30;

// Fixed ids (valid v4-shaped uuids) of the seeded rows that have no unique
// business key. `5eed0029` = "seed, docs/29".
const seedId = (n: number): string => `5eed0029-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SEED_IDS = {
  // vehicle_planner_assignments
  assignDemoCreate: seedId(0x101),
  assignTransferredCreate: seedId(0x102),
  assignTransferredTransfer: seedId(0x103),
  assignLeaderlessCreate: seedId(0x104),
  // vehicle_planner_transfers
  transferApproved: seedId(0x201),
  transferPendingLider: seedId(0x202),
  transferRejected: seedId(0x203),
  transferCancelled: seedId(0x204),
  transferPendingAdminOnly: seedId(0x205),
  // delegations (all on the TRANSFERRED vehicle)
  delegationOldReturned: seedId(0x301),
  delegationOldInTransitAtApproval: seedId(0x302),
  delegationNewReturned: seedId(0x303),
  delegationNewReported: seedId(0x304),
} as const;

// ─── GPS device registry demo (docs/31 część C, stage 9) ─
// One device per status for stages 10–11 (registry page, vehicle-form
// combobox, mount / unmount dialogs). Numbers follow the docs/14 §20.9.2
// wireframe. CREATE-ONLY, keyed by the number among LIVE devices (the partial
// unique "GpsDevice_live_number_key" has no Prisma upsert key): an existing
// live device with that number — seeded earlier, backfilled by migration
// 20261104130000 from an old dev value, or changed through the UI — is left
// as it is, so a re-run never fights the registry. The `uzywany` device is
// mounted only if its vehicle is live and has no device yet; otherwise it is
// skipped (and reported). Actors: the mount by admin (vehicle form), the free
// device by «system» (NULL), the service send-off by opiekun1.
//
// `gpsId` («ID urządzenia», stage 15): IMEI-like demo IDs on the uzywany and
// wolny devices; the serwis one has none (the registry's «brak ID» state, like
// backfilled devices). Set on create; on an EXISTING live device it is filled
// only if that device has no ID yet — so dev databases seeded before stage 15
// get the demo IDs on the next run, while an ID set through the UI is never
// overwritten (the UI cannot clear an ID, so NULL always means "no ID yet").
// An ID already held by ANOTHER live device (partial unique
// "GpsDevice_live_gps_id_key") is not written — the device is created / left
// without it and the ID is reported.
const GPS_DEMO_MOUNT_PLATE = DEMO_VEHICLE_PLATE;
// docs/33 §4.6 — `Delegation.gpsDeviceNumberAtDeparture` of the departed demo
// trips (all on TRANSFERRED_VEHICLE_PLATE), so their demo wnioski pass the GPS
// gate. That vehicle has NO device in the registry today; the story is that
// the `wolny` device below («sprawny, po teście») rode in it on those trips and
// was unmounted after the last return — unmounting after the trip does not
// affect the wniosek (decision 12). A number from the seeded registry, so the
// snapshot names a real device.
const DEPARTED_TRIPS_GPS_NUMBER = '4412 553 117';
type SeedGpsDevice = {
  number: string;
  gpsId: string | null;
  status: GpsDeviceStatus;
  notes: string | null;
  actorLogin: string | null;
  // statusChangedAt = now − ageDays (written once, on create)
  ageDays: number;
};
const SEED_GPS_DEVICES: readonly SeedGpsDevice[] = [
  { number: '4412 553 101', gpsId: '864275049183126', status: GpsDeviceStatus.uzywany, notes: null, actorLogin: 'admin', ageDays: 20 },
  { number: DEPARTED_TRIPS_GPS_NUMBER, gpsId: '864275049183274', status: GpsDeviceStatus.wolny, notes: 'sprawny, po teście', actorLogin: null, ageDays: 1 },
  { number: '4412 553 130', gpsId: null, status: GpsDeviceStatus.serwis, notes: 'nie łapie GSM', actorLogin: 'opiekun1', ageDays: 7 },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** `base` + `days` (fractional allowed). */
const plusDays = (base: Date, days: number): Date => new Date(base.getTime() + days * DAY_MS);
/** Date-only value (UTC midnight) for `@db.Date` columns. */
const dateOnly = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// WeeklyLimit placeholders, AppConfig and TrailerType reference data live in
// ./seed-data (shared with the production bootstrap). The km/day and rate/km
// constants are imported above for the dev banner output.

// ─── Seed functions ─────────────────────────────────────

async function seedUsers(passwordHash: string): Promise<number> {
  for (const u of SEED_USERS) {
    await prisma.user.upsert({
      where: { login: u.login },
      create: {
        login: u.login,
        email: u.email,
        name: u.name,
        role: u.role,
        lider: u.lider ?? false,
        extraPermissions: u.extraPermissions ?? [],
        passwordHash,
        active: true,
      },
      update: {
        // Keep existing user untouched on rerun — but ensure email/name/role
        // (and the lider flag, written in the same UPDATE as `role` so the
        // CHECK sees the final pair) stay in sync with the seed source-of-truth
        // so dev environments converge after edits to this file.
        email: u.email,
        name: u.name,
        role: u.role,
        lider: u.lider ?? false,
        // Per-user permission overrides (docs/25 B6) converge like `lider`:
        // the seed is the source of truth for its demo accounts, so a grant or
        // denial made through the UI on a seeded user is reset by a re-run.
        // The seed declares no denials.
        extraPermissions: u.extraPermissions ?? [],
        deniedPermissions: [],
        active: true,
      },
    });
  }

  // Second pass — `liderId` points at another seeded user, which must exist
  // first. Written for every seeded planista (NULL when `liderLogin` is omitted)
  // so a re-run converges.
  for (const u of SEED_USERS) {
    if (u.role !== Role.planista) continue;
    const lider = u.liderLogin
      ? await prisma.user.findUniqueOrThrow({ where: { login: u.liderLogin } })
      : null;
    await prisma.user.update({
      where: { login: u.login },
      data: { liderId: lider?.id ?? null },
    });
  }
  return SEED_USERS.length;
}

async function seedTeams(): Promise<number> {
  for (const t of SEED_TEAMS) {
    // Upsert the team by its unique name → idempotent.
    const team = await prisma.team.upsert({
      where: { name: t.name },
      create: { name: t.name, active: t.active },
      update: { active: t.active },
    });

    // Dispatcher roster (`team_members`, kind=dyspozytor; T3, 2026-11-13).
    // Upsert by the (team, user) primary key → idempotent. A dispatcher may be
    // in several teams, so — unlike planiści below — his rows in OTHER teams
    // (e.g. added through the UI) are left alone; so are unlisted dispatchers.
    for (const login of t.dispatcherLogins) {
      const dispatcher = await prisma.user.findUniqueOrThrow({ where: { login } });
      await prisma.teamMember.upsert({
        where: { teamId_userId: { teamId: team.id, userId: dispatcher.id } },
        create: { teamId: team.id, userId: dispatcher.id, kind: TeamMemberKind.dyspozytor },
        update: { kind: TeamMemberKind.dyspozytor },
      });
    }

    // Planiści roster (`team_members`, kind=planista; 2026-11-12). The listed
    // planista ends up in exactly this team. His planista row in any OTHER
    // team (e.g. set through the UI) is removed first, in the same
    // transaction — otherwise the partial unique
    // "TeamMember_planista_one_team_key" would reject the insert. Unlisted
    // planiści are left alone.
    for (const login of t.plannerLogins) {
      const planner = await prisma.user.findUniqueOrThrow({ where: { login } });
      await prisma.$transaction([
        prisma.teamMember.deleteMany({
          where: { userId: planner.id, kind: TeamMemberKind.planista, teamId: { not: team.id } },
        }),
        prisma.teamMember.upsert({
          where: { teamId_userId: { teamId: team.id, userId: planner.id } },
          create: { teamId: team.id, userId: planner.id, kind: TeamMemberKind.planista },
          update: { kind: TeamMemberKind.planista },
        }),
      ]);
    }
  }
  return SEED_TEAMS.length;
}

type DemoFleet = {
  carrierId: string;
  carrierUserId: string;
  opiekunId: string;
  dispatchTeamId: string;
  trailerId: string;
  driverId: string;
  driverName: string;
  driverPhone: string;
};

async function seedDemoFleet(): Promise<DemoFleet> {
  // Resolve the demo carrier's backing user + the opiekun (both seeded above).
  const carrierUser = await prisma.user.findUniqueOrThrow({
    where: { login: DEMO_CARRIER_USER_LOGIN },
  });
  const opiekun = await prisma.user.findUniqueOrThrow({
    where: { login: DEMO_CARRIER_OPIEKUN_LOGIN },
  });
  // Every vehicle gets its first planista at creation (docs/29 R7).
  const demoPlanner = await prisma.user.findUniqueOrThrow({
    where: { login: DEMO_VEHICLE_PLANNER_LOGIN },
  });
  const demoTeam = await prisma.team.findUniqueOrThrow({
    where: { name: DEMO_TEAM_NAME },
  });

  // Carrier extends przewoznik1 (1:1 on userId). Only DB-NOT-NULL fields are
  // populated; idempotent via the unique userId.
  const carrier = await prisma.carrier.upsert({
    where: { userId: carrierUser.id },
    create: {
      userId: carrierUser.id,
      company: 'Demo Przewoźnik Sp. z o.o.',
      nip: '1234567890',
      contactPerson: 'Jan Kowalski',
      phone: '+48600100200',
      ordersEmail: 'zlecenia@demo-przewoznik.pl',
      accountEur: 'PL00102030405060708090100110',
      insuranceValue: '500000.00',
      companyAddress: 'ul. Przykładowa 1, 00-001 Warszawa',
      opiekunId: opiekun.id,
      registryKind: DEMO_CARRIER_REGISTRY_KIND,
      cabotageDe: false,
    },
    update: {
      opiekunId: opiekun.id,
      // Also on update: a dev DB seeded before the docs/30 migration has NULL.
      registryKind: DEMO_CARRIER_REGISTRY_KIND,
    },
  });

  // One vehicle assigned to the demo dispatch team. Idempotent via the
  // composite unique (carrierId, plateNumber). Carries DEMO_VEHICLE_EDITABLE so
  // the edit form saves.
  //
  // Guarantee Watchdog (план 2026-07-07): the demo vehicle is guaranteed
  // (agreement=true) so the watchdog board/banner has something to show in dev.
  // `agreementSince` is stamped ~3 weeks in the past (date-only) — a plausible
  // guarantee-enable date. With no delegations seeded, the watchdog anchors on
  // agreementSince, which (being > 10 working days ago) puts the vehicle in a
  // violated/counting state on the board. NO episodes are seeded — the journal
  // table starts empty and is populated by the cron.
  const agreementSince = new Date();
  agreementSince.setUTCDate(agreementSince.getUTCDate() - 21);
  agreementSince.setUTCHours(0, 0, 0, 0); // date-only → UTC midnight

  // Fuel-card demo values (fuelCard=true → detail fields populated). NOTE: the
  // vehicle has agreement=true but NO `agreement` VehicleAttachment (porozumienie
  // scan) is seeded — this is INTENTIONAL so the UI demonstrates the fuel-card
  // BLOCKED warning (card blocked unless agreement=true AND a live agreement scan).
  const fuelCardExpiry = new Date();
  fuelCardExpiry.setUTCFullYear(fuelCardExpiry.getUTCFullYear() + 2);
  fuelCardExpiry.setUTCHours(0, 0, 0, 0); // date-only → UTC midnight

  const demoVehicle = await prisma.vehicle.upsert({
    where: {
      carrier_plate_unique: {
        carrierId: carrier.id,
        plateNumber: DEMO_VEHICLE_PLATE,
      },
    },
    create: {
      carrierId: carrier.id,
      plateNumber: DEMO_VEHICLE_PLATE,
      certificateL: true,
      euro: 'VI',
      type: 'STD',
      ...DEMO_VEHICLE_EDITABLE,
      plannerId: demoPlanner.id,
      createdById: opiekun.id,
      dispatchTeamId: demoTeam.id,
      agreement: true,
      agreementSince,
      // «+ opłaty drogowe» ticked on this one only — the other demo vehicles
      // keep the default false, so dev shows both states.
      ratesPlusTolls: true,
      // fuel card + details (16-digit number, future expiry, 4-digit PIN)
      fuelCard: true,
      fuelCardNumber: '1234567890123456',
      fuelCardExpiry,
      fuelCardPin: '1234',
      // ADR permit + top-level classes ("1".."9")
      adr: true,
      adrClasses: ['3', '8'],
      // waste haulage — valid WasteCountry enum members
      wasteAllowed: true,
      wasteCountries: ['DE', 'PL'],
    },
    update: {
      plannerId: demoPlanner.id,
      dispatchTeamId: demoTeam.id,
      ...DEMO_VEHICLE_EDITABLE,
      agreement: true,
      agreementSince,
      ratesPlusTolls: true,
      fuelCard: true,
      fuelCardNumber: '1234567890123456',
      fuelCardExpiry,
      fuelCardPin: '1234',
      adr: true,
      adrClasses: ['3', '8'],
      wasteAllowed: true,
      wasteCountries: ['DE', 'PL'],
    },
  });
  // Its planista history: one open `create` row (docs/29 R7). No delegations on
  // this vehicle — the watchdog demo above depends on that.
  await upsertAssignment({
    id: SEED_IDS.assignDemoCreate,
    vehicleId: demoVehicle.id,
    plannerId: demoPlanner.id,
    validFrom: demoVehicle.createdAt,
    validTo: null,
    source: PlannerAssignmentSource.create,
    transferId: null,
    actorId: opiekun.id,
  });

  // Demo trailers (supply the NOT-NULL sideClearance — metres, 2.70 m =
  // the former 270 cm — + the roof/box/beams fields). Idempotent via
  // (carrierId, plateNumber).
  const stdTrailerType = await prisma.trailerType.findUniqueOrThrow({
    where: { name: 'STD' },
  });
  const trailers = [];
  for (const plateNumber of DEMO_TRAILER_PLATES) {
    trailers.push(await prisma.trailer.upsert({
      where: {
        carrierId_plateNumber: {
          carrierId: carrier.id,
          plateNumber,
        },
      },
      create: {
        carrierId: carrier.id,
        plateNumber,
        trailerTypeId: stdTrailerType.id,
        sideClearance: 2.7,
        belts: true,
        beltsCount: 12,
        mats: true,
        matsCount: 6,
        beams: true,
        beamsCount: 3,
        liftingRoof: true,
        slidingRoof: true,
        edscha: true,
        palletBox: true,
        // «Jest, ważny» — certXlValid is set ⇔ certXl is true (CHECK
        // trailer_cert_xl_valid_when_cert_xl, 2026-11-23).
        certXl: true,
        certXlValid: true,
        multilock: true,
      },
      update: {
        trailerTypeId: stdTrailerType.id,
        sideClearance: 2.7,
      },
    }));
  }

  // Demo drivers (supply the new required nationality + languages).
  // Idempotent via the unique loginSlug.
  const drivers = [];
  for (const demo of DEMO_DRIVERS) {
    drivers.push(await prisma.driver.upsert({
      where: { loginSlug: demo.loginSlug },
      create: {
        carrierId: carrier.id,
        ...demo,
        adr: true,
        adrClasses: ['3'],
      },
      update: {
        carrierId: carrier.id,
        nationality: demo.nationality,
        languages: demo.languages,
      },
    }));
  }
  // The WX 22224 story runs on the second pair.
  const trailer = trailers[1]!;
  const driver = drivers[1]!;

  return {
    carrierId: carrier.id,
    carrierUserId: carrierUser.id,
    opiekunId: opiekun.id,
    dispatchTeamId: demoTeam.id,
    trailerId: trailer.id,
    driverId: driver.id,
    driverName: `${driver.firstName} ${driver.lastName}`,
    driverPhone: driver.phone,
  };
}

async function seedDocumentsCarrier(): Promise<void> {
  const carrierUser = await prisma.user.findUniqueOrThrow({
    where: { login: DOCUMENTS_CARRIER_USER_LOGIN },
  });
  const opiekun = await prisma.user.findUniqueOrThrow({
    where: { login: DEMO_CARRIER_OPIEKUN_LOGIN },
  });
  // Only DB-NOT-NULL fields; idempotent via the unique userId.
  await prisma.carrier.upsert({
    where: { userId: carrierUser.id },
    create: {
      userId: carrierUser.id,
      company: 'Demo Dokumenty Sp. z o.o.',
      nip: '9876543210',
      contactPerson: 'Anna Nowak',
      phone: '+48600500600',
      ordersEmail: 'zlecenia@demo-dokumenty.pl',
      accountEur: 'PL00112233445566778899001122',
      insuranceValue: '300000.00',
      companyAddress: 'ul. Testowa 2, 00-002 Warszawa',
      opiekunId: opiekun.id,
      registryKind: DOCUMENTS_CARRIER_REGISTRY_KIND,
      cabotageDe: false,
    },
    update: {
      opiekunId: opiekun.id,
      // Also on update: a dev DB seeded before the docs/30 migration has NULL.
      registryKind: DOCUMENTS_CARRIER_REGISTRY_KIND,
    },
  });
}

// ─── Planner transfer demo (docs/29) ────────────────────

type SeedAssignment = {
  id: string;
  vehicleId: string;
  plannerId: string;
  validFrom: Date;
  validTo: Date | null;
  source: PlannerAssignmentSource;
  transferId: string | null;
  actorId: string | null;
};

/**
 * Upserts one planista-history row by its fixed id. For an OPEN row, any other
 * open row of the same vehicle is closed first — on a dev DB that already went
 * through migration 20260928120000 the vehicle may carry a `backfill` row, and
 * the partial unique index "one open row per vehicle" would reject ours.
 */
async function upsertAssignment(a: SeedAssignment): Promise<void> {
  if (a.validTo === null) {
    await prisma.vehiclePlannerAssignment.updateMany({
      where: { vehicleId: a.vehicleId, validTo: null, id: { not: a.id } },
      data: { validTo: new Date() },
    });
  }
  const { id, ...data } = a;
  await prisma.vehiclePlannerAssignment.upsert({ where: { id }, create: a, update: data });
}

type SeedTransfer = {
  id: string;
  vehicleId: string;
  fromPlannerId: string;
  toPlannerId: string;
  requestedById: string;
  status: PlannerTransferStatus;
  reason: string;
  decisionComment: string | null;
  decidedById: string | null;
  decidedAt: Date | null;
  createdAt: Date;
};

/**
 * Upserts one transfer request by its fixed id. A PENDING one is skipped when
 * the vehicle already has another pending request (e.g. filed through the UI
 * on a dev DB) — the partial unique index allows only one, and the seed must
 * not cancel someone's real request.
 *
 * A non-approved one first drops the history row it may own: approving a seed
 * request through the UI on a dev DB opens a `transfer` row linked to it, and
 * the re-run below resets the request to pending. Only an approved request may
 * own a row (1:1 `transferId`), and the stale one would fail its next approval
 * with P2002. If the dropped row was the vehicle's open one, the seed's own
 * open row (upsertAssignment) is the open one after the run — whether it is
 * upserted after the requests (TRANSFERRED) or before them (LEADERLESS, where
 * it has already closed the stale row).
 */
async function upsertTransfer(t: SeedTransfer): Promise<boolean> {
  if (t.status === PlannerTransferStatus.pending) {
    const other = await prisma.vehiclePlannerTransfer.findFirst({
      where: { vehicleId: t.vehicleId, status: PlannerTransferStatus.pending, id: { not: t.id } },
    });
    if (other) {
      console.warn(`[seed] vehicle ${t.vehicleId} already has pending transfer ${other.id} — seed request ${t.id} skipped`);
      return false;
    }
  }
  if (t.status !== PlannerTransferStatus.approved) {
    await prisma.vehiclePlannerAssignment.deleteMany({ where: { transferId: t.id } });
  }
  const { id, ...data } = t;
  await prisma.vehiclePlannerTransfer.upsert({ where: { id }, create: t, update: data });
  return true;
}

type SeedDelegation = {
  id: string;
  status: DelegationStatus;
  plannerId: string;
  departureAt: Date;
  plannedReturnAt: Date;
  actualReturnAt: Date | null; // zjechal only
};

/**
 * AppConfig `delegation_min_notice_hours` (docs/33 §4.5): a non-negative
 * integer like the other AppConfig thresholds, otherwise the 48 h fallback.
 */
async function delegationMinNoticeHours(): Promise<number> {
  const row = await prisma.appConfig.findUnique({ where: { key: 'delegation_min_notice_hours' } });
  const raw = row?.value.trim() ?? '';
  const hours = Number(raw);
  return raw !== '' && Number.isInteger(hours) && hours >= 0 ? hours : 48;
}

async function seedPlannerTransferDemo(fleet: DemoFleet): Promise<{ vehicles: number; transfers: number; delegations: number }> {
  const byLogin = async (login: string) => prisma.user.findUniqueOrThrow({ where: { login } });
  const [admin, planista1, planista2, planista3, planistaLider, eksport, weryfikator] = await Promise.all([
    byLogin('admin'),
    byLogin('planista1'),
    byLogin('planista2'),
    byLogin('planista3'),
    byLogin('planistalider1'),
    byLogin('eksport1'),
    byLogin('weryfikator1'),
  ]);

  const upsertVehicle = async (plateNumber: string, plannerId: string, ageDays: number) => {
    const createdAt = plusDays(new Date(), -ageDays);
    return prisma.vehicle.upsert({
      where: { carrier_plate_unique: { carrierId: fleet.carrierId, plateNumber } },
      create: {
        carrierId: fleet.carrierId,
        plateNumber,
        certificateL: true,
        type: 'MEGA',
        ...DEMO_VEHICLE_EDITABLE,
        plannerId,
        createdById: fleet.opiekunId,
        dispatchTeamId: fleet.dispatchTeamId,
        // Set once — every seeded timestamp below is an offset from it.
        createdAt,
        addedAt: createdAt,
      },
      // `createdAt` deliberately not rewritten: it is the anchor of the scenario.
      update: { plannerId, dispatchTeamId: fleet.dispatchTeamId, ...DEMO_VEHICLE_EDITABLE },
    });
  };

  // ── TRANSFERRED: planista1 → planista2 (approved), then pending → planista3 ──
  const transferred = await upsertVehicle(
    TRANSFERRED_VEHICLE_PLATE,
    planista2.id,
    TRANSFERRED_VEHICLE_AGE_DAYS,
  );
  const t0 = transferred.createdAt;
  const approvedAt = plusDays(t0, 40);

  // Requests first — the `transfer` history row references the approved one.
  let transfers = 0;
  if (
    await upsertTransfer({
      id: SEED_IDS.transferApproved,
      vehicleId: transferred.id,
      fromPlannerId: planista1.id,
      toPlannerId: planista2.id,
      requestedById: planista1.id, // the then-current planista (R2)
      status: PlannerTransferStatus.approved,
      reason: 'Zmiana podziału regionów — pojazd jeździ głównie na trasach planisty 2.',
      decisionComment: 'Zgoda.',
      decidedById: planistaLider.id, // lider of fromPlanner (R3)
      decidedAt: approvedAt,
      createdAt: plusDays(t0, 38),
    })
  )
    transfers++;
  if (
    await upsertTransfer({
      id: SEED_IDS.transferPendingLider,
      vehicleId: transferred.id,
      fromPlannerId: planista2.id,
      toPlannerId: planista3.id,
      requestedById: fleet.opiekunId, // opiekun of the carrier (R2)
      status: PlannerTransferStatus.pending,
      reason: 'Planista 2 przechodzi do innego działu — prośba o przekazanie pojazdu.',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      createdAt: plusDays(t0, 57),
    })
  )
    transfers++;

  await upsertAssignment({
    id: SEED_IDS.assignTransferredCreate,
    vehicleId: transferred.id,
    plannerId: planista1.id,
    validFrom: t0,
    validTo: approvedAt,
    source: PlannerAssignmentSource.create,
    transferId: null,
    actorId: fleet.opiekunId,
  });
  await upsertAssignment({
    id: SEED_IDS.assignTransferredTransfer,
    vehicleId: transferred.id,
    plannerId: planista2.id,
    validFrom: approvedAt,
    validTo: null,
    source: PlannerAssignmentSource.transfer,
    transferId: SEED_IDS.transferApproved,
    actorId: planistaLider.id,
  });

  // Delegations on both sides of the transfer. `plannerId` is the snapshot of
  // the planista of each delegation's period (R5/R6). At most one active
  // (zgloszony/gotowy/w_trasie) delegation per vehicle — here only the last one.
  //
  // The `zgloszony` trip is the one date NOT anchored on `t0` (docs/33 §4.1).
  // `t0` never moves after the first insert, so a fixed `t0 + 62` slides into
  // the past on any dev DB seeded more than a couple of days ago — and the
  // stale-cancel cron cancels a `zgloszony` once one full Polish working day
  // has passed after its planned day. It departs REPORTED_TRIP_LEAD_DAYS after
  // THIS run instead (reported 4 days before, i.e. yesterday), so every run
  // leaves a valid future trip. Still after the last return: `t0` ≤ run − 60
  // days, so `t0 + 55` ≤ run − 5 days.
  const REPORTED_TRIP_LEAD_DAYS = 3;
  const runAt = new Date();
  const delegations: SeedDelegation[] = [
    {
      // Returned long before the transfer — stays with planista1.
      id: SEED_IDS.delegationOldReturned,
      status: DelegationStatus.zjechal,
      plannerId: planista1.id,
      departureAt: plusDays(t0, 5),
      plannedReturnAt: plusDays(t0, 15),
      actualReturnAt: plusDays(t0, 15),
    },
    {
      // Was `w_trasie` at approval (departed day 36, back day 45) — the old
      // planista finishes it (R6), so the snapshot stays planista1.
      id: SEED_IDS.delegationOldInTransitAtApproval,
      status: DelegationStatus.zjechal,
      plannerId: planista1.id,
      departureAt: plusDays(t0, 36),
      plannedReturnAt: plusDays(t0, 46),
      actualReturnAt: plusDays(t0, 45),
    },
    {
      // First delegation after the transfer — planista2.
      id: SEED_IDS.delegationNewReturned,
      status: DelegationStatus.zjechal,
      plannerId: planista2.id,
      departureAt: plusDays(t0, 47),
      plannedReturnAt: plusDays(t0, 55),
      actualReturnAt: plusDays(t0, 55),
    },
    {
      // Reported, not departed yet — would move to planista3 if the pending
      // request above is approved (R6). Anchored on the run, see above.
      id: SEED_IDS.delegationNewReported,
      status: DelegationStatus.zgloszony,
      plannerId: planista2.id,
      departureAt: plusDays(runAt, REPORTED_TRIP_LEAD_DAYS),
      plannedReturnAt: plusDays(runAt, REPORTED_TRIP_LEAD_DAYS + 10),
      actualReturnAt: null,
    },
  ];
  // docs/33 §4.5 — `lateNotice` is computed the way the api does on create:
  // the current AppConfig threshold (seeded above), fallback 48 h.
  const minNoticeHours = await delegationMinNoticeHours();
  for (const d of delegations) {
    const departed = d.status === DelegationStatus.w_trasie || d.status === DelegationStatus.zjechal;
    const ready = departed || d.status === DelegationStatus.gotowy;
    const reportedAt = plusDays(d.departureAt, -4);
    const data = {
      vehicleId: transferred.id,
      trailerId: fleet.trailerId,
      driverId: fleet.driverId,
      carrierId: fleet.carrierId,
      driverNameSnapshot: fleet.driverName,
      driverPhoneSnapshot: fleet.driverPhone,
      departureAt: d.departureAt,
      departureCountry: 'PL',
      departurePostalCode: '05-800',
      plannedReturnAt: dateOnly(d.plannedReturnAt),
      returnCountry: 'PL',
      returnPostalCode: '05-800',
      status: d.status,
      actualDepartureAt: departed ? d.departureAt : null,
      actualReturnAt: d.actualReturnAt,
      reportedById: fleet.carrierUserId,
      reportedAt,
      readyById: ready ? eksport.id : null,
      readyAt: ready ? plusDays(d.departureAt, -1) : null,
      spedOrderNumber: ready ? `SPED/${d.id.slice(-4)}` : null,
      verifiedById: departed ? weryfikator.id : null,
      verifiedAt: d.actualReturnAt ?? (departed ? d.departureAt : null),
      plannerId: d.plannerId,
      // docs/33 snapshots. Every demo trip is reported 4 days ahead → false.
      lateNotice: d.departureAt.getTime() - reportedAt.getTime() < minNoticeHours * HOUR_MS,
      gpsDeviceNumberAtDeparture: departed ? DEPARTED_TRIPS_GPS_NUMBER : null,
      // Document snapshots at departure (decision 2026-11-18, migration
      // 20261118120000): the demo story is that the vehicle was «na
      // porozumieniu» and the carrier's company documents were complete when
      // each trip left, so the demo wnioski pass both snapshot gates whatever
      // the live documents look like now. NULL before the trip departs.
      agreementEffectiveAtDeparture: departed ? true : null,
      carrierDocsCompleteAtDeparture: departed ? true : null,
      // No break snapshot: computing it needs the Polish working-day calendar
      // (shared); the migration leaves it NULL on old trips as well.
      breakAnchorAt: null,
      breakDeadlineAt: null,
      // None of the demo trips is cancelled or restored. Written explicitly so
      // a re-run also clears a stamp left by the UI or the stale cron (the
      // status is reset above, and the stamp must follow it).
      cancelledAt: null,
      cancelledById: null,
      cancelReason: null,
      restoredAt: null,
      restoredById: null,
      createdAt: reportedAt,
    };
    await prisma.delegation.upsert({ where: { id: d.id }, create: { id: d.id, ...data }, update: data });
  }
  // OstatnioJezdzilo — the api bumps it on `zjechal`; mirror that here.
  const lastReturn = delegations
    .map((d) => d.actualReturnAt)
    .filter((x): x is Date => x !== null)
    .reduce((a, b) => (a > b ? a : b));
  await prisma.vehicle.update({ where: { id: transferred.id }, data: { lastDroveAt: lastReturn } });

  // ── LEADERLESS: planista3 (no lider) — rejected, cancelled, pending ─────────
  const leaderless = await upsertVehicle(
    LEADERLESS_VEHICLE_PLATE,
    planista3.id,
    LEADERLESS_VEHICLE_AGE_DAYS,
  );
  const l0 = leaderless.createdAt;
  await upsertAssignment({
    id: SEED_IDS.assignLeaderlessCreate,
    vehicleId: leaderless.id,
    plannerId: planista3.id,
    validFrom: l0,
    validTo: null,
    source: PlannerAssignmentSource.create,
    transferId: null,
    actorId: fleet.opiekunId,
  });
  const leaderlessTransfers: SeedTransfer[] = [
    {
      id: SEED_IDS.transferRejected,
      vehicleId: leaderless.id,
      fromPlannerId: planista3.id,
      toPlannerId: planista1.id,
      requestedById: planista3.id,
      status: PlannerTransferStatus.rejected,
      reason: 'Za dużo pojazdów w obsłudze.',
      decisionComment: 'Planista 1 nie ma obecnie wolnych mocy — proszę spróbować za miesiąc.',
      decidedById: admin.id, // planista3 has no lider → admin only (R4)
      decidedAt: plusDays(l0, 4),
      createdAt: plusDays(l0, 3),
    },
    {
      id: SEED_IDS.transferCancelled,
      vehicleId: leaderless.id,
      fromPlannerId: planista3.id,
      toPlannerId: planista2.id,
      requestedById: fleet.opiekunId,
      status: PlannerTransferStatus.cancelled,
      reason: 'Przewoźnik prosi o planistę mówiącego po niemiecku.',
      decisionComment: null,
      decidedById: fleet.opiekunId, // cancelled by its author
      decidedAt: new Date(plusDays(l0, 10).getTime() + 2 * HOUR_MS),
      createdAt: plusDays(l0, 10),
    },
    {
      id: SEED_IDS.transferPendingAdminOnly,
      vehicleId: leaderless.id,
      fromPlannerId: planista3.id,
      toPlannerId: planista1.id,
      requestedById: planista3.id,
      status: PlannerTransferStatus.pending,
      reason: 'Ponowna prośba — planista 1 zwolnił moce.',
      decisionComment: null,
      decidedById: null,
      decidedAt: null,
      createdAt: plusDays(l0, 25),
    },
  ];
  for (const t of leaderlessTransfers) if (await upsertTransfer(t)) transfers++;

  return { vehicles: 2, transfers, delegations: delegations.length };
}

// ─── Output ─────────────────────────────────────────────

type GpsDemoResult = {
  created: number;
  existing: number;
  skipped: string[];
  mountedOn: string | null;
  // `gpsId` written onto an existing device that had none
  idsFilled: number;
  // demo IDs not written because another live device already holds them
  idsTaken: string[];
};

/** Another LIVE device already holds this ID (partial unique "GpsDevice_live_gps_id_key"). */
async function gpsIdTaken(gpsId: string): Promise<boolean> {
  const holder = await prisma.gpsDevice.findFirst({
    where: { gpsId, deletedAt: null },
    select: { id: true },
  });
  return holder !== null;
}

// GPS devices (docs/31 część C) — see SEED_GPS_DEVICES. Runs after the demo
// fleet. Writes only `gps_devices`; vehicles are read, never updated. Ends by
// reporting which seed vehicle carries a device (whoever mounted it — this run,
// an earlier one or the UI).
async function seedGpsDevices(fleet: DemoFleet): Promise<GpsDemoResult> {
  const result: GpsDemoResult = {
    created: 0,
    existing: 0,
    skipped: [],
    mountedOn: null,
    idsFilled: 0,
    idsTaken: [],
  };
  const seedPlates = [DEMO_VEHICLE_PLATE, TRANSFERRED_VEHICLE_PLATE, LEADERLESS_VEHICLE_PLATE];

  for (const d of SEED_GPS_DEVICES) {
    const live = await prisma.gpsDevice.findFirst({
      where: { number: d.number, deletedAt: null },
      select: { id: true, gpsId: true },
    });
    if (live) {
      result.existing += 1;
      // Fill a missing ID only; never overwrite one (`live.gpsId === null`, so
      // the holder found by gpsIdTaken can only be another device).
      if (d.gpsId !== null && live.gpsId === null) {
        if (await gpsIdTaken(d.gpsId)) {
          result.idsTaken.push(d.gpsId);
        } else {
          await prisma.gpsDevice.update({ where: { id: live.id }, data: { gpsId: d.gpsId } });
          result.idsFilled += 1;
        }
      }
      continue;
    }

    let vehicleId: string | null = null;
    if (d.status === GpsDeviceStatus.uzywany) {
      const vehicle = await prisma.vehicle.findUnique({
        where: { carrier_plate_unique: { carrierId: fleet.carrierId, plateNumber: GPS_DEMO_MOUNT_PLATE } },
        select: { id: true, deletedAt: true, gpsDevice: { select: { id: true } } },
      });
      // CHECK gps_device_uzywany_iff_vehicle + the unique vehicleId: mount only
      // on a live vehicle that has no device yet.
      if (!vehicle || vehicle.deletedAt || vehicle.gpsDevice) {
        result.skipped.push(d.number);
        continue;
      }
      vehicleId = vehicle.id;
    }

    const actor = d.actorLogin
      ? await prisma.user.findUniqueOrThrow({ where: { login: d.actorLogin }, select: { id: true } })
      : null;
    let gpsId = d.gpsId;
    if (gpsId !== null && (await gpsIdTaken(gpsId))) {
      result.idsTaken.push(gpsId);
      gpsId = null;
    }
    await prisma.gpsDevice.create({
      data: {
        number: d.number,
        gpsId,
        status: d.status,
        vehicleId,
        notes: d.notes,
        statusChangedAt: plusDays(new Date(), -d.ageDays),
        statusChangedById: actor?.id ?? null,
      },
    });
    result.created += 1;
  }

  // Report only: which of the three seed vehicles carries a device.
  const vehicles = await prisma.vehicle.findMany({
    where: { carrierId: fleet.carrierId, plateNumber: { in: seedPlates } },
    select: { plateNumber: true, gpsDevice: { select: { number: true } } },
  });
  for (const v of vehicles) {
    if (v.gpsDevice) result.mountedOn = `${v.plateNumber} ← ${v.gpsDevice.number}`;
  }
  return result;
}

function printBanner(
  userCount: number,
  configCount: number,
  trailerTypeCount: number,
  teamCount: number,
  transferDemo: { vehicles: number; transfers: number; delegations: number },
  weeklyLimitCount: number,
  stanowiskoRoleCount: number,
  gpsDemo: GpsDemoResult,
): void {
  const vehicleCount = 1 + transferDemo.vehicles;
  const longestLogin = SEED_USERS.reduce((max, u) => Math.max(max, u.login.length), 0);
  const longestEmail = SEED_USERS.reduce((max, u) => Math.max(max, u.email.length), 0);

  console.log('');
  // Never echo the password itself — seed output ends up in CI / container
  // logs. The shared dev password lives in DEV_PASSWORD at the top of this file.
  console.log(`Seeded ${userCount} users (shared dev password — see DEV_PASSWORD in prisma/seed.ts):`);
  for (const u of SEED_USERS) {
    const login = u.login.padEnd(longestLogin, ' ');
    const email = `(${u.email})`.padEnd(longestEmail + 2, ' ');
    const tags = [
      u.lider ? 'lider' : null,
      u.liderLogin ? `lider=${u.liderLogin}` : null,
      u.extraPermissions?.length ? `extra=${u.extraPermissions.join(',')}` : null,
    ].filter(Boolean);
    console.log(`  - ${login}   ${email}   role=${u.role}${tags.length ? ` (${tags.join(', ')})` : ''}`);
  }
  const demoTeam = SEED_TEAMS.find((t) => t.name === DEMO_TEAM_NAME);
  const demoTeamDispatcherCount = demoTeam?.dispatcherLogins.length ?? 0;
  const demoTeamPlannerCount = demoTeam?.plannerLogins.length ?? 0;
  console.log(`Seeded AppConfig:   ${configCount} keys`);
  console.log(`Seeded TrailerType: ${trailerTypeCount} entries`);
  console.log(
    `Seeded Team:        ${teamCount} teams ` +
      `(${DEMO_TEAM_NAME}=${demoTeamDispatcherCount} dyspozytorów + ${demoTeamPlannerCount} planistów + ` +
      `${vehicleCount} pojazdy, ${EMPTY_TEAM_NAME}=pusty; planista3 bez zespołu)`,
  );
  console.log(
    `Seeded Carrier:     2 (${DEMO_CARRIER_USER_LOGIN} z flotą; ${DOCUMENTS_CARRIER_USER_LOGIN} bez floty — docs/25 B6)`,
  );
  console.log(
    `Seeded Vehicle:     ${vehicleCount} demo vehicles (${DEMO_VEHICLE_PLATE}; ` +
      `${TRANSFERRED_VEHICLE_PLATE} przekazany planista1→planista2; ${LEADERLESS_VEHICLE_PLATE} planista3 bez lidera)`,
  );
  console.log(
    `Seeded docs/29:     ${transferDemo.transfers} transfer requests (approved/rejected/cancelled/2×pending), ` +
      `${transferDemo.delegations} delegations on ${TRANSFERRED_VEHICLE_PLATE}`,
  );
  console.log(
    `Seeded WeeklyLimit: ${weeklyLimitCount} rows (ISO years ${WEEKLY_LIMIT_ISO_YEARS.join(', ')}, ` +
      `kmPerDay=${WEEKLY_LIMIT_KM_PER_DAY}, ratePerKm=${WEEKLY_LIMIT_RATE_PER_KM}, ` +
      `kmPerSaturday=${WEEKLY_LIMIT_KM_PER_SATURDAY} on odd Saturdays of the month, else 0)`,
  );
  console.log(
    `Seeded StanowiskoRoleMapping: ${stanowiskoRoleCount} rows ` +
      '(pozostałe stanowiska bez mapowania — admin uzupełnia w /employee/sso)',
  );
  console.log(
    `Seeded GpsDevice:   ${gpsDemo.created} created, ${gpsDemo.existing} already in the registry ` +
      `(uzywany / wolny / serwis; mounted: ${gpsDemo.mountedOn ?? 'none'})` +
      (gpsDemo.skipped.length ? ` — skipped (vehicle missing or already has a device): ${gpsDemo.skipped.join(', ')}` : '') +
      (gpsDemo.idsFilled ? `; ID filled on ${gpsDemo.idsFilled} existing device(s)` : '') +
      (gpsDemo.idsTaken.length
        ? `; ID not set (held by another live device): ${gpsDemo.idsTaken.join(', ')}`
        : ''),
  );
  console.log('');
}

async function main(): Promise<void> {
  const passwordHash = await bcrypt.hash(DEV_PASSWORD, BCRYPT_ROUNDS);
  const userCount = await seedUsers(passwordHash);
  const configCount = await seedAppConfig(prisma);
  const trailerTypeCount = await seedTrailerTypes(prisma);
  // Teams must be seeded after users (dispatchers, planiści) and before the
  // demo fleet (vehicle references the demo team).
  const teamCount = await seedTeams();
  const fleet = await seedDemoFleet();
  // After the users (przewoznik2, opiekun1) it references.
  await seedDocumentsCarrier();
  // After the fleet (carrier / trailer / driver) and the users (planisci, their
  // lider, eksport, weryfikator) it references.
  const transferDemo = await seedPlannerTransferDemo(fleet);
  // After every demo vehicle (it mounts on one and reports on all three) and
  // the users it names as actors.
  const gpsDemo = await seedGpsDevices(fleet);
  const weeklyLimitCount = await seedWeeklyLimits(prisma);
  const stanowiskoRoleCount = await seedStanowiskoRoles(prisma);
  printBanner(
    userCount,
    configCount,
    trailerTypeCount,
    teamCount,
    transferDemo,
    weeklyLimitCount,
    stanowiskoRoleCount,
    gpsDemo,
  );
}

main()
  .catch((err) => {
    console.error('[seed] failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
