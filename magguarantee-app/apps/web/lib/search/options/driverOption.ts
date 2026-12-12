// The «Kierowca» option of a <SearchSelect> (docs/14 §26.7) — the carrier
// portal's new wyjazd since docs/41 stage 5b:
//
//   label          — «{firstName} {lastName}», as the native option read;
//   searchDigits   — the phone: «600 100» finds the driver by his number (the
//                    digit path of §26.7; not shown);
//   disabledReason — why the driver cannot be picked (§26.7 note: the reason
//                    WITHOUT the label — the label is the main line).
//
// The order is the caller's. React-free — runs in node tests.

import type { SearchSelectOption } from '@/components/ui/SearchSelect';

import { disabledPart } from './vehicleOption';

/** A driver row of `/fleet/my` (or any `{ id, firstName, lastName, phone? }`). */
export interface DriverOptionSource {
  id: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
}

export interface DriverOptionExtras {
  /** Set → the row is listed but cannot be picked (SS5); the reason without the label. */
  disabledReason?: string;
}

/** «{firstName} {lastName}» — the driver's line in the pickers. */
export function driverLabel(driver: Pick<DriverOptionSource, 'firstName' | 'lastName'>): string {
  return `${driver.firstName} ${driver.lastName}`;
}

/** One driver as a `<SearchSelect>` option (value — the driver id). */
export function driverOption(
  driver: DriverOptionSource,
  extras: DriverOptionExtras = {},
): SearchSelectOption {
  const digits = driver.phone?.replace(/\D/g, '') ?? '';
  return {
    value: driver.id,
    label: driverLabel(driver),
    ...(digits !== '' ? { searchDigits: digits } : {}),
    ...disabledPart(extras.disabledReason),
  };
}
