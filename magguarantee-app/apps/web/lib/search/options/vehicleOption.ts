// The «Ciągnik» / «Naczepa» options of a <SearchSelect> (docs/14 §26.7) — ONE
// builder per fleet type, so a vehicle reads the same in every picker (the
// transfer request and the document upload footer since docs/41 stage 5a; the
// carrier portal — the new wyjazd and the «Ciągnik» filter of the claims — in
// 5b):
//
//   vehicleOption — `label` `formatVehicleLabel` («WGM1234 · 117», the plate
//                   alone without a side number — §21); `render` — the
//                   caller's `<VehicleLabel layout="inline">` of the same
//                   vehicle; `description` — the carrier, only where the list
//                   mixes carriers (§26.7: the transfer request); `keywords` —
//                   the plate and the side number without spaces; `badge` —
//                   the caller's mark right of the line (an inactive tractor
//                   of a filter); `disabledReason` — why the tractor cannot be
//                   picked (the portal's new wyjazd, §26.7 note: the reason
//                   WITHOUT the label — the label is the main line);
//   trailerOption — `label` the plate (as before), «{plate} ({type})» when the
//                   caller passes the type (the portal's new wyjazd — as its
//                   native option read); `keywords` the plate without spaces;
//                   `disabledReason` as above.
//
// The order is the caller's. React-free — the rich main line and the badge
// come from the caller — so it runs in node tests.

import {
  formatVehicleLabel,
  normalizeSideNumber,
  type VehicleLabelSource,
} from '@magguarantee/shared';
import type { ReactNode } from 'react';

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

/** A tractor row — any DTO with an id, a plate and an optional side number. */
export interface VehicleOptionSource extends VehicleLabelSource {
  id: string;
}

export interface VehicleOptionExtras {
  /** The rich main line — `<VehicleLabel layout="inline">` of the same vehicle. */
  render?: ReactNode;
  /** The second line — the carrier, only in a list that mixes carriers. */
  description?: string;
  /** Right of the main line, open list only (an inactive tractor's muted badge). */
  badge?: ReactNode;
  /** Set → the row is listed but cannot be picked (SS5); the reason without the label. */
  disabledReason?: string;
}

/** A number without any whitespace; `null` when nothing is left. */
function spaceless(text: string | null | undefined): string | null {
  const out = text?.replace(/\s+/g, '') ?? '';
  return out === '' ? null : out;
}

/**
 * `disabledReason` only when the caller gave one — its mere presence disables
 * the row (SS5, `isSearchSelectOptionDisabled`), so `undefined` is never
 * written as a key.
 */
export function disabledPart(reason: string | undefined): Pick<SearchSelectOption, 'disabledReason'> {
  return reason !== undefined ? { disabledReason: reason } : {};
}

/**
 * The hidden search texts of a tractor (§26.7): the plate and the side number
 * without spaces («GDA 12345» is found by «gda12345»), each once.
 */
export function vehicleSearchKeywords(vehicle: VehicleLabelSource): string[] {
  const out: string[] = [];
  for (const keyword of [
    spaceless(vehicle.plateNumber),
    spaceless(normalizeSideNumber(vehicle.sideNumber)),
  ]) {
    if (keyword !== null && !out.includes(keyword)) out.push(keyword);
  }
  return out;
}

/** One tractor as a `<SearchSelect>` option (value — the vehicle id). */
export function vehicleOption(
  vehicle: VehicleOptionSource,
  extras: VehicleOptionExtras = {},
): SearchSelectOption {
  const keywords = vehicleSearchKeywords(vehicle);
  const description = extras.description?.trim();
  return {
    value: vehicle.id,
    label: formatVehicleLabel(vehicle),
    ...(extras.render !== undefined ? { render: extras.render } : {}),
    ...(description ? { description } : {}),
    ...(keywords.length > 0 ? { keywords } : {}),
    ...(extras.badge !== undefined && extras.badge !== null ? { badge: extras.badge } : {}),
    ...disabledPart(extras.disabledReason),
  };
}

/** A trailer row — an id and its plate. */
export interface TrailerOptionSource {
  id: string;
  plateNumber: string;
}

export interface TrailerOptionExtras {
  /** The trailer type's name — the label becomes «{plate} ({type})»; blank / none → the plate. */
  typeName?: string | null;
  /** Set → the row is listed but cannot be picked (SS5); the reason without the label. */
  disabledReason?: string;
}

/** One trailer as a `<SearchSelect>` option: the plate, found without spaces too. */
export function trailerOption(
  trailer: TrailerOptionSource,
  extras: TrailerOptionExtras = {},
): SearchSelectOption {
  const keyword = spaceless(trailer.plateNumber);
  const typeName = extras.typeName?.trim();
  return {
    value: trailer.id,
    label: typeName ? `${trailer.plateNumber} (${typeName})` : trailer.plateNumber,
    ...(keyword !== null && keyword !== trailer.plateNumber ? { keywords: [keyword] } : {}),
    ...disabledPart(extras.disabledReason),
  };
}
