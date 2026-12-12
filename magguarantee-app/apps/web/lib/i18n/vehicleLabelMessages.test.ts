// docs/32 (2026-11-05; order reversed 2026-11-19 — plate first) — the
// tractor's one-line label in the REAL message bundles. The web fills
// `{vehicle}` with the shared `formatVehicleLabel` («WGM1234 · 117», or the
// plate alone without a side number), so:
//   - every message that names a tractor takes `{vehicle}` (not `{plate}` +
//     `{side}`) and renders the label verbatim, in both locales;
//   - no message hand-rolls the old «bok {side}» / «side {side}» form;
//   - the keys made redundant by the label are gone (the «bok» chips, the
//     «plate · side» dialog titles, the separate «Nr boczny» fleet column).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { formatVehicleLabel } from '@magguarantee/shared';

type Messages = { [key: string]: string | Messages };

function load(locale: 'pl' | 'en'): Messages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as Messages;
}

function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function leaves(obj: Messages, prefix = ''): [string, string][] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? [[path, value] as [string, string]] : leaves(value, path);
  });
}

/** Every key the web fills with `formatVehicleLabel` + the other ICU values it passes. */
const VEHICLE_KEYS: Readonly<Record<string, Record<string, string | number>>> = {
  'vehicles.gpsDevice.errorMounted': {},
  'vehicles.gpsDevice.mountedIn': {},
  'opieka.kontrola.row.ponizejAria': { day: 'Wt 04.11', km: '120' },
  'opieka.kontrola.row.porPostojAria': { carrier: 'Trans-Pol' },
  'opieka.kontrola.row.postojAria': { carrier: 'Trans-Pol' },
  'weryfikator.km.clear.confirmBody': { weekday: 'Wt', date: '04.11.2026' },
  'weryfikator.km.month.title': {},
  'weryfikator.km.aria.cell': { weekday: 'Wt', date: '04.11', state: 'Jechał' },
  'weryfikator.km.aria.cellLocked': { weekday: 'Wt', date: '04.11', state: 'Jechał' },
  'weryfikator.km.aria.cellLow': {
    weekday: 'Wt',
    date: '04.11',
    km: 120,
    threshold: '500',
    state: 'wyjaśnione',
  },
  'transfers.cancel.body': { to: 'Piotr Wiśniewski' },
  'transfers.approve.description': { from: 'Anna Nowak', to: 'Piotr Wiśniewski' },
  'transfers.approve.success': { to: 'Piotr Wiśniewski' },
  'transfers.reject.description': { from: 'Anna Nowak', to: 'Piotr Wiśniewski' },
  'transfers.history.dialogTitle': {},
  'transfers.history.listAria': {},
  'gpsDevices.mount.vehicleOption': { carrier: 'Trans-Pol' },
  'gpsDevices.unmount.body': {},
  'gpsDevices.errors.GPS_DEVICE_MOUNTED_ELSEWHERE': {},
  // Group B — delegations, claims, documents.
  'delegation.kmCalendar.summary': { from: '03.11', to: '07.11', days: '5 dni' },
  'delegation.kmCalendar.aria': { from: '03.11', to: '07.11' },
  'eksport.delegations.actions.advanceDescription': {},
  'eksport.delegations.actions.rollbackDescription': {},
  'weryfikator.delegations.actions.inTransitDescription': {},
  'weryfikator.delegations.actions.returnedDescription': {},
  'employee.claims.modal.carrierAndVehicle': { carrier: 'Trans-Pol' },
  'documentVerification.entity.vehicle': {},
};

/** Made redundant by the label (docs/32). */
const REMOVED_KEYS = [
  'weryfikator.km.col.sideShort',
  'weryfikator.km.modal.title',
  'weryfikator.km.explain.title',
  'transfers.card.side',
  'gpsDevices.mount.vehicleOptionNoSide',
  'planista.vehicles.columns.plate',
  'planista.vehicles.columns.side',
  'dyspozytor.vehicles.columns.plate',
  'dyspozytor.vehicles.columns.side',
  'opieka.vehicles.columns.plate',
  'opieka.vehicles.columns.side',
  'carrier.fleet.vehicles.columns.plate',
  'carrier.fleet.vehicles.columns.side',
  'employee.claims.modal.carrierAndPlate',
  // docs/41 stage 5a — the transfer request's «Ciągnik» is a <SearchSelect>
  // row: `formatVehicleLabel` + the carrier as its second line.
  'transfers.request.vehicleOption',
] as const;

/** The merged identity column of the fleet tables (was «Nr rej.» + «Nr boczny»). */
const TRACTOR_COLUMNS = [
  'vehicles.columns.vehicle',
  'planista.vehicles.columns.vehicle',
  'dyspozytor.vehicles.columns.vehicle',
  'opieka.vehicles.columns.vehicle',
  'carrier.fleet.vehicles.columns.vehicle',
] as const;

/** Placeholders of searches that also match the side number (D7). */
const SIDE_NUMBER_SEARCHES = [
  'vehicles.filters.searchPlaceholder',
  'employee.claims.filters.searchPlaceholder',
  'delegations.admin.filters.searchPlaceholder',
  'delegations.opiekun.filters.searchPlaceholder',
  'guarantee.board.searchPlaceholder',
  'opieka.kontrola.filters.search',
  'weryfikator.km.search.placeholder',
  'gpsDevices.filters.search',
  'gpsDevices.mount.vehicleSearch',
  'carrierFleet.search.vehicles',
  // docs/41 stage 5a — the search row of the vehicle pickers (§26.10).
  'searchSelect.vehicleSearch',
] as const;

/** Rich tags of the messages above, rendered as nothing (docs/39 — `<archived>`). */
const RICH_TAGS = { archived: () => '' };

const WITH_SIDE = formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: '117' });
const PLATE_ONLY = formatVehicleLabel({ plateNumber: 'WGM1234', sideNumber: null });

describe.each(['pl', 'en'] as const)('%s bundle — the vehicle label (docs/32)', (locale) => {
  const messages = load(locale);
  const t = createTranslator({ locale, messages: messages as AbstractIntlMessages });

  it.each(Object.keys(VEHICLE_KEYS))('%s takes {vehicle}, not {plate} / {side}', (key) => {
    const text = lookup(messages, key);
    expect(typeof text).toBe('string');
    expect(text).toContain('{vehicle}');
    expect(text).not.toMatch(/\{plate\}|\{side\}/);
  });

  it.each(Object.entries(VEHICLE_KEYS))('%s renders the label verbatim', (key, values) => {
    // `markup` — the claim card header carries the tag of the carrier's
    // «Archiwum» badge (docs/14 §19.17.6); rendered empty here.
    const render = (vehicle: string) => t.markup(key, { ...values, ...RICH_TAGS, vehicle });
    expect(render(WITH_SIDE)).toContain('WGM1234 · 117');
    // Without a side number the plate stands alone — no placeholder around it.
    expect(render(PLATE_ONLY)).not.toMatch(
      /(—|bok|side) · WGM1234|WGM1234 · (—|bok|side)/,
    );
    expect(render(PLATE_ONLY)).toContain('WGM1234');
  });

  it('no message hand-rolls «bok {side}» / «side {side}»', () => {
    const bad = leaves(messages)
      .filter(([, text]) => /\b(bok|side) \{side\}/.test(text))
      .map(([key]) => key);
    expect(bad).toEqual([]);
  });

  it.each(REMOVED_KEYS)('%s is gone', (key) => {
    expect(lookup(messages, key)).toBeUndefined();
  });

  it.each(TRACTOR_COLUMNS)('%s names the tractor', (key) => {
    expect(lookup(messages, key)).toBe(locale === 'pl' ? 'Ciągnik' : 'Tractor');
  });

  it.each(SIDE_NUMBER_SEARCHES)('%s mentions the side number', (key) => {
    const text = lookup(messages, key);
    expect(typeof text).toBe('string');
    expect(text).toMatch(locale === 'pl' ? /bocz/i : /\bside\b/i);
  });

  it.each(SIDE_NUMBER_SEARCHES)('%s names the plate before the side number (2026-11-19)', (key) => {
    const text = String(lookup(messages, key));
    const plate = text.search(locale === 'pl' ? /rej/i : /\bplate\b/i);
    const side = text.search(locale === 'pl' ? /bocz/i : /\bside\b/i);
    expect(plate).toBeGreaterThanOrEqual(0);
    expect(plate).toBeLessThan(side);
  });

  it('no message labels the tractor «NR REJ.» / "Reg." before the label', () => {
    const bad = leaves(messages)
      .filter(([, text]) => /(NR REJ\.|\bReg\.) \{(plate|vehicle)\}/.test(text))
      .map(([key]) => key);
    expect(bad).toEqual([]);
  });
});
