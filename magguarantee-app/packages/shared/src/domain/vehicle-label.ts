// The ONE vehicle (tractor) identity label — plate first, side number second
// (2026-11-19; reverses the 2026-11-05 «side number first» order of docs/32).
//
// The registration plate (`plateNumber`) is the PRIMARY label everywhere a
// tractor is shown. The company's own name for the truck —
// `Vehicle.sideNumber` («numer boczny», e.g. «117», optional) — is extra
// information: shown next to the plate or under it, quieter, when the vehicle
// has one; nothing at all (no «—» / «bok —» placeholder) when it has none.
//
// Users: the web `<VehicleLabel>` component (stacked / inline), every plain
// string surface (select / combobox options, toasts, aria labels, dialog
// titles, delete confirmations) and the transactional e-mails (subjects, HTML,
// plain text). Do not hand-roll «plate · side» anywhere else.
//
// Trailers have no side number and keep the plate alone — not handled here.
//
// Pure TypeScript: no Prisma, no Nest, no React.

/** The minimal vehicle shape a label needs (any DTO with these two fields). */
export interface VehicleLabelSource {
  plateNumber: string;
  sideNumber?: string | null;
}

/** The two halves of the label: `secondary` is `null` when there is no side number. */
export interface VehicleLabelParts {
  /** The plate — always. */
  primary: string;
  /** The side number, or `null` when the vehicle has none. */
  secondary: string | null;
}

/** Separator of the one-line form — the same « · » the UI uses for joined meta. */
export const VEHICLE_LABEL_SEPARATOR = ' · ';

/** A trimmed side number, or `null` when it is missing / blank. */
export function normalizeSideNumber(
  sideNumber: string | null | undefined,
): string | null {
  const trimmed = sideNumber?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Splits a vehicle into its primary / secondary label.
 *
 * `{ plateNumber: 'WGM1234', sideNumber: '117' }` → `{ primary: 'WGM1234', secondary: '117' }`;
 * no (or a blank) side number → `{ primary: 'WGM1234', secondary: null }`.
 */
export function vehicleLabelParts(vehicle: VehicleLabelSource): VehicleLabelParts {
  return {
    primary: vehicle.plateNumber.trim(),
    secondary: normalizeSideNumber(vehicle.sideNumber),
  };
}

/**
 * The one-line label: «WGM1234 · 117», or «WGM1234» without a side number.
 * For selects, combobox options, toasts, aria labels, titles and e-mails.
 */
export function formatVehicleLabel(vehicle: VehicleLabelSource): string {
  const { primary, secondary } = vehicleLabelParts(vehicle);
  return secondary ? `${primary}${VEHICLE_LABEL_SEPARATOR}${secondary}` : primary;
}

/**
 * Case-insensitive search over BOTH numbers — a vehicle search box must match
 * the side number as well as the plate. An empty query matches everything.
 */
export function vehicleMatchesQuery(
  vehicle: VehicleLabelSource,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (vehicle.plateNumber.toLowerCase().includes(q)) return true;
  const side = normalizeSideNumber(vehicle.sideNumber);
  return side != null && side.toLowerCase().includes(q);
}
