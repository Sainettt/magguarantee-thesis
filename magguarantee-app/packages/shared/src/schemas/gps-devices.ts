// «Urządzenia GPS» — the registry of myfloat GPS trackers (docs/31 §6,
// stage 10; docs/13 «GPS devices»; docs/14 §20.9).
//
// A device (`GpsDevice`, table `gps_devices`) has a number, a status
// `uzywany` / `wolny` / `serwis` and — exactly when it is `uzywany` — the
// vehicle it is mounted in (1:1, `GpsDevice.vehicleId` UNIQUE; the DB holds
// `uzywany ⇔ linked` with a CHECK). Devices are myfloat property: every
// opiekun and admin sees the whole registry, there is no carrier scope.
//
// Contracts here:
//   - the device NUMBER rule shared by the registry and the vehicle form
//     (`GpsDeviceNumberSchema`: trim-only normalisation, non-empty, ≤ 32, not
//     the `'UNKNOWN'` placeholder — the DB CHECKs mirror it);
//   - the device ID rule «ID urządzenia» (`GpsDeviceGpsIdSchema`: trimmed,
//     1–64; docs/31 follow-up stage 15/16, 2026-11-05 — the DB CHECKs mirror
//     it). The number stays the identity; the ID is a separate attribute,
//     required when the registry creates a device, nullable otherwise (the
//     stage-9 backfill, devices auto-created from the vehicle form), editable
//     later and never cleared once set;
//   - the number is the identity but NOT frozen: an admin may change it
//     through `PATCH /gps-devices/:id` (`gps_devices.rename`, owner decision
//     2026-11-06); an opiekun edits the ID and the note only (403
//     `GPS_DEVICE_RENAME_FORBIDDEN`). Delegations keep the number they were
//     planned with as plain text (`gpsDeviceNumberAtDeparture`) — a rename
//     does not rewrite history;
//   - the registry request / response shapes;
//   - the machine codes of its errors (`GPS_DEVICE_ERROR`, RFC 7807
//     `extensions.code`), distinct so the web can tell «mounted elsewhere» /
//     «in service» / «duplicate number» / «duplicate ID» / «rename refused»
//     apart (docs/14 §20.13);
//   - `GpsDeviceRefSchema` — the `gpsDevice { id, number, gpsId, status }`
//     block of the vehicle DTOs.

import { z } from 'zod';

import {
  GPS_DEVICE_PLACEHOLDER,
  hasGpsDeviceNumber,
  type GpsDeviceStatusValue,
} from '../domain/gps-effective';
import { IsoDateTimeSchema, UuidSchema } from './common';

// ─── Primitives ──────────────────────────────────────────

/**
 * Mirror of the Prisma `enum GpsDeviceStatus` (keep in lockstep with
 * schema.prisma): `uzywany` (mounted), `wolny` (free, ready to mount),
 * `serwis` (in service, cannot be mounted).
 */
export const GpsDeviceStatusSchema = z.enum(['uzywany', 'wolny', 'serwis']);
export type GpsDeviceStatus = z.infer<typeof GpsDeviceStatusSchema>;

// Compile-time lockstep with the domain union of `gps-effective.ts`.
const _statusLockstep: [GpsDeviceStatus, GpsDeviceStatusValue] extends [
  GpsDeviceStatusValue,
  GpsDeviceStatus,
]
  ? true
  : never = true;
void _statusLockstep;

/** Longest device number (the limit of the vehicle column it replaced, dropped in docs/31 stage 12). */
export const GPS_DEVICE_NUMBER_MAX = 32;

/** Longest registry note. */
export const GPS_DEVICE_NOTES_MAX = 2_000;

/** Human message of the placeholder refusal (400, path = the number field). */
export const GPS_DEVICE_NUMBER_PLACEHOLDER_MESSAGE = `„${GPS_DEVICE_PLACEHOLDER}” nie jest numerem urządzenia GPS`;

/**
 * A device number as the api stores it: `.trim()` and nothing else (inner
 * spaces are part of the number — «4412 553 101»), non-empty, at most
 * {@link GPS_DEVICE_NUMBER_MAX} characters, and not the `'UNKNOWN'`
 * placeholder (exact, case-sensitive — the DB CHECK
 * `gps_device_number_not_placeholder`). A violation is a plain 400.
 */
export const GpsDeviceNumberSchema = z
  .string()
  .trim()
  .min(1, 'Numer urządzenia GPS nie może być pusty')
  .max(GPS_DEVICE_NUMBER_MAX, `Numer urządzenia GPS — maks. ${GPS_DEVICE_NUMBER_MAX} znaków`)
  .refine(hasGpsDeviceNumber, { message: GPS_DEVICE_NUMBER_PLACEHOLDER_MESSAGE });

/** Longest device ID «ID urządzenia» (owner decision 2026-11-05; DB CHECK `gps_device_gps_id_length`). */
export const GPS_DEVICE_GPS_ID_MAX = 64;

/**
 * The device's own ID «ID urządzenia» as the api stores it: `.trim()` (JS
 * trim strips a superset of the ASCII whitespace the DB CHECK
 * `gps_device_gps_id_trimmed_not_blank` refuses at the edges), at least one
 * character — blank after trim is an ERROR, never `null` (the ID cannot be
 * cleared, and the registry create requires it) — at most
 * {@link GPS_DEVICE_GPS_ID_MAX} UTF-16 units (≥ the code points the DB counts,
 * so Zod is never laxer than the DB). Free text otherwise; uniqueness among
 * live devices is case-sensitive (the api answers 409
 * `GPS_DEVICE_GPS_ID_TAKEN`). A violation is a plain 400.
 */
export const GpsDeviceGpsIdSchema = z
  .string()
  .trim()
  .min(1, 'ID urządzenia nie może być puste')
  .max(GPS_DEVICE_GPS_ID_MAX, `ID urządzenia — maks. ${GPS_DEVICE_GPS_ID_MAX} znaków`);

/** `''` / whitespace-only / `null` → `undefined` (create: "no device"). */
function blankToUndefined(v: unknown): unknown {
  if (v === null) return undefined;
  if (typeof v === 'string' && v.trim() === '') return undefined;
  return v;
}

/** `''` / whitespace-only → `null` (PATCH: "clear"); `undefined` stays "not sent". */
function blankToNull(v: unknown): unknown {
  if (typeof v === 'string' && v.trim() === '') return null;
  return v;
}

/**
 * The device number field of `POST /vehicles` (`gpsDeviceNumber`): absent /
 * blank = the vehicle gets no device; a number → the api links it (docs/31
 * §3 п. 19). The stage-10 alias of the old vehicle field was removed in stage
 * 12 — the strict vehicle schemas refuse it as an unrecognized key.
 */
export const VehicleGpsDeviceNumberCreateSchema = z.preprocess(
  blankToUndefined,
  GpsDeviceNumberSchema.optional(),
);

/**
 * The device number field of `PATCH /vehicles/:id`: absent = unchanged;
 * blank / `null` = take the device off (it returns to `wolny`); a number →
 * link that device (replacing the current one, which returns to `wolny`). In
 * multipart an EMPTY `gpsDeviceNumber` part means "clear" (the coercion keeps
 * it, unlike every other empty part).
 */
export const VehicleGpsDeviceNumberUpdateSchema = z.preprocess(
  blankToNull,
  GpsDeviceNumberSchema.nullable().optional(),
);

/** Optional note: trimmed; blank / `null` → `null` (clear); absent → unchanged. */
const NotesInputSchema = z.preprocess(
  (v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v),
  z.string().max(GPS_DEVICE_NOTES_MAX).nullable().optional(),
);

// ─── Vehicle DTO block ───────────────────────────────────

/**
 * The device mounted in a vehicle, as the vehicle DTOs carry it
 * (`VehicleDto.gpsDevice`, `VehicleListItem.gpsDevice`; `null` = none) — every
 * role that sees the number sees the ID too. Also the `extensions.device` of
 * the registry's 409s.
 */
export const GpsDeviceRefSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  /** «ID urządzenia»; `null` = the device has no ID yet. */
  gpsId: z.string().nullable(),
  status: GpsDeviceStatusSchema,
});
export type GpsDeviceRef = z.infer<typeof GpsDeviceRefSchema>;

// ─── Registry: requests ──────────────────────────────────

/**
 * `GET /gps-devices` query: `q` — case-insensitive substring of the number,
 * the ID («ID urządzenia»), the note, the vehicle's plate / side number or the
 * carrier's name;
 * `status` — one status. Both narrow `items` only; `counts` are over the whole
 * live registry.
 */
export const GpsDeviceListQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(64).optional(),
    status: GpsDeviceStatusSchema.optional(),
  })
  .strict();
export type GpsDeviceListQuery = z.infer<typeof GpsDeviceListQuerySchema>;

/**
 * `GET /gps-devices/mountable-vehicles` query: `q` — plate, side number or
 * carrier name (case-insensitive substring); `limit` — 1–200, default 50.
 */
export const MountableVehiclesQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type MountableVehiclesQuery = z.infer<typeof MountableVehiclesQuerySchema>;

/**
 * `POST /gps-devices` — a new device from the registry is always `wolny`; the
 * ID «ID urządzenia» is REQUIRED here (the only place it is).
 */
export const CreateGpsDeviceSchema = z
  .object({
    number: GpsDeviceNumberSchema,
    gpsId: GpsDeviceGpsIdSchema,
    notes: NotesInputSchema,
  })
  .strict();
export type CreateGpsDeviceDto = z.infer<typeof CreateGpsDeviceSchema>;

/** Message of an empty `PATCH /gps-devices/:id` body (400). */
export const GPS_DEVICE_UPDATE_EMPTY_MESSAGE = 'Podaj numer, ID urządzenia lub notatkę do zmiany';

/**
 * `PATCH /gps-devices/:id` — the number, the ID and / or the note. Each key:
 * absent = unchanged.
 *   - `number` — {@link GpsDeviceNumberSchema} (trim, 1–32, not the
 *     placeholder; no `null`). ADMIN only (`gps_devices.rename`, owner
 *     decision 2026-11-06): the api answers 403 `GPS_DEVICE_RENAME_FORBIDDEN`
 *     to anyone else who SENDS the key — even with the current value — so a
 *     client sends it only when it changed. A number another live device has
 *     → 409 `GPS_DEVICE_NUMBER_TAKEN`; a live device's ID → 409
 *     `GPS_DEVICE_NUMBER_IS_GPS_ID`.
 *   - `gpsId` — a trimmed 1–64 text, there is NO `null`: a set ID cannot be
 *     cleared (blank → 400, like `null`); a device without an ID may get one.
 *   - `notes` — blank / `null` = clear.
 * At least one key must be sent (an empty body → 400 with
 * {@link GPS_DEVICE_UPDATE_EMPTY_MESSAGE}). The status is never edited here.
 *
 * A refined object (`ZodEffects`): the field schemas are on
 * `UpdateGpsDeviceSchema.innerType().shape`.
 */
export const UpdateGpsDeviceSchema = z
  .object({
    number: GpsDeviceNumberSchema.optional(),
    gpsId: GpsDeviceGpsIdSchema.optional(),
    notes: NotesInputSchema,
  })
  .strict()
  .refine((d) => d.number !== undefined || d.gpsId !== undefined || d.notes !== undefined, {
    message: GPS_DEVICE_UPDATE_EMPTY_MESSAGE,
  });
export type UpdateGpsDeviceDto = z.infer<typeof UpdateGpsDeviceSchema>;

/** `POST /gps-devices/:id/mount` — `wolny` → `uzywany` in this vehicle; optional note. */
export const MountGpsDeviceSchema = z
  .object({
    vehicleId: UuidSchema,
    notes: NotesInputSchema,
  })
  .strict();
export type MountGpsDeviceDto = z.infer<typeof MountGpsDeviceSchema>;

/** Where an unmounted device goes. */
export const GpsDeviceUnmountTargetSchema = z.enum(['wolny', 'serwis']);
export type GpsDeviceUnmountTarget = z.infer<typeof GpsDeviceUnmountTargetSchema>;

/** `POST /gps-devices/:id/unmount` — `uzywany` → `wolny` | `serwis`; optional note. */
export const UnmountGpsDeviceSchema = z
  .object({
    to: GpsDeviceUnmountTargetSchema,
    notes: NotesInputSchema,
  })
  .strict();
export type UnmountGpsDeviceDto = z.infer<typeof UnmountGpsDeviceSchema>;

/** `POST /gps-devices/:id/serwis` and `/wolny` — optional note; the body may be empty. */
export const GpsDeviceTransitionSchema = z
  .object({ notes: NotesInputSchema })
  .strict()
  .default({});
export type GpsDeviceTransitionDto = z.infer<typeof GpsDeviceTransitionSchema>;

// ─── Registry: responses ─────────────────────────────────

/** A carrier on a registry row: id + display name (user name → firma → login). */
const GpsCarrierRefSchema = z.object({ id: UuidSchema, name: z.string() });

/** The vehicle a device is mounted in. `active = false` — a wyłączona vehicle keeps its device (docs/31 §3 п. 28). */
export const GpsDeviceVehicleSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  active: z.boolean(),
  carrier: GpsCarrierRefSchema,
});
export type GpsDeviceVehicle = z.infer<typeof GpsDeviceVehicleSchema>;

/** One registry row (`GET /gps-devices` item and every mutation's answer). */
export const GpsDeviceDtoSchema = z.object({
  id: UuidSchema,
  number: z.string(),
  /** «ID urządzenia»; `null` = no ID yet (backfilled / created from the vehicle form). */
  gpsId: z.string().nullable(),
  status: GpsDeviceStatusSchema,
  notes: z.string().nullable(),
  /** Set exactly when `status = uzywany`. */
  vehicle: GpsDeviceVehicleSchema.nullable(),
  /**
   * The vehicle holds a live, approved umowa GPS scan (expired still counts,
   * docs/31 §3 п. 26) — without it the vehicle does not count to «Auta z GPS»
   * (A2). `false` without a vehicle.
   */
  hasApprovedGpsContract: z.boolean(),
  /** Last status change. */
  statusChangedAt: IsoDateTimeSchema,
  /** Who changed the status last; `null` = «system» (the stage-9 backfill / a deleted user). */
  statusChangedBy: z.object({ id: UuidSchema, name: z.string() }).nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type GpsDeviceDto = z.infer<typeof GpsDeviceDtoSchema>;

/** Live devices per status — over the WHOLE registry, not the filtered list. */
export const GpsDeviceCountsSchema = z.object({
  uzywany: z.number().int().nonnegative(),
  wolny: z.number().int().nonnegative(),
  serwis: z.number().int().nonnegative(),
});
export type GpsDeviceCounts = z.infer<typeof GpsDeviceCountsSchema>;

/** `GET /gps-devices`. Items sorted by number ↑. */
export const GpsDeviceListResponseSchema = z.object({
  items: z.array(GpsDeviceDtoSchema),
  counts: GpsDeviceCountsSchema,
});
export type GpsDeviceListResponse = z.infer<typeof GpsDeviceListResponseSchema>;

/** A vehicle a device may be mounted in (live, włączony, carrier aktywny, no device). */
export const MountableVehicleDtoSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  carrier: GpsCarrierRefSchema,
  /** Approved umowa GPS on file — without it the mount is allowed, the web shows a hint (§20.9.2). */
  hasApprovedGpsContract: z.boolean(),
});
export type MountableVehicleDto = z.infer<typeof MountableVehicleDtoSchema>;

/** `GET /gps-devices/mountable-vehicles`. Sorted by plate ↑. */
export const MountableVehiclesResponseSchema = z.object({
  items: z.array(MountableVehicleDtoSchema),
});
export type MountableVehiclesResponse = z.infer<typeof MountableVehiclesResponseSchema>;

// ─── Errors ──────────────────────────────────────────────

/**
 * Machine codes of the registry and of the vehicle form's device link (RFC
 * 7807 `extensions.code`). The 409 bodies also carry `extensions.device`
 * (`GpsDeviceRef` — `{ id, number, gpsId, status }`) and, where a vehicle is
 * involved, `extensions.vehicle` (`{ id, plateNumber, sideNumber }` — the side
 * number added 2026-11-05, docs/32; `null` when unset). A 409 born from a
 * unique-index race (Prisma P2002) carries the code only — the holder cannot
 * be read inside the aborted transaction.
 */
export const GPS_DEVICE_ERROR = {
  /** 409 — a live device already has this number (registry create / admin rename; vehicle form race). */
  numberTaken: 'GPS_DEVICE_NUMBER_TAKEN',
  /**
   * 409 — a live device already has this ID «ID urządzenia» (registry create /
   * edit; exact, case-sensitive). `extensions.device` = the holder (not on the
   * P2002 race path).
   */
  gpsIdTaken: 'GPS_DEVICE_GPS_ID_TAKEN',
  /**
   * 409 — the vehicle form's `gpsDeviceNumber` matches no live device by
   * NUMBER but equals a live device's ID: the api refuses to auto-create a
   * device whose number is someone's ID. `extensions.device` = the device that
   * holds the ID (pick it by its number). A number match always wins. Also
   * the admin rename (`PATCH /gps-devices/:id` with `number`) to a text that
   * is a live device's ID — that device's own included (2026-11-06).
   */
  numberIsGpsId: 'GPS_DEVICE_NUMBER_IS_GPS_ID',
  /**
   * 403 — `PATCH /gps-devices/:id` carries `number` but the caller lacks
   * `gps_devices.rename` (admin only, owner decision 2026-11-06). Refused
   * before anything is read or written; no `extensions.device`.
   */
  renameForbidden: 'GPS_DEVICE_RENAME_FORBIDDEN',
  /** 409 — the device is mounted in another vehicle (vehicle form / mount). */
  mountedElsewhere: 'GPS_DEVICE_MOUNTED_ELSEWHERE',
  /** 409 — the device is in service, it cannot be mounted. */
  inService: 'GPS_DEVICE_IN_SERVICE',
  /** 409 — the transition needs a free device but this one is mounted («Zdejmij» first). */
  notFree: 'GPS_DEVICE_NOT_FREE',
  /** 409 — the target vehicle already has a device. */
  vehicleHasDevice: 'GPS_DEVICE_VEHICLE_HAS_DEVICE',
  /** 422 — unmount of a device that is not mounted. */
  notMounted: 'GPS_DEVICE_NOT_MOUNTED',
  /** 409 — a mounted device cannot be deleted («Zdejmij» first). */
  deleteForbiddenState: 'GPS_DEVICE_DELETE_FORBIDDEN_STATE',
  /** 422 — the target vehicle is missing, deleted, wyłączony or its carrier is not aktywny. */
  vehicleNotMountable: 'GPS_DEVICE_VEHICLE_NOT_MOUNTABLE',
} as const;
export type GpsDeviceErrorCode = (typeof GPS_DEVICE_ERROR)[keyof typeof GPS_DEVICE_ERROR];

/** Human fallbacks (the web localises by code). */
export const GPS_DEVICE_ERROR_MESSAGES: Readonly<Record<GpsDeviceErrorCode, string>> = {
  GPS_DEVICE_NUMBER_TAKEN: 'Urządzenie o tym numerze już istnieje.',
  GPS_DEVICE_GPS_ID_TAKEN: 'Urządzenie o tym ID już istnieje.',
  GPS_DEVICE_NUMBER_IS_GPS_ID:
    'Wpisany tekst to ID innego urządzenia, a nie jego numer. Wybierz urządzenie z listy — w tym polu zapisuje się numer.',
  GPS_DEVICE_RENAME_FORBIDDEN: 'Tylko administrator może zmienić numer urządzenia.',
  GPS_DEVICE_MOUNTED_ELSEWHERE:
    'Urządzenie jest zamontowane w innym pojeździe. Zdejmij je najpierw w „Urządzenia GPS”.',
  GPS_DEVICE_IN_SERVICE:
    'Urządzenie jest w serwisie. Zmień jego status w „Urządzenia GPS”.',
  GPS_DEVICE_NOT_FREE: 'Urządzenie jest zamontowane w pojeździe — najpierw je zdejmij.',
  GPS_DEVICE_VEHICLE_HAS_DEVICE: 'Pojazd ma już zamontowane urządzenie GPS.',
  GPS_DEVICE_NOT_MOUNTED: 'Urządzenie nie jest zamontowane w żadnym pojeździe.',
  GPS_DEVICE_DELETE_FORBIDDEN_STATE:
    'Nie można usunąć zamontowanego urządzenia — najpierw je zdejmij.',
  GPS_DEVICE_VEHICLE_NOT_MOUNTABLE:
    'W tym pojeździe nie można zamontować urządzenia (pojazd usunięty, wyłączony lub przewoźnik nieaktywny).',
};
