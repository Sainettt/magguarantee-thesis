import { BadRequestException } from '@nestjs/common';

/**
 * Coercion of `multipart/form-data` text fields into the typed shape the
 * Vehicle Zod schemas expect.
 *
 * Background: in a multipart request every non-file part arrives as a plain
 * string (`'true'`, `'2024'`, `'["DE","FR"]'`). The Zod schemas
 * (`CreateVehicleSchema` / `UpdateVehicleSchema`) are strict and typed
 * (`z.boolean()`, `z.number()`, `z.array(...)`). We therefore normalise the
 * raw `req.body` bag here BEFORE handing it to the `ZodValidationPipe`.
 *
 * ── Encoding contract for web (mirror exactly) ───────────
 *  - booleans  → the literal strings `'true'` / `'false'`
 *  - numbers   → numeric strings (`'0.85'`)
 *  - arrays    → a JSON-encoded string, e.g. `wasteCountries='["DE","FR"]'`
 *                (`wasteCountries`, `removeAttachmentIds`)
 *  - strings   → as-is
 *  - omitted   → omit the part entirely (an empty part is treated as omitted)
 *  - EXCEPT `gpsDeviceNumber` (docs/31 stage 10): an empty part is KEPT and
 *    means "take the device off" on PATCH (the schema turns it into `null`;
 *    on POST it means "no device").
 *  - EXCEPT `plannerId` / `dispatchTeamId` (2026-11-13, stage A): an empty
 *    part — and `null` in a JSON body — is `null` («Bez planisty / zespołu
 *    (na razie)»); multipart has no other way to send `null`. See
 *    NULLABLE_ID_FIELDS.
 *  - EXCEPT a REMOVED field (docs/31 stage 12): passed through AS SENT — an
 *    empty part, or `null` in a JSON body (JSON bodies take this path too),
 *    included — so the strict schema refuses the key (400
 *    `unrecognized_keys`); the coercion must not hide a stale client.
 *  - EXCEPT an IGNORED legacy field (2026-11-12): dropped whatever its value,
 *    so it never reaches the strict schema — see IGNORED_LEGACY_FIELDS.
 */

/** Field names that must be parsed as booleans. */
const BOOLEAN_FIELDS = [
  'active',
  'certificateL',
  'fuelCard',
  'gb',
  'it',
  'fr',
  'agreement',
  'ratesPlusTolls',
  'wasteAllowed',
  'adr',
] as const;

/** Field names that must be parsed as numbers. */
const NUMBER_FIELDS = [
  'rateDe',
  'rateUe',
  'rateExport',
  'rateImport',
] as const;

/**
 * Text fields whose EMPTY part is a value ("clear"), not "not provided" — the
 * Zod schema decides what blank means for them.
 */
const CLEARABLE_TEXT_FIELDS = ['gpsDeviceNumber'] as const;

/**
 * Id fields whose EMPTY part (or JSON `null`) is the value `null` — the
 * explicit «na razie brak» of the vehicle form (docs/14 §7.9.22 A, decisions
 * 2026-11-13): POST — the vehicle is created without a planista / team; PATCH
 * — `dispatchTeamId: null` clears the team in the manual mode, `plannerId:
 * null` is a no-op on a vehicle without a planista and a 422 on one with a
 * planista (service). A form opened before stage A never sends an empty part
 * for them (it drops blank values), so the reading is safe for stale tabs.
 */
const NULLABLE_ID_FIELDS: readonly string[] = ['plannerId', 'dispatchTeamId'];

/**
 * Fields the vehicle schemas no longer accept. Listed ONLY so an empty part /
 * a JSON `null` still reaches Zod and is refused as an unrecognized key (any
 * other value reaches it anyway). History: `gpsMobilePhone` — the old vehicle
 * column of the GPS device number, dropped in docs/31 stage 12 (the number is
 * `gpsDeviceNumber` / `gpsDevice.number`; a stage-10 client sent `null` / an
 * empty value to clear the device, which must now fail loudly, not no-op).
 */
const REMOVED_FIELDS: readonly string[] = ['gpsMobilePhone'];

/**
 * Fields the vehicle schemas no longer accept but which are DROPPED silently —
 * not refused — whatever the value (a date, a malformed date, an empty part,
 * `null`). `gpsExpiresAt` / `agreementExpiresAt` were the expiry parts of the
 * umowa GPS / porozumienie files; vehicle documents have no expiry since
 * 2026-11-12 (`DOCUMENT_EXPIRY_RULE.vehicle` = `none`). Unlike REMOVED_FIELDS
 * the date never changed what the request does, so a form that still sends it
 * must keep saving: stale tabs after the 2026-11 release — remove later (then
 * the strict schemas answer 400 `unrecognized_keys`, like any unknown key).
 */
const IGNORED_LEGACY_FIELDS: readonly string[] = ['gpsExpiresAt', 'agreementExpiresAt'];

/** Field names that must be parsed as JSON arrays. */
const ARRAY_FIELDS = [
  'wasteCountries',
  'adrClasses',
  'removeAttachmentIds',
] as const;

/**
 * Normalises a raw multipart body into a JSON-shaped object ready for Zod.
 * Throws 400 on a malformed scalar (non-boolean string, non-numeric string,
 * invalid JSON array) — these are client encoding errors.
 */
export function coerceVehicleMultipartBody(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    // stale tabs after the 2026-11 release — remove later (IGNORED_LEGACY_FIELDS).
    if (IGNORED_LEGACY_FIELDS.includes(key)) continue;
    // A removed field goes to Zod as sent, whatever the value (see
    // REMOVED_FIELDS) — the strict schema refuses the key.
    if (REMOVED_FIELDS.includes(key)) {
      out[key] = value;
      continue;
    }
    // An empty part means "field not provided" — drop it so `.optional()`
    // and `.default()` behave the same as in a JSON request. A clearable text
    // field keeps its empty part (see CLEARABLE_TEXT_FIELDS).
    if (value === '' && (CLEARABLE_TEXT_FIELDS as readonly string[]).includes(key)) {
      out[key] = '';
      continue;
    }
    if ((value === '' || value === null) && NULLABLE_ID_FIELDS.includes(key)) {
      out[key] = null;
      continue;
    }
    if (value === undefined || value === null || value === '') continue;

    if ((BOOLEAN_FIELDS as readonly string[]).includes(key)) {
      out[key] = parseBoolean(key, value);
    } else if ((NUMBER_FIELDS as readonly string[]).includes(key)) {
      out[key] = parseNumber(key, value);
    } else if ((ARRAY_FIELDS as readonly string[]).includes(key)) {
      out[key] = parseArray(key, value);
    } else {
      // Plain string passthrough (carrierId, plateNumber, notes, …).
      out[key] = value;
    }
  }

  return out;
}

function parseBoolean(field: string, value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException(
    `Pole '${field}' musi być wartością logiczną ('true' lub 'false')`,
  );
}

function parseNumber(field: string, value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  throw new BadRequestException(`Pole '${field}' musi być liczbą`);
}

function parseArray(field: string, value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fallthrough to the error below
    }
  }
  throw new BadRequestException(
    `Pole '${field}' musi być tablicą zakodowaną jako JSON (np. ["DE","FR"])`,
  );
}
