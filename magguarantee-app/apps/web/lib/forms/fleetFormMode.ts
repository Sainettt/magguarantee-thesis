// The four faces of the vehicle / trailer / driver create-edit dialogs
// (`app/(employee)/employee/{vehicles,trailers,drivers}/*FormDialog.tsx`):
//
//   - `edit`          — an existing record; no carrier field, no draft;
//   - `wizard`        — a step of the carrier onboarding wizard: read-only
//                       carrier, stepper, «Zapisz i kontynuuj / Pomiń / Wyjdź»;
//   - `lockedCarrier` — a single create for one carrier, opened from a «Brak:»
//                       chip of the carrier card (docs/14 §19.9.2): read-only
//                       carrier like the wizard, but no stepper and the plain
//                       «Anuluj / Zapisz» footer;
//   - `standalone`    — the fleet pages: carrier picked in a select, the
//                       session draft on, «Wyczyść / Anuluj / Zapisz».
//
// Pure (no React) so the rules — above all «the draft is OFF for a locked
// carrier», or a draft started for another carrier would refill the form with
// that carrier's id — are pinned by `fleetFormMode.test.ts`.

export type FleetFormMode = 'edit' | 'wizard' | 'lockedCarrier' | 'standalone';

/**
 * The carrier a single create is locked to. `label` (`login — name`) fills the
 * read-only «Przewoźnik» field; `name` (the carrier's name, else its login) goes
 * into the dialog title «Nowy ciągnik — {name}» — the full label there would
 * read with two dashes.
 */
export interface LockedCarrier {
  id: string;
  label: string;
  name: string;
}

export function fleetFormMode(args: {
  isEdit: boolean;
  mode: 'standalone' | 'wizard';
  lockedCarrier?: LockedCarrier | null;
}): FleetFormMode {
  if (args.isEdit) return 'edit';
  if (args.mode === 'wizard') return 'wizard';
  if (args.lockedCarrier) return 'lockedCarrier';
  return 'standalone';
}

/**
 * `useFormDraft` runs only for the free create of the fleet pages. Edit reads
 * the server, the wizard and a locked carrier preset `carrierId` — a draft
 * there would bring back a stale carrier and stale fields.
 */
export function fleetFormDraftEnabled(mode: FleetFormMode): boolean {
  return mode === 'standalone';
}

/**
 * How «Przewoźnik» renders: not at all on edit, a read-only input when the
 * carrier is given (wizard, locked), a select otherwise. Only `select` needs
 * the carriers list.
 */
export function fleetFormCarrierField(mode: FleetFormMode): 'none' | 'readonly' | 'select' {
  switch (mode) {
    case 'edit':
      return 'none';
    case 'wizard':
    case 'lockedCarrier':
      return 'readonly';
    case 'standalone':
      return 'select';
  }
}

/** The `carrierId` a fresh create starts with — the given carrier, or none. */
export function fleetFormPresetCarrierId(args: {
  mode: FleetFormMode;
  wizardCarrierId?: string;
  lockedCarrier?: LockedCarrier | null;
}): string | undefined {
  if (args.mode === 'wizard') return args.wizardCarrierId || undefined;
  if (args.mode === 'lockedCarrier') return args.lockedCarrier?.id || undefined;
  return undefined;
}

/** The read-only carrier text (wizard / locked); `''` for the other modes. */
export function fleetFormCarrierLabel(args: {
  mode: FleetFormMode;
  wizardCarrierLabel?: string;
  lockedCarrier?: LockedCarrier | null;
}): string {
  if (args.mode === 'wizard') return args.wizardCarrierLabel ?? '';
  if (args.mode === 'lockedCarrier') return args.lockedCarrier?.label ?? '';
  return '';
}

/** «Wyczyść» (it also drops the draft) — only where the draft lives. */
export function fleetFormShowsClear(mode: FleetFormMode): boolean {
  return mode === 'standalone';
}
