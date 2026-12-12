// docs/14 §19.9.2 — the four faces of the fleet create / edit dialogs. The
// load-bearing rule: a locked carrier turns the session draft OFF (a draft
// begun for another carrier would refill the form with its `carrierId`).

import { describe, expect, it } from 'vitest';

import {
  fleetFormCarrierField,
  fleetFormCarrierLabel,
  fleetFormDraftEnabled,
  fleetFormMode,
  fleetFormPresetCarrierId,
  fleetFormShowsClear,
  type FleetFormMode,
} from './fleetFormMode';

const LOCKED = { id: 'c-1', label: 'trans-pol — Trans-Pol', name: 'Trans-Pol' };

describe('fleetFormMode', () => {
  it('edit wins over everything', () => {
    expect(fleetFormMode({ isEdit: true, mode: 'standalone' })).toBe('edit');
    expect(fleetFormMode({ isEdit: true, mode: 'wizard' })).toBe('edit');
    expect(fleetFormMode({ isEdit: true, mode: 'standalone', lockedCarrier: LOCKED })).toBe('edit');
  });

  it('the wizard keeps its own mode even with a locked carrier', () => {
    expect(fleetFormMode({ isEdit: false, mode: 'wizard' })).toBe('wizard');
    expect(fleetFormMode({ isEdit: false, mode: 'wizard', lockedCarrier: LOCKED })).toBe('wizard');
  });

  it('a standalone create with a locked carrier is the single create', () => {
    expect(fleetFormMode({ isEdit: false, mode: 'standalone', lockedCarrier: LOCKED })).toBe(
      'lockedCarrier',
    );
    expect(fleetFormMode({ isEdit: false, mode: 'standalone', lockedCarrier: null })).toBe(
      'standalone',
    );
    expect(fleetFormMode({ isEdit: false, mode: 'standalone' })).toBe('standalone');
  });
});

describe('per mode', () => {
  const MODES: FleetFormMode[] = ['edit', 'wizard', 'lockedCarrier', 'standalone'];

  it('the draft lives only in the free create — a locked carrier turns it off', () => {
    expect(MODES.filter(fleetFormDraftEnabled)).toEqual(['standalone']);
    expect(fleetFormDraftEnabled('lockedCarrier')).toBe(false);
  });

  it('«Wyczyść» goes with the draft', () => {
    expect(MODES.filter(fleetFormShowsClear)).toEqual(['standalone']);
  });

  it('carrier field: none on edit, read-only when given, select otherwise', () => {
    expect(MODES.map(fleetFormCarrierField)).toEqual(['none', 'readonly', 'readonly', 'select']);
  });

  it('the preset carrier id and its read-only text', () => {
    expect(fleetFormPresetCarrierId({ mode: 'lockedCarrier', lockedCarrier: LOCKED })).toBe('c-1');
    expect(fleetFormPresetCarrierId({ mode: 'wizard', wizardCarrierId: 'c-9' })).toBe('c-9');
    expect(
      fleetFormPresetCarrierId({ mode: 'standalone', wizardCarrierId: 'c-9', lockedCarrier: LOCKED }),
    ).toBeUndefined();
    expect(fleetFormPresetCarrierId({ mode: 'edit', lockedCarrier: LOCKED })).toBeUndefined();

    expect(fleetFormCarrierLabel({ mode: 'lockedCarrier', lockedCarrier: LOCKED })).toBe(
      'trans-pol — Trans-Pol',
    );
    expect(fleetFormCarrierLabel({ mode: 'wizard', wizardCarrierLabel: 'x — Y' })).toBe('x — Y');
    expect(fleetFormCarrierLabel({ mode: 'standalone', lockedCarrier: LOCKED })).toBe('');
  });
});
