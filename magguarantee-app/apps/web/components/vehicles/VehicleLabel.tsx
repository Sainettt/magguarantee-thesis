// <VehicleLabel> — the ONE rendered tractor identity (2026-11-19; reverses the
// 2026-11-05 «side number first» order of docs/32): the registration plate is
// the PRIMARY label; the company's side number («numer boczny»,
// `Vehicle.sideNumber`) is extra information next to it or under it, quieter.
// A vehicle without a side number shows its plate alone — never a «—» /
// «bok —» placeholder, never a «bok» prefix.
//
// Built on the shared `vehicleLabelParts` so the rendered label and every
// plain-string surface (`formatVehicleLabel`: options, toasts, aria labels,
// dialog titles, delete confirmations) can never drift apart.
//
//   • `stacked` (table cells, list rows, cards):
//       WGM1234      ← font-mono font-semibold text-text
//       117          ← text-xs text-text-sub tabular-nums
//     no side number → «WGM1234» alone (line 1 only).
//   • `inline` (titles, chips, options, toasts): «WGM1234 · 117» — the plate
//     font-mono font-semibold (colour inherited from the parent), « · » and the
//     side number font-normal text-text-sub; no side number → the plate alone.
//
// `truncate` — set it where the PARENT truncates (a narrow sticky column, a
// combobox trigger, a `min-w-0` flex child): every line then ellipsizes on its
// own and the element carries a `title` with the full one-line label. Without
// it the label never wraps (`whitespace-nowrap`) — numbers must not break.
//
// Trailers have no side number and keep the plate alone — not rendered here.
//
// No hooks, no browser APIs: usable from Server and Client Components alike.

import {
  formatVehicleLabel,
  vehicleLabelParts,
  VEHICLE_LABEL_SEPARATOR,
} from '@magguarantee/shared';

import { cn } from '@/lib/utils';

export type VehicleLabelLayout = 'stacked' | 'inline';

export interface VehicleLabelProps {
  plateNumber: string;
  sideNumber?: string | null;
  /** `stacked` (two lines) or `inline` (one line). Default `stacked`. */
  layout?: VehicleLabelLayout;
  /** Ellipsize inside a constrained parent + `title` with the full label. */
  truncate?: boolean;
  className?: string;
}

export function VehicleLabel({
  plateNumber,
  sideNumber,
  layout = 'stacked',
  truncate = false,
  className,
}: VehicleLabelProps) {
  const { primary, secondary } = vehicleLabelParts({ plateNumber, sideNumber });
  const title = truncate ? formatVehicleLabel({ plateNumber, sideNumber }) : undefined;
  // One line that ellipsizes, or one line that never wraps.
  const fit = truncate ? 'min-w-0 max-w-full truncate' : 'whitespace-nowrap';

  if (layout === 'inline') {
    // `inline-block` so `truncate` (overflow-hidden) can clip inside running
    // text; `align-bottom` keeps it on the parent's line.
    const box = truncate && 'inline-block align-bottom';
    if (secondary == null) {
      return (
        <span className={cn('font-mono font-semibold', box, fit, className)} title={title}>
          {primary}
        </span>
      );
    }
    return (
      <span className={cn(box, fit, className)} title={title}>
        <span className="font-mono font-semibold">{primary}</span>
        <span className="font-normal text-text-sub">{VEHICLE_LABEL_SEPARATOR}</span>
        <span className="font-normal tabular-nums text-text-sub">{secondary}</span>
      </span>
    );
  }

  if (secondary == null) {
    return (
      <span className={cn('block font-mono font-semibold text-text', fit, className)} title={title}>
        {primary}
      </span>
    );
  }
  return (
    <span
      className={cn('flex flex-col', truncate ? 'min-w-0 max-w-full' : 'whitespace-nowrap', className)}
      title={title}
    >
      <span className={cn('font-mono font-semibold text-text', truncate && 'truncate')}>
        {primary}
      </span>
      <span className={cn('block text-xs tabular-nums text-text-sub', truncate && 'truncate')}>
        {secondary}
      </span>
    </span>
  );
}

export default VehicleLabel;
