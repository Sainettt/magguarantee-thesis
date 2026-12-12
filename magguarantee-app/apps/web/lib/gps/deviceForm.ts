// The pure part of <GpsDeviceFormDialog> — «Dodaj urządzenie» / «Edytuj» of
// the registry «Urządzenia GPS» (docs/14 §20.9.2 + the stage-13 note after
// §20.9.4; docs/31 stage 17, 2026-11-05). Unit-tested in node.
//
// Fields: Numer · ID urządzenia · Notatka.
//
//   • create — the number and the ID are REQUIRED (the shared
//              `CreateGpsDeviceSchema`);
//   • edit   — the number is read-only, EXCEPT for a holder of
//              `gps_devices.rename` (admin, owner decision 2026-11-06 — docs/14
//              «Поправка 2026-11-06» before §20.10): then it is an input with
//              the create rule (the shared `GpsDeviceNumberSchema`: trim, 1–32,
//              not «UNKNOWN»). The ID is required only when the device ALREADY
//              has one (a set ID cannot be cleared — the api has no «clear»); a
//              device without an ID keeps the field optional (empty = edit the
//              note only) and shows `form.gpsIdMissingHint` under the empty
//              field;
//   • the PATCH sends only what changed: `number` only with the right AND when
//     the trimmed value differs from the saved one (the api answers 403
//     `GPS_DEVICE_RENAME_FORBIDDEN` to a `number` key without the right, even
//     an unchanged one); `gpsId` only when changed, never blank / `null`;
//     `notes` only when changed, blank = clear. Nothing changed → no request
//     (`null`).
//
// The ID rule itself (trim, 1–64) is the shared `GpsDeviceGpsIdSchema`; the
// texts are this app's keys picked by the Zod issue code (the shared texts are
// a Polish fallback). No HTML `maxLength` on the ID input — a too-long paste is
// a field error, not a silent cut (docs/14 stage-13 note).

import { z } from 'zod';
import {
  CreateGpsDeviceSchema,
  GPS_DEVICE_GPS_ID_MAX,
  GpsDeviceGpsIdSchema,
  GpsDeviceNumberSchema,
  UpdateGpsDeviceSchema,
  type CreateGpsDeviceDto,
  type UpdateGpsDeviceDto,
} from '@magguarantee/shared';

/** The device being edited — the attributes the dialog may change, as the api holds them. */
export interface GpsDeviceEditTarget {
  number: string;
  gpsId: string | null;
  notes: string | null;
}

/** The dialog's values (strings in the inputs; the resolver may hand back `null` notes). */
export interface GpsDeviceFormValues {
  number?: string | null;
  gpsId?: string | null;
  notes?: string | null;
}

/** «ID urządzenia» is required: always on create; on edit iff the device already has an ID. */
export function isGpsIdRequired(device: Pick<GpsDeviceEditTarget, 'gpsId'> | null): boolean {
  return device === null || device.gpsId !== null;
}

/**
 * The resolver schema of the dialog. Non-strict copies of the shared shapes:
 * the form may hold a key the mode does not send (the read-only number while
 * editing without `gps_devices.rename`).
 *
 * `canRename` — the signed-in user holds `gps_devices.rename`: on edit the
 * number is validated like on create (the shared `GpsDeviceNumberSchema`).
 */
export function gpsDeviceFormSchema(
  device: Pick<GpsDeviceEditTarget, 'gpsId'> | null,
  canRename = false,
) {
  if (device === null) return z.object(CreateGpsDeviceSchema.shape);
  const editable = {
    gpsId: isGpsIdRequired(device)
      ? GpsDeviceGpsIdSchema
      : // No ID yet: empty is fine (= edit the note only), a value obeys the max.
        z.string().trim().max(GPS_DEVICE_GPS_ID_MAX),
    notes: UpdateGpsDeviceSchema.innerType().shape.notes,
  };
  return canRename ? z.object({ number: GpsDeviceNumberSchema, ...editable }) : z.object(editable);
}

/** `gpsDevices.form.*` key of an «ID urządzenia» validation error (RHF `type` = the Zod issue code). */
export function gpsIdErrorKey(type: string): 'gpsIdRequired' | 'gpsIdTooLong' {
  return type === 'too_big' ? 'gpsIdTooLong' : 'gpsIdRequired';
}

/**
 * `gpsDevices.form.*` key of a «Numer urządzenia» validation error (RHF `type`
 * = the Zod issue code of the shared `GpsDeviceNumberSchema`) — create and the
 * admin rename alike: `too_big` → too long, `custom` (the refine) → the
 * «UNKNOWN» placeholder, anything else (blank) → required.
 */
export function numberErrorKey(
  type: string,
): 'numberRequired' | 'numberTooLong' | 'numberPlaceholder' {
  if (type === 'too_big') return 'numberTooLong';
  if (type === 'custom') return 'numberPlaceholder';
  return 'numberRequired';
}

/** Show `form.gpsIdMissingHint`: editing a device without an ID while the field is empty. */
export function showGpsIdMissingHint(
  device: Pick<GpsDeviceEditTarget, 'gpsId'> | null,
  value: string | null | undefined,
): boolean {
  return device !== null && device.gpsId === null && (value ?? '').trim() === '';
}

function normalizeNotes(notes: string | null | undefined): string | null {
  const trimmed = (notes ?? '').trim();
  return trimmed === '' ? null : trimmed;
}

/** `POST /gps-devices` body from the (validated) values. */
export function gpsDeviceCreateBody(values: GpsDeviceFormValues): CreateGpsDeviceDto {
  return {
    number: (values.number ?? '').trim(),
    gpsId: (values.gpsId ?? '').trim(),
    notes: normalizeNotes(values.notes),
  };
}

/**
 * `PATCH /gps-devices/:id` body — only what changed; `null` = nothing changed
 * (no request). The number is sent only with `canRename` and when its trimmed
 * value is non-blank and differs from the saved one; the ID only when it is
 * non-blank and differs (the UI never sends a clear); the note when it differs
 * (blank = `null` = clear).
 */
export function gpsDeviceUpdateBody(
  device: GpsDeviceEditTarget,
  values: GpsDeviceFormValues,
  canRename = false,
): UpdateGpsDeviceDto | null {
  const body: { number?: string; gpsId?: string; notes?: string | null } = {};
  if (canRename) {
    const number = (values.number ?? '').trim();
    if (number !== '' && number !== device.number) body.number = number;
  }
  const gpsId = (values.gpsId ?? '').trim();
  if (gpsId !== '' && gpsId !== device.gpsId) body.gpsId = gpsId;
  const notes = normalizeNotes(values.notes);
  if (notes !== device.notes) body.notes = notes;
  return Object.keys(body).length > 0 ? body : null;
}
