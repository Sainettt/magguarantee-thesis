// The vehicle form's GPS device field (docs/14 §20.9.3; docs/31 §3 п. 19,
// §6.2; stage 11, 2026-11-05) — the pure part, unit-tested in node.
//
// The form value is the device NUMBER (a string); the api links it to the
// registry from `gpsDeviceNumber` (a known `wolny` device is mounted, an
// unknown number creates a device `uzywany`, the previous device returns to
// `wolny`; a device mounted elsewhere or in `serwis` is a 409). The web only
// PREVIEWS that decision from a registry lookup of the typed number:
//
//   • `assessGpsInput`       — the `role="status"` line under the field and the
//                              blocking conflict (§20.9.3 table);
//   • `buildGpsSuggestions`  — the combobox list: the current device (✓), the
//                              free devices matching the text, the exact match
//                              that cannot be used (disabled, with its badge),
//                              «＋ Dodaj nowe: „…”»;
//   • `gpsDeviceNumberPatch` — what a PATCH sends: nothing when unchanged, the
//                              EMPTY string to clear (an empty multipart part
//                              `gpsDeviceNumber` means «take the device off»),
//                              the trimmed number otherwise.
//
// Stage 13 / 17 (docs/14, note after §20.9.4) — the device ID «ID urządzenia»
// (`gpsId`). The field stays NUMBER-first: picking an item always puts its
// number in the field. The lookup (`?q=`) also matches IDs, so the list ranks
// exact number → exact ID → the rest by number ↑. A text that is exactly a
// live device's ID (and no device's number — a number match always wins, as
// in the api) is never offered as «Dodaj nowe» and, left in the field, is the
// blocking conflict `gpsId` («„{value}” to ID urządzenia {number}…»): saving
// it would create a device whose number is someone else's ID (the api answers
// 409 `GPS_DEVICE_NUMBER_IS_GPS_ID`). «Exact» = trimmed, case-sensitive, like
// the api and the DB unique indexes.
//
// The server stays the last layer: a conflict the lookup did not see (a race,
// a stale cache) comes back as a 409 and is shown the same way.

import {
  formatVehicleLabel,
  type GpsDeviceRef,
  type GpsDeviceStatus,
} from '@magguarantee/shared';

/** The part of a registry row the field reads (a `GpsDeviceDto` fits). */
export interface GpsLookupDevice {
  id: string;
  number: string;
  /** «ID urządzenia»; `null` = the device has no ID yet. */
  gpsId: string | null;
  status: GpsDeviceStatus;
  notes: string | null;
  /** The holder — named «WGM1234 · 117» (plate first). */
  vehicle: { id: string; plateNumber: string; sideNumber?: string | null } | null;
}

/** The vehicle's own device (edit) — `vehicle.gpsDevice`; the ID is optional for callers that lack it. */
export type GpsCurrentDevice = Pick<GpsDeviceRef, 'id' | 'number'> & { gpsId?: string | null };

/** The registry lookup of the typed number. */
export interface GpsLookup {
  /** The answer is for the CURRENT text (not a debounce / fetch behind). */
  settled: boolean;
  devices: readonly GpsLookupDevice[];
}

/**
 * A conflict the api reported for the typed text (409, `lib/gps/errors.ts`).
 * `number` is the text the 409 was about (the key it sticks to): the device
 * number for `mounted` / `service`; for `gpsId` the text that turned out to be
 * an ID, with `device` = the number of the device holding that ID.
 */
export type GpsServerConflict =
  /** `vehicle` = the holder's one-line label (`formatVehicleLabel`), `null` = unknown. */
  | { kind: 'mounted'; number: string | null; vehicle: string | null }
  | { kind: 'service'; number: string | null }
  | { kind: 'gpsId'; number: string | null; device: string | null };

export type GpsInputConflict =
  /** `vehicle` = the holder's one-line label («WGM1234 · 117»), `null` = unknown. */
  | { kind: 'mounted'; vehicle: string | null }
  | { kind: 'service' }
  /** The text is the ID of device `number` (unknown → `null`), not a number. */
  | { kind: 'gpsId'; value: string; number: string | null };

export interface GpsInputAssessment {
  /** The status line: free device / new device / device removed / none. */
  line: 'none' | 'free' | 'new' | 'removed';
  /**
   * The device that returns to «Wolne» on save — on `removed`, and on `free` /
   * `new` when the vehicle had another device («Poprzednie urządzenie …»).
   */
  previous: string | null;
  /** A blocking field error (§20.9.3): the number cannot be linked. */
  conflict: GpsInputConflict | null;
}

export interface AssessGpsInputArgs {
  input: string | null | undefined;
  /** The vehicle's device now (edit); `null` on create / no device. */
  current: GpsCurrentDevice | null;
  /** The edited vehicle (a `uzywany` device on IT is not a conflict). */
  vehicleId: string | null;
  lookup: GpsLookup;
  /** The last 409 of a save, if any — sticks to the number it was about. */
  serverConflict?: GpsServerConflict | null;
}

const NONE: GpsInputAssessment = { line: 'none', previous: null, conflict: null };

/** The exact registry match of a number (the api matches the trimmed number exactly). */
export function exactGpsMatch(
  devices: readonly GpsLookupDevice[],
  number: string,
): GpsLookupDevice | null {
  return devices.find((d) => d.number === number) ?? null;
}

/** The device whose ID is exactly `text` (trimmed by the caller; case-sensitive, like the api). */
export function exactGpsIdMatch(
  devices: readonly GpsLookupDevice[],
  text: string,
): GpsLookupDevice | null {
  if (text === '') return null;
  return devices.find((d) => d.gpsId !== null && d.gpsId === text) ?? null;
}

function fromServerConflict(conflict: GpsServerConflict, typed: string): GpsInputConflict {
  switch (conflict.kind) {
    case 'mounted':
      return { kind: 'mounted', vehicle: conflict.vehicle };
    case 'service':
      return { kind: 'service' };
    case 'gpsId':
      return { kind: 'gpsId', value: typed, number: conflict.device };
  }
}

export function assessGpsInput({
  input,
  current,
  vehicleId,
  lookup,
  serverConflict,
}: AssessGpsInputArgs): GpsInputAssessment {
  const typed = (input ?? '').trim();

  if (serverConflict && serverConflict.number !== null && serverConflict.number === typed) {
    return { line: 'none', previous: null, conflict: fromServerConflict(serverConflict, typed) };
  }

  if (typed === '') {
    return current ? { line: 'removed', previous: current.number, conflict: null } : NONE;
  }
  if (current && typed === current.number) return NONE;
  if (!lookup.settled) return NONE;

  const previous = current?.number ?? null;
  const exact = exactGpsMatch(lookup.devices, typed);
  if (!exact) {
    // Not a number — but someone's ID: never a new device (stage 13).
    const byId = exactGpsIdMatch(lookup.devices, typed);
    if (byId) {
      return {
        line: 'none',
        previous: null,
        conflict: { kind: 'gpsId', value: typed, number: byId.number },
      };
    }
    return { line: 'new', previous, conflict: null };
  }
  if (exact.status === 'wolny') return { line: 'free', previous, conflict: null };
  if (exact.status === 'serwis') return { line: 'none', previous: null, conflict: { kind: 'service' } };
  // `uzywany` — on this very vehicle it is simply its device (not a conflict).
  if (vehicleId !== null && exact.vehicle?.id === vehicleId) return NONE;
  return {
    line: 'none',
    previous: null,
    conflict: {
      kind: 'mounted',
      vehicle: exact.vehicle ? formatVehicleLabel(exact.vehicle) : null,
    },
  };
}

export interface GpsSuggestions {
  /** The vehicle's current device, when its number or ID matches the text (marked ✓). */
  current: GpsCurrentDevice | null;
  /**
   * Free devices matching the text (number or ID), without the current: the
   * exact number first, then the exact ID, then the rest by number ↑.
   */
  free: GpsLookupDevice[];
  /**
   * The exact match that cannot be linked (`uzywany` elsewhere / `serwis`) — a
   * disabled item: the exact NUMBER match, or without one the exact ID match.
   */
  blocked: GpsLookupDevice | null;
  /**
   * «＋ Dodaj nowe: „{number}”» — the trimmed text when no device has exactly
   * this number AND it is no device's ID (stage 13: an ID never creates a device).
   */
  addNew: string | null;
}

export interface BuildGpsSuggestionsArgs {
  input: string | null | undefined;
  current: GpsCurrentDevice | null;
  vehicleId: string | null;
  lookup: GpsLookup;
  /** Cap of the free group (the list is a hint, not the registry). */
  limit?: number;
}

export function buildGpsSuggestions({
  input,
  current,
  vehicleId,
  lookup,
  limit = 50,
}: BuildGpsSuggestionsArgs): GpsSuggestions {
  const typed = (input ?? '').trim();
  const needle = typed.toLocaleLowerCase('pl');
  const contains = (v: string | null | undefined) =>
    v != null && v.toLocaleLowerCase('pl').includes(needle);
  const currentMatches =
    current !== null && (needle === '' || contains(current.number) || contains(current.gpsId));

  const exact = typed === '' ? null : exactGpsMatch(lookup.devices, typed);
  const exactId = exactGpsIdMatch(lookup.devices, typed);
  const rank = (d: GpsLookupDevice) => (d.id === exact?.id ? 0 : d.id === exactId?.id ? 1 : 2);
  const free = lookup.devices
    .filter((d) => d.status === 'wolny' && d.id !== current?.id)
    .sort((a, b) => rank(a) - rank(b) || a.number.localeCompare(b.number, 'pl'))
    .slice(0, limit);

  // The device the text resolves to — a number match wins over an ID match.
  const target = exact ?? exactId;
  const blocked =
    target &&
    target.status !== 'wolny' &&
    target.id !== current?.id &&
    !(vehicleId !== null && target.vehicle?.id === vehicleId)
      ? target
      : null;

  const isCurrent =
    current !== null && (current.number === typed || (current.gpsId ?? null) === typed);
  const addNew =
    typed !== '' && lookup.settled && !exact && !exactId && !isCurrent ? typed : null;

  return { current: currentMatches ? current : null, free, blocked, addNew };
}

/**
 * The `gpsDeviceNumber` of a PATCH (docs/13 Vehicles): `undefined` = leave the
 * device alone (not sent), `''` = take it off (sent as an EMPTY multipart part —
 * the one field whose empty part means «clear»), a string = link this number.
 * `input` is the form value (the resolver trims it; blank may come as
 * `undefined`).
 */
export function gpsDeviceNumberPatch(
  currentNumber: string | null,
  input: string | null | undefined,
): string | undefined {
  const typed = (input ?? '').trim();
  if (typed === '') return currentNumber === null ? undefined : '';
  return typed === currentNumber ? undefined : typed;
}
