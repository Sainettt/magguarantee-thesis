// Kontrola opiekuna + admin «Ustawienia» — HTTP wire contracts (docs/31 §4,
// §3 п. 27; docs/14 §20.3, §20.10, §20.13; 2026-11-04).
//
//   - GET /opiekun/kontrola            — `KontrolaQuerySchema` → `KontrolaResponse`
//   - GET /settings/kontrola           — `KontrolaSettingsDto`
//   - PUT /settings/kontrola           — `UpdateKontrolaSettingsSchema` → `KontrolaSettingsDto`
//
// The Kontrola response is produced by the pure aggregator
// `computeKontrola` (`../domain/kontrola.ts`); the api only loads its inputs.
//
// Numbers, not percentages: a ratio travels as `count` / `total` plus the raw
// `ratio` (`count / total`, `null` when `total = 0`) and the `alarm` flag the
// api already decided on that raw ratio (`count / total < pct / 100`). The web
// renders `Math.floor(ratio * 100)` and the threshold text from `thresholds`
// (docs/14 §20.6) — so 69.6 % is shown as «69 %» with the alarm, never «70 %».

import { z } from 'zod';

import {
  KONTROLA_FILTER_NONE,
  KONTROLA_RANGES,
  type KontrolaThresholds,
} from '../constants/kontrola';
import {
  IsoDateSchema,
  IsoDateTimeSchema,
  IsoWeekKeySchema,
  UuidSchema,
} from './common';
import { GuaranteeWatchdogStatusSchema } from './guarantee-watchdog';
import {
  DailyKmExplanationDtoSchema,
  VehicleLifecycleStatusSchema,
} from './vehicles';

// ─── Query — GET /opiekun/kontrola ───────────────────────

/** One person's id, or `none` (`KONTROLA_FILTER_NONE`) for the «Bez …» bucket. */
const IdOrNoneSchema = z.union([UuidSchema, z.literal(KONTROLA_FILTER_NONE)]);

/**
 * Query of `GET /opiekun/kontrola` (docs/14 §20.3 «Общие правила»). All
 * optional; `week` defaults to the current ISO week in Europe/Warsaw. The
 * search box (`q`) and the comparison sort (`sort`) are web-local — not sent.
 *
 *  - `carrier`  — one carrier (`Carrier.id`); an opiekun gets 403 for a carrier
 *                 that is not his;
 *  - `planista` — one planista (`Vehicle.plannerId`, the live pointer) or
 *                 `none` (vehicles without a planista);
 *  - `opiekun`  — admin only (403 for an opiekun): one opiekun or `none`;
 *  - `week`     — `YYYY-Www`, the week of A6 and of the planista rating.
 */
export const KontrolaQuerySchema = z
  .object({
    carrier: UuidSchema.optional(),
    planista: IdOrNoneSchema.optional(),
    opiekun: IdOrNoneSchema.optional(),
    week: IsoWeekKeySchema.optional(),
  })
  .strict();
export type KontrolaQuery = z.infer<typeof KontrolaQuerySchema>;

// ─── Building blocks ─────────────────────────────────────

/** The four thresholds as read from `app_config` (any non-negative integer). */
export const KontrolaThresholdsSchema = z.object({
  obsadzenieMinPct: z.number().int().nonnegative(),
  gpsMinPct: z.number().int().nonnegative(),
  postojDays: z.number().int().nonnegative(),
  kmLowThreshold: z.number().int().nonnegative(),
}) satisfies z.ZodType<KontrolaThresholds>;

/**
 * A1 / A2 / A3 — `count` of `total` «włączone» vehicles. `ratio` = raw
 * `count / total` (`null` when `total = 0`); `alarm` = `count / total <
 * pct / 100` for A1 / A2 (always `false` for A3, which has no threshold, and
 * when `total = 0`).
 */
export const KontrolaRatioSchema = z.object({
  count: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  ratio: z.number().min(0).max(1).nullable(),
  alarm: z.boolean(),
});
export type KontrolaRatio = z.infer<typeof KontrolaRatioSchema>;

/** Carrier reference: `name` is the display name (user name → firma → login). */
export const KontrolaCarrierRefSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string(),
});
export type KontrolaCarrierRef = z.infer<typeof KontrolaCarrierRefSchema>;

/** A staff user (planista / opiekun): `name` is the display name (name → login). */
export const KontrolaPersonRefSchema = z.object({
  id: UuidSchema,
  name: z.string(),
});
export type KontrolaPersonRef = z.infer<typeof KontrolaPersonRefSchema>;

/**
 * The ISO week of A6 and of the planista rating.
 * `kmFilledThrough` — the latest day of the week that has at least one km-board
 * mark (`vehicle_daily_km`, any state, the whole fleet — the weryfikator fills
 * it for every vehicle); `null` = the week has no mark yet, i.e. «Weryfikator
 * nie uzupełnił jeszcze przebiegów» (docs/14 §20.4): A6 shows «—», not «0».
 * A date before `end` on a past week = partially filled.
 */
export const KontrolaWeekSchema = z.object({
  key: z.string(),
  /** Monday, `YYYY-MM-DD`. */
  start: IsoDateSchema,
  /** Sunday, `YYYY-MM-DD`. */
  end: IsoDateSchema,
  /** The current ISO week in Europe/Warsaw. */
  isCurrent: z.boolean(),
  kmFilledThrough: IsoDateSchema.nullable(),
});
export type KontrolaWeek = z.infer<typeof KontrolaWeekSchema>;

/**
 * A1–A6 over a set of vehicles — the totals of the (filtered) view and, per
 * carrier, the comparison row. `vehicles` = «włączone» (the denominator).
 *  - `postoj`    — A4 «Postój > N dni», vehicles;
 *  - `porPostoj` — A5 «Porozumienie, postój > N dni», vehicles; `violated` =
 *                  of them with the watchdog state `violated` («po terminie»);
 *  - `ponizej`   — A6 «Dni poniżej progu» of `week`, (vehicle, day) pairs;
 *                  `unexplained` = without a planista's explanation.
 */
export const KontrolaMetricsSchema = z.object({
  vehicles: z.number().int().nonnegative(),
  obsadzenie: KontrolaRatioSchema,
  gps: KontrolaRatioSchema,
  porozumienie: KontrolaRatioSchema,
  postoj: z.object({ count: z.number().int().nonnegative() }),
  porPostoj: z.object({
    count: z.number().int().nonnegative(),
    violated: z.number().int().nonnegative(),
  }),
  ponizej: z.object({
    days: z.number().int().nonnegative(),
    unexplained: z.number().int().nonnegative(),
  }),
});
export type KontrolaMetrics = z.infer<typeof KontrolaMetricsSchema>;

/**
 * One row of «Przewoźnicy — porównanie» (docs/14 §20.3.5). `opiekun` is present
 * for admin only (`null` = carrier without an opiekun), absent for an opiekun.
 */
export const KontrolaComparisonRowSchema = KontrolaMetricsSchema.extend({
  carrier: KontrolaCarrierRefSchema,
  opiekun: KontrolaPersonRefSchema.nullable().optional(),
});
export type KontrolaComparisonRow = z.infer<typeof KontrolaComparisonRowSchema>;

/** Vehicle identity of a list row (+ its carrier and CURRENT planista). */
const KontrolaVehicleRowBaseSchema = z.object({
  vehicleId: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  carrier: KontrolaCarrierRefSchema,
  /** `Vehicle.plannerId` (live pointer, docs/29); `null` = «Bez planisty». */
  planner: KontrolaPersonRefSchema.nullable(),
});

/**
 * A4 row (docs/14 §20.3.3). `daysSinceReturn` — calendar days (Europe/Warsaw)
 * of the lifecycle idle clock; `anchorAt` — the day it counts from: the last
 * zjazd (`anchorSource = 'zjechal'`, the only source since 2026-11-12 — a
 * vehicle that never returned is `bez_wyjazdu` and never in A4).
 * `lifecycleStatus` — the `<VehicleStatusBadge>` bucket. `porozumienie` — the
 * vehicle is also «na porozumieniu» (it is in A5 too).
 */
export const KontrolaPostojRowSchema = KontrolaVehicleRowBaseSchema.extend({
  daysSinceReturn: z.number().int().nonnegative(),
  anchorAt: IsoDateSchema,
  anchorSource: z.enum(['zjechal']),
  lifecycleStatus: VehicleLifecycleStatusSchema,
  porozumienie: z.boolean(),
});
export type KontrolaPostojRow = z.infer<typeof KontrolaPostojRowSchema>;

/**
 * Live Guarantee Watchdog state of an A5 row — the same computation as
 * `GET /guarantee-compliance` (`deadlineAt` / `daysLeft` in Polish working
 * days, «dni rob.»). `deadlineAt` / `daysLeft` are `null` when the watchdog
 * has no running counter for the vehicle (`state = 'inactive'`: no anchor).
 */
export const KontrolaWatchdogSchema = z.object({
  state: GuaranteeWatchdogStatusSchema,
  deadlineAt: IsoDateSchema.nullable(),
  daysLeft: z.number().int().nullable(),
});
export type KontrolaWatchdog = z.infer<typeof KontrolaWatchdogSchema>;

/** A5 row (docs/14 §20.3.2) — an A4 row «na porozumieniu» plus the watchdog countdown. */
export const KontrolaPorPostojRowSchema = KontrolaPostojRowSchema.extend({
  watchdog: KontrolaWatchdogSchema,
});
export type KontrolaPorPostojRow = z.infer<typeof KontrolaPorPostojRowSchema>;

/**
 * A6 row (docs/14 §20.3.1) — one (vehicle, day) «poniżej progu»: a `drove`
 * mark with `km < kmLowThreshold` on a guarantee day of `week`, classified
 * exactly like the km board (`isLowKmDay` over `guaranteeDaysOf`).
 */
export const KontrolaLowKmDayRowSchema = KontrolaVehicleRowBaseSchema.extend({
  date: IsoDateSchema,
  /** Fractional, one decimal (docs/34 decisions 3, 10). */
  km: z.number().nonnegative(),
  explanation: DailyKmExplanationDtoSchema.nullable(),
});
export type KontrolaLowKmDayRow = z.infer<typeof KontrolaLowKmDayRowSchema>;

/**
 * «Planiści — tydzień» (docs/31 §3 п. 13; docs/14 §20.3.4). One row per
 * planista with «włączone» vehicles in the view; `planner = null` is the
 * «Bez planisty» group (vehicles without a planista), always last.
 * `vehicles` — his vehicles in the view; `days` / `unexplained` — A6 of `week`.
 */
export const KontrolaPlanistaRowSchema = z.object({
  planner: KontrolaPersonRefSchema.nullable(),
  vehicles: z.number().int().nonnegative(),
  days: z.number().int().nonnegative(),
  unexplained: z.number().int().nonnegative(),
});
export type KontrolaPlanistaRow = z.infer<typeof KontrolaPlanistaRowSchema>;

/**
 * Options of the filter selects, over the caller's WHOLE scope (not narrowed
 * by the current filters): aktywny carriers, the planiści of their «włączone»
 * vehicles, and — admin only (`null` for an opiekun) — the opiekunowie of
 * those carriers. «Bez planisty» / «Bez opiekuna» (`none`) are not listed.
 */
export const KontrolaFilterOptionsSchema = z.object({
  carriers: z.array(KontrolaCarrierRefSchema),
  planisci: z.array(KontrolaPersonRefSchema),
  opiekunowie: z.array(KontrolaPersonRefSchema).nullable(),
});
export type KontrolaFilterOptions = z.infer<typeof KontrolaFilterOptionsSchema>;

// ─── Response — GET /opiekun/kontrola ────────────────────

/**
 * `GET /opiekun/kontrola` (docs/31 §4; docs/14 §20.13). Scope: opiekun → his
 * carriers, admin → all. Vehicles of a carrier that is not `aktywny` or is
 * deleted are excluded everywhere (docs/31 §3 п. 23), as are deactivated /
 * deleted vehicles: every metric is over «włączone» vehicles (docs/31 §2).
 *
 *  - `thresholds` — the four `app_config` values (web formats them, §20.6);
 *  - `week`       — the A6 week and the «data filled through» signal;
 *  - `totals`     — A1–A6 of the filtered view;
 *  - `comparison` — one row per carrier of the view (aktywny; with a planista
 *                   filter only carriers that have his vehicles), worst
 *                   `obsadzenie` first, carriers without vehicles last;
 *  - `lists`      — A6 (`ponizej`, km ↑), A5 (`porPostoj`, by urgency),
 *                   A4 (`postoj`, postój ↓);
 *  - `rating`     — «Planiści — tydzień», days ↓, «Bez planisty» last;
 *  - `filterOptions` — see {@link KontrolaFilterOptionsSchema};
 *  - `freeGpsDevices` — «Wolne urządzenia» (A2 footer): live `wolny`
 *                   devices of the whole registry (docs/31 stage 10; no
 *                   carrier scope — devices are myfloat property). The api
 *                   always sends a number since stage 10; `null` stays in the
 *                   type for a client of the stage-6 contract.
 */
export const KontrolaResponseSchema = z.object({
  thresholds: KontrolaThresholdsSchema,
  week: KontrolaWeekSchema,
  totals: KontrolaMetricsSchema,
  comparison: z.array(KontrolaComparisonRowSchema),
  lists: z.object({
    ponizej: z.array(KontrolaLowKmDayRowSchema),
    porPostoj: z.array(KontrolaPorPostojRowSchema),
    postoj: z.array(KontrolaPostojRowSchema),
  }),
  rating: z.array(KontrolaPlanistaRowSchema),
  filterOptions: KontrolaFilterOptionsSchema,
  freeGpsDevices: z.number().int().nonnegative().nullable(),
});
export type KontrolaResponse = z.infer<typeof KontrolaResponseSchema>;

// ─── Admin «Ustawienia» — GET / PUT /settings/kontrola ───

/** Messages of the threshold fields (docs/14 §20.10 — the web shows its own i18n text). */
export const KONTROLA_SETTINGS_INTEGER_MESSAGE = 'Podaj liczbę całkowitą';

function rangeMessage(min: number, max: number): string {
  return `Wartość od ${min} do ${max}`;
}

/** A number or a numeric string (form inputs) → number; anything else is left to fail. */
function numericInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? value : Number(trimmed);
}

function thresholdField(field: keyof KontrolaThresholds) {
  const { min, max } = KONTROLA_RANGES[field];
  return z.preprocess(
    numericInput,
    z
      .number({
        required_error: KONTROLA_SETTINGS_INTEGER_MESSAGE,
        invalid_type_error: KONTROLA_SETTINGS_INTEGER_MESSAGE,
      })
      .int(KONTROLA_SETTINGS_INTEGER_MESSAGE)
      .min(min, rangeMessage(min, max))
      .max(max, rangeMessage(min, max)),
  );
}

/**
 * Body of `PUT /settings/kontrola` — all four thresholds (a full replace; the
 * form always sends all four), integers within {@link KONTROLA_RANGES}:
 * `obsadzenieMinPct` / `gpsMinPct` 1–100 %, `postojDays` 1–60 days,
 * `kmLowThreshold` 1–2000 km. Numeric strings are accepted (form inputs);
 * `.strict()` — an unknown key is a 400.
 */
export const UpdateKontrolaSettingsSchema = z
  .object({
    obsadzenieMinPct: thresholdField('obsadzenieMinPct'),
    gpsMinPct: thresholdField('gpsMinPct'),
    postojDays: thresholdField('postojDays'),
    kmLowThreshold: thresholdField('kmLowThreshold'),
  })
  .strict();
export type UpdateKontrolaSettingsDto = z.infer<typeof UpdateKontrolaSettingsSchema>;

/**
 * The last successful `PUT /settings/kontrola` — read from the audit log (no
 * «who» column on `app_config`). `by = null` when the user no longer exists.
 */
export const KontrolaSettingsChangeSchema = z.object({
  at: IsoDateTimeSchema,
  by: z
    .object({ id: UuidSchema, login: z.string(), name: z.string().nullable() })
    .nullable(),
});
export type KontrolaSettingsChange = z.infer<typeof KontrolaSettingsChangeSchema>;

/**
 * Response of `GET` and `PUT /settings/kontrola`: the values in force
 * (`values`, what every reader uses — a missing / unparsable row already
 * replaced by its default), the defaults (`KONTROLA_DEFAULTS`, «Domyślnie:
 * {value}»), and the last change (`null` = never changed through the API).
 */
export const KontrolaSettingsDtoSchema = z.object({
  values: KontrolaThresholdsSchema,
  defaults: KontrolaThresholdsSchema,
  lastChange: KontrolaSettingsChangeSchema.nullable(),
});
export type KontrolaSettingsDto = z.infer<typeof KontrolaSettingsDtoSchema>;
