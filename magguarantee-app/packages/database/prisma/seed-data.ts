// Shared seed data — used by both the dev/staging seed (prisma/seed.ts) and the
// production one-shot bootstrap (prisma/seed.prod.ts).
//
// This module holds ONLY the reference-data the two seeds have in common:
// AppConfig keys, the TrailerType catalog, the WeeklyLimit placeholders and the
// stanowisko → role mapping the Google SSO reads.
// It deliberately does NOT instantiate a PrismaClient — each seed entrypoint
// owns its own client and passes it into these functions, so a single run never
// opens two clients.
//
// All four functions are idempotent: they upsert on a unique business field
// (config-key / trailer-type-name / (isoYear, isoWeek) / stanowisko-code).
// None of them overwrites an operator-tuned value on a re-run (AppConfig and
// WeeklyLimit are create-only; StanowiskoRoleMapping refreshes only its name).

import { PrismaClient, Role } from '../src/generated';

// ─── App config ─────────────────────────────────────────

export type AppConfigEntry = {
  key: string;
  value: string;
  description: string;
};

// Auth-related runtime config (Phase 1) + business-rule defaults (Phase 2).
// See docs/15-auth-strategy.md and docs/12-database-schema.md "AppConfig".
export const APP_CONFIG_ENTRIES: AppConfigEntry[] = [
  // Phase 1 — auth
  {
    key: 'password_required',
    value: 'true',
    description: 'If true, /auth/login requires login+password before issuing a 2FA code. If false, email-only auth (code-only) is used.',
  },
  {
    key: 'login_code_ttl_seconds',
    value: '600',
    description: '2FA email code lifetime in seconds (10 min).',
  },
  {
    key: 'login_max_attempts',
    value: '5',
    description: 'Max 2FA code attempts before the session is locked.',
  },
  {
    key: 'login_lockout_seconds',
    value: '300',
    description: '2FA lockout duration after max attempts (5 min).',
  },
  // Phase 2 — claim submission window.
  // NOTE: the old `auth_threshold_low` / `auth_threshold_high` config keys were
  // removed 2026-07-24 together with the manual authorization flow. No code read
  // them — the live over-threshold gate is hardcoded in shared `getAuthThreshold`.
  {
    key: 'min_days_to_submit',
    value: '10',
    description: 'Minimum days that must elapse after dateEnd before a claim may be submitted.',
  },
  // Phase 3 — carrier wniosek submission gating (configurable thresholds + per-vehicle cooldown).
  // Replaces the single `min_days_to_submit` gate with an hours-only duration
  // check plus a per-vehicle anti-spam cooldown. `min_days_to_submit` is kept
  // above for backwards compatibility but the api layer no longer reads it.
  {
    // Semantics (2026-05): the gate is now `round(hours/24, 2) >= N` (was
    // strict `> 9` until this release). Bumped from 9 → 10 to align with the
    // "min 10 worked days" product wording shown to carriers in the form.
    key: 'carrier_rounded_days_override_threshold',
    value: '10',
    description:
      'Próg round(hours/24, 2) >= N — carrier może złożyć wniosek, gdy liczba przepracowanych dni (godziny/24, 2 miejsca) jest większa lub równa N.',
  },
  {
    key: 'carrier_vehicle_cooldown_days',
    value: '6',
    description:
      'Cooldown w dniach między złożeniami wniosków na jeden pojazd (dokładnie 144 godziny od createdAt ostatniego wniosku o statusie != ODRZUCONO).',
  },
  // Phase 3 — claim submission deadline window
  {
    key: 'max_days_after_unloading',
    value: '7',
    description:
      'Days — maximum delay after dateEnd within which a carrier may submit a claim. Past this window the form is rejected. Source: Code.gs:6149.',
  },
  // Phase 3 — claim period sanity bounds (UX guards added 2026-05).
  {
    key: 'max_period_days',
    value: '90',
    description:
      'Days — maximum length of a single claim period (dateEnd − dateStart). Carriers occasionally try to bundle a quarter into one wniosek; this caps the period at a contract-realistic quarter.',
  },
  {
    key: 'max_avg_km_per_day',
    value: '2000',
    description:
      'Km/day — sanity cap on `mileage / drivenDays`. Trucks legitimately do up to ~1500 km/day in 2-driver continuous operation; anything beyond ~2000 is almost always a typo or odometer reset.',
  },
  // Kontrola opiekuna / dni poniżej progu (docs/31 §4.4, 2026-11-04). System-
  // wide thresholds, tuned by an admin on the «Ustawienia» screen (docs/31
  // stages 6–7). Also inserted by migration
  // 20261104120000_kontrola_stage1_daily_km_explanation_app_config with
  // ON CONFLICT DO NOTHING — keep key / value / description identical there.
  {
    key: 'kontrola_obsadzenie_min_pct',
    value: '70',
    description:
      'Kontrola (docs/31 A1), % — minimalne obsadzenie: auta z wyjazdem w statusie w_trasie / włączone auta. Poniżej progu — alarm na kafelku „Obsadzenie”.',
  },
  {
    key: 'kontrola_gps_min_pct',
    value: '100',
    description:
      'Kontrola (docs/31 A2), % — minimalny udział włączonych aut z GPS (urządzenie + zatwierdzona umowa GPS). Poniżej progu — alarm na kafelku „Auta z GPS”.',
  },
  {
    key: 'kontrola_postoj_days',
    value: '7',
    description:
      'Kontrola (docs/31 A4, A5), dni kalendarzowe (Europe/Warsaw) od ostatniego zjazdu — auto stojące dłużej niż N dni trafia na listę „Postój > N dni”, a auto na porozumieniu także na listę A5.',
  },
  {
    key: 'km_low_threshold',
    value: '500',
    description:
      'Tablica km (docs/31 §5.2), km — dzień „jechał” z przebiegiem poniżej N w dniu gwarancyjnym to dzień poniżej progu: podświetlenie na tablicach wewnętrznych, wyjaśnienie planisty, kafelek A6 i codzienny e-mail do planisty.',
  },
  // Porozumienie time rules (docs/33 §4.9, 2026-11-06). NOT on the
  // «Ustawienia» screen — changed by SQL; the api keeps its own fallback for a
  // missing row. Also inserted by migration 20261106120000_delegation_time_rules
  // with ON CONFLICT DO NOTHING — keep key / value / description identical there.
  {
    // Read on delegation create; the result is stored as Delegation.lateNotice
    // (decision 21), so a change only affects new delegations.
    key: 'delegation_min_notice_hours',
    value: '48',
    description:
      'Wyjazdy (docs/33 §4.5, porozumienie §3.4), godziny — minimalne wyprzedzenie zgłoszenia wyjazdu: wyjazd zgłoszony mniej niż N godzin przed planowanym wyjazdem (departureAt − reportedAt < N) nie jest objęty gwarancją — formularz wyjazdu ostrzega, wniosek jest zablokowany. Wynik zapisywany na wyjeździe przy zgłoszeniu (lateNotice): zmiana progu działa tylko na nowe wyjazdy.',
  },
  {
    // Read by the stale-delegation auto-cancel cron (docs/33 §4.1).
    key: 'delegation_stale_grace_working_days',
    value: '1',
    description:
      'Wyjazdy (docs/33 §4.1), dni robocze (kalendarz polski) — wyjazd „zgłoszony”, który nie ruszył, jest anulowany automatycznie (zadanie codzienne, rano), gdy po planowanym dniu wyjazdu minie N pełnych dni roboczych (N = 1: wyjazd w piątek → anulowanie we wtorek rano). Nie dotyczy wyjazdów „Załadowany” ani przywróconych przez admina.',
  },
];

// ─── Trailer types (reference catalog) ──────────────────
// myfloat naczepa catalog. `shortCode` intentionally mirrors `name` for this
// 6-entry set (explicit product spec, not a copy error).

export type SeedTrailerType = {
  name: string;
  shortCode: string;
  description: string;
  active: boolean;
};

export const SEED_TRAILER_TYPES: SeedTrailerType[] = [
  { name: 'STD', shortCode: 'STD', description: 'Naczepa standardowa', active: true },
  { name: 'P-MEGA', shortCode: 'P-MEGA', description: 'Naczepa P-Mega', active: true },
  { name: 'MEGA', shortCode: 'MEGA', description: 'Naczepa Mega', active: true },
  { name: 'IZO', shortCode: 'IZO', description: 'Naczepa izotermiczna', active: true },
  { name: 'CHŁO', shortCode: 'CHŁO', description: 'Naczepa chłodnicza', active: true },
  { name: 'COIL', shortCode: 'COIL', description: 'Naczepa coilmulde (rolki stali)', active: true },
];

// ─── Weekly limits (placeholders) ───────────────────────
// Every ISO week of ISO years 2026 and 2027 = 53 + 52 = 105 rows. Admins edit
// through UI. Keyed on the (isoYear, isoWeek) composite unique → idempotent.
// Years are pinned explicitly (rather than "current + next") so the seed
// produces the same 105 rows regardless of when it runs.
//
// The values reproduce what migration 20261029120000_weekly_limits unrolled
// from the former monthly placeholders (24 `monthly_limits` rows for 2026–2027,
// table dropped by 20261030120000_drop_monthly_limits), so a freshly seeded DB
// and a DB seeded before 2026-10-29 and then migrated hold the SAME weeks:
//   - kmPerDay 540, ratePerKm 0.5 on every week;
//   - kmPerSaturday 270 if the week's Saturday is the 1st / 3rd / 5th Saturday
//     of its month (the payouts of the retired "odd Saturday" rule), else 0;
//   - NULL (not configured — pays the same as 0) when that Saturday falls in a
//     calendar year outside WEEKLY_LIMIT_ISO_YEARS. Only 2027-W52 (Saturday
//     01.01.2028): the migration found no monthly row for January 2028 there.
// Plain fake-data values with no business meaning (270 = half of 540), just
// enough to make the feature demoable out of the box.

export const WEEKLY_LIMIT_KM_PER_DAY = '540';
export const WEEKLY_LIMIT_RATE_PER_KM = '0.5';
export const WEEKLY_LIMIT_KM_PER_SATURDAY = '270';
export const WEEKLY_LIMIT_ISO_YEARS = [2026, 2027];

const DAY_MS = 24 * 60 * 60 * 1000;

// ISO-week math on UTC epoch milliseconds only (Date.UTC / getUTC*): UTC has no
// DST, so every day is exactly DAY_MS and the result never depends on the time
// zone of the machine running the seed.

/** Monday of ISO week 1 of `isoYear` (the week holding 4 January), UTC midnight, epoch ms. */
function isoWeekOneMonday(isoYear: number): number {
  const jan4 = Date.UTC(isoYear, 0, 4);
  const isoDow = ((new Date(jan4).getUTCDay() + 6) % 7) + 1; // Mon=1 … Sun=7
  return jan4 - (isoDow - 1) * DAY_MS;
}

/** 52 or 53. */
function isoWeeksInYear(isoYear: number): number {
  return Math.round((isoWeekOneMonday(isoYear + 1) - isoWeekOneMonday(isoYear)) / (7 * DAY_MS));
}

/** Seeded kmPerSaturday for the week starting on `mondayMs` (see the block comment above). */
function seededKmPerSaturday(mondayMs: number): string | null {
  const saturday = new Date(mondayMs + 5 * DAY_MS);
  if (!WEEKLY_LIMIT_ISO_YEARS.includes(saturday.getUTCFullYear())) return null;
  const ordinal = Math.floor((saturday.getUTCDate() - 1) / 7) + 1; // n-th Saturday of its month
  return ordinal % 2 === 1 ? WEEKLY_LIMIT_KM_PER_SATURDAY : '0';
}

// ─── stanowisko → rola (Google SSO, docs/24 §4) ─────────

export type SeedStanowiskoRole = {
  code: string;
  name: string;
  role: Role;
  // Leader flag handed out with `role` (docs/28 §2). Only for roles in
  // `LIDER_ROLES` — CHECK `stanowisko_role_mapping_lider_requires_lider_role`.
  lider: boolean;
};

/**
 * Seed content of `StanowiskoRoleMapping` — 6 of the 17 stanowiska MAGSpace
 * publishes. Only positions whose access is unambiguous are mapped; an admin
 * edits the rest through `/employee/sso`.
 *
 * `lider` is an add-on over the role, not a role of its own (docs/28 §0, §2):
 * `PLANISTA_LIDER` → `planista` + lider, `DYSPOZYTOR_KIEROWNIK` → `dyspozytor`
 * + lider (docs/28 §8 open question 1); every other row is `lider: false`.
 * The DAF (`opiekun`), `pracownik` and `eksport` leaders are granted per person
 * by an admin (`roleOverride` + lider): MAGSpace has no `DAF_LIDER`, and
 * `pracownik` / `eksport` are never derived from a stanowisko at all (below).
 *
 * The eleven codes deliberately left out fall into two groups:
 *
 *   - **Manual approval** — `HANDEL_SPEDYTOR`, `HANDEL_LIDER`,
 *     `HANDEL_KIEROWNIK`, `CONTROLLING`. These hold people with different needs
 *     under one job title (CONTROLLING is two people, one `weryfikator` and one
 *     `pracownik`; a couple of `eksport` users sit among the HANDEL planners).
 *     `pracownik`, `weryfikator` and `eksport` gate wniosek verification and
 *     money, so they are never granted by job title — an admin grants them per
 *     person via `User.roleOverride`.
 *   - **No access** — `KAM`, `KAM_KIEROWNIK`, `KIEROWNIK_ODDZIALU`, `IT`,
 *     `WINDYKACJA`, `ASYSTENT`, `REKRUTER`. The last five need either nothing
 *     or a local `admin` account, and `admin` is never derived from a
 *     stanowisko (docs/24 decision #4).
 *
 * A missing row means the sign-in fails with `SSO_NO_ROLE` and the admins are
 * e-mailed — fail-closed by design, not an oversight.
 *
 * `name` is a snapshot of the Polish label MAGSpace serves so the admin table
 * still reads sensibly while the directory is unreachable; the live value wins
 * whenever `/internal/v1/stanowiska` answers.
 */
export const SEED_STANOWISKO_ROLES: SeedStanowiskoRole[] = [
  { code: 'DYSPOZYTOR', name: 'Dyspozytor', role: Role.dyspozytor, lider: false },
  { code: 'DYSPOZYTOR_KIEROWNIK', name: 'Dyspozytor kierownik', role: Role.dyspozytor, lider: true },
  { code: 'PLANISTA', name: 'Planista', role: Role.planista, lider: false },
  { code: 'PLANISTA_LIDER', name: 'Planista lider', role: Role.planista, lider: true },
  { code: 'PLANISTA_MLODSZY', name: 'Planista młodszy', role: Role.planista, lider: false },
  // The only source of the `opiekun` role.
  { code: 'DAF', name: 'DAF', role: Role.opiekun, lider: false },
];

// ─── Seed functions ─────────────────────────────────────
// Each takes the caller-owned PrismaClient so a single seed run uses one client.

/**
 * CREATE-ONLY since 2026-11-04 (docs/31 §4.4): a missing key is inserted with
 * its default; an existing row is left exactly as it is — `value` AND
 * `description`. The thresholds are tuned on staging / prod by an operator (and
 * from stages 6–7 on the admin «Ustawienia» screen), and `seed:prod` / `seed`
 * re-runs must never reset them. A changed default or description for an
 * existing key therefore ships as an UPDATE in a migration (see
 * 20260518182510_worked_days_threshold_to_10_and_carrier_amount_default), not
 * through this seed. Returns the number of known keys, not the number inserted.
 */
export async function seedAppConfig(prisma: PrismaClient): Promise<number> {
  for (const c of APP_CONFIG_ENTRIES) {
    await prisma.appConfig.upsert({
      where: { key: c.key },
      create: { key: c.key, value: c.value, description: c.description },
      update: {},
    });
  }
  return APP_CONFIG_ENTRIES.length;
}

export async function seedTrailerTypes(prisma: PrismaClient): Promise<number> {
  for (const t of SEED_TRAILER_TYPES) {
    await prisma.trailerType.upsert({
      where: { name: t.name },
      create: {
        name: t.name,
        shortCode: t.shortCode,
        description: t.description,
        active: t.active,
      },
      // Re-sync metadata (shortCode/description) on rerun; flip active back
      // to seed source-of-truth so disabled-then-renabled is deterministic.
      update: {
        shortCode: t.shortCode,
        description: t.description,
        active: t.active,
      },
    });
  }
  return SEED_TRAILER_TYPES.length;
}

export async function seedWeeklyLimits(prisma: PrismaClient): Promise<number> {
  let count = 0;
  for (const isoYear of WEEKLY_LIMIT_ISO_YEARS) {
    const weekOneMonday = isoWeekOneMonday(isoYear);
    const weeks = isoWeeksInYear(isoYear);
    for (let isoWeek = 1; isoWeek <= weeks; isoWeek++) {
      const mondayMs = weekOneMonday + (isoWeek - 1) * 7 * DAY_MS;
      await prisma.weeklyLimit.upsert({
        where: { isoYear_isoWeek: { isoYear, isoWeek } },
        create: {
          isoYear,
          isoWeek,
          kmPerDay: WEEKLY_LIMIT_KM_PER_DAY,
          ratePerKm: WEEKLY_LIMIT_RATE_PER_KM,
          kmPerSaturday: seededKmPerSaturday(mondayMs),
        },
        // Don't overwrite values on rerun — an admin may have tuned the week,
        // or it was unrolled from monthly_limits by the migration.
        update: {},
      });
      count++;
    }
  }
  return count;
}

export async function seedStanowiskoRoles(prisma: PrismaClient): Promise<number> {
  for (const m of SEED_STANOWISKO_ROLES) {
    await prisma.stanowiskoRoleMapping.upsert({
      where: { stanowiskoCode: m.code },
      create: { stanowiskoCode: m.code, stanowiskoName: m.name, role: m.role, lider: m.lider },
      // Don't overwrite the role on rerun — an admin may have re-pointed it
      // through /employee/sso, and the seed must not silently undo that. The
      // display name is refreshed because it is only a cache of MAGSpace's.
      //
      // `lider` is written on CREATE ONLY, for the same reason and one more: if
      // `update` set `lider: true` while an admin had moved the row to a role
      // outside `LIDER_ROLES`, `seed:prod` would crash on CHECK
      // `stanowisko_role_mapping_lider_requires_lider_role` on staging/prod. On
      // databases seeded before docs/28 the flag on PLANISTA_LIDER /
      // DYSPOZYTOR_KIEROWNIK is set by an admin in /employee/sso after L3 (ops
      // step), not by this seed.
      update: { stanowiskoName: m.name },
    });
  }
  return SEED_STANOWISKO_ROLES.length;
}
