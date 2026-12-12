// docs/14 §19.11.5 / §19.11.9 (stage 3 of §19.11.13) — «Do uzupełnienia» in
// the four detail cards: when a badge is a button and what its click asks for.
//
// No DOM in the web tests (vitest.config.ts), so the cards are not rendered:
// the decision lives in `pendingFill.ts` (pinned first, also against the
// badge's texts over the real bundles), and the `sources` block pins that each
// card routes every badge through it — the right, the header badge, and each
// pendable key's bare badge with its own key and its own row label. Since
// docs/37 / §19.12.4 also the NON-field keys (`PENDING_STATE_KEYS`): their
// bare badge sits AFTER the row's value (`markedAfter`) and is named after the
// mark (`pendingData.markLabels.*`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  PENDABLE_FIELDS,
  PENDING_KEYS,
  PENDING_STATE_KEYS,
  type PendingEntity,
} from '@magguarantee/shared';

import { pendingBadgeText, type PendingTranslate } from './pendingDataBadgeModel';
import { pendingFieldLabelKey } from './pendingDataLabels';
import {
  pendingFieldBadgeProps,
  pendingFillAction,
  pendingHeaderBadgeProps,
  type FillPendingHandler,
} from './pendingFill';

function translator(locale: 'pl' | 'en'): PendingTranslate {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return createTranslator({
    locale,
    messages: JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages,
    onError: (error) => {
      throw error;
    },
  }) as PendingTranslate;
}

const pl = translator('pl');
const en = translator('en');

const ENTITIES = ['carrier', 'vehicle', 'trailer', 'driver'] as const satisfies readonly PendingEntity[];

describe('pendingFillAction — the gate (§19.11.9, as fleetChipAction)', () => {
  const host: FillPendingHandler = () => undefined;

  it('a handler only with the right AND a host callback', () => {
    expect(pendingFillAction(true, host)).toBe(host);
  });

  it('a host callback without the right → static', () => {
    expect(pendingFillAction(false, host)).toBeUndefined();
  });

  it('no host callback (stage 3: no host passes one) → static, whatever the right', () => {
    expect(pendingFillAction(true, undefined)).toBeUndefined();
    expect(pendingFillAction(false, undefined)).toBeUndefined();
  });

  it('static → every badge of the card gets no props at all', () => {
    for (const canWrite of [true, false]) {
      const fill = pendingFillAction(canWrite, canWrite ? undefined : host);
      expect(pendingFieldBadgeProps(fill, 'phone', 'Telefon')).toEqual({});
      for (const entity of ENTITIES) {
        expect(pendingHeaderBadgeProps(fill, entity, [PENDABLE_FIELDS[entity][0]])).toEqual({});
      }
    }
  });
});

describe('pendingFieldBadgeProps — a bare badge asks for ITS field', () => {
  it('without fill: {} — the static bare badge, no fieldLabel either', () => {
    const props = pendingFieldBadgeProps(undefined, 'type', 'Typ');
    expect(Object.keys(props)).toEqual([]);
  });

  for (const entity of ENTITIES) {
    it.each((PENDING_KEYS[entity] as readonly string[]).map((key) => [key]))(
      `${entity}: %s → onFillPending(that key), named after the row`,
      (key) => {
        const fill = vi.fn<FillPendingHandler>();
        const props = pendingFieldBadgeProps(fill, key, `label of ${key}`);
        expect(props.fieldLabel).toBe(`label of ${key}`);
        props.onSelect?.();
        expect(fill).toHaveBeenCalledTimes(1);
        expect(fill).toHaveBeenCalledWith(key);
      },
    );
  }

  it('the button name: «Do uzupełnienia — uzupełnij: {row label}»', () => {
    const props = pendingFieldBadgeProps(() => undefined, 'trailerTypeId', 'Typ naczepy');
    expect(
      pendingBadgeText(pl, { interactive: props.onSelect !== undefined, fieldLabel: props.fieldLabel }),
    ).toEqual({ title: undefined, ariaLabel: 'Do uzupełnienia — uzupełnij: Typ naczepy' });
  });
});

describe("pendingHeaderBadgeProps — the header badge asks for 'first'", () => {
  for (const entity of ENTITIES) {
    it(`${entity}: with own marks → onFillPending('first')`, () => {
      const fill = vi.fn<FillPendingHandler>();
      const props = pendingHeaderBadgeProps(fill, entity, [...PENDABLE_FIELDS[entity]].reverse());
      expect(props.fieldLabel).toBeUndefined();
      props.onSelect?.();
      expect(fill).toHaveBeenCalledTimes(1);
      expect(fill).toHaveBeenCalledWith('first');
    });

    it(`${entity}: only NON-field marks (§19.12.4) are own marks too → 'first'`, () => {
      const stateKeys = PENDING_STATE_KEYS[entity] as readonly string[];
      if (stateKeys.length === 0) return; // the carrier has none
      const fill = vi.fn<FillPendingHandler>();
      pendingHeaderBadgeProps(fill, entity, [...stateKeys]).onSelect?.();
      expect(fill).toHaveBeenCalledWith('first');
    });

    it(`${entity}: no catalogued own marks → {} (null, [], unknown keys only)`, () => {
      const fill = vi.fn<FillPendingHandler>();
      expect(pendingHeaderBadgeProps(fill, entity, null)).toEqual({});
      expect(pendingHeaderBadgeProps(fill, entity, undefined)).toEqual({});
      expect(pendingHeaderBadgeProps(fill, entity, [])).toEqual({});
      expect(pendingHeaderBadgeProps(fill, entity, ['junk'])).toEqual({});
      expect(fill).not.toHaveBeenCalled();
    });
  }

  // Vehicle / trailer / driver: no fleet → the badge is a button exactly when
  // it renders at all.
  it.each([
    ['vehicle', ['type']],
    ['vehicle', ['rateDe', 'rateImport']],
    ['vehicle', ['junk']],
    ['vehicle', []],
    ['trailer', ['sideClearance']],
    ['trailer', []],
    ['driver', ['languages', 'phone']],
    ['driver', ['nope']],
    // §19.12.4 — a record whose ONLY marks are non-field keys.
    ['vehicle', ['countries']],
    ['vehicle', ['gpsAgreementScan', 'countries']],
    ['trailer', ['certXlFile']],
    ['driver', ['adrCertificateFile']],
  ] as const)('%s %j: button ⇔ rendered', (entity, pendingFields) => {
    const props = pendingHeaderBadgeProps(() => undefined, entity, pendingFields);
    const rendered = pendingBadgeText(pl, { entity, pendingFields }) !== null;
    expect(props.onSelect !== undefined).toBe(rendered);
  });
});

// Since stage 7 the card's header passes no `pendingFleet` (decision 12 —
// `carrierChainModel.test.ts`); these texts are the carrier badge WITH fleet
// marks, i.e. the carriers table row.
describe('carrier badge with fleet marks — own marks name the button, the fleet stays in title', () => {
  const fill: FillPendingHandler = () => undefined;
  /** The texts the carrier card's header badge gets: its props → <PendingDataBadge>. */
  const headerText = (
    t: PendingTranslate,
    pendingFields: readonly string[],
    pendingFleet: { vehicles: number; trailers: number; drivers: number },
    handler: FillPendingHandler | undefined,
  ) => {
    const props = pendingHeaderBadgeProps(handler, 'carrier', pendingFields);
    return {
      props,
      text: pendingBadgeText(t, {
        entity: 'carrier',
        pendingFields,
        pendingFleet,
        interactive: props.onSelect !== undefined,
      }),
    };
  };

  it('fleet-only marks: static even with the callback and the right — exactly as today', () => {
    const fleet = { vehicles: 1, trailers: 0, drivers: 2 };
    const { props, text } = headerText(pl, [], fleet, fill);
    expect(props).toEqual({});
    // The static face of §19.10.1: title = aria-label, no action named.
    expect(text).toEqual({
      title: 'Do uzupełnienia · Flota: 1 ciągn., 0 nacz., 2 kier.',
      ariaLabel: 'Do uzupełnienia · Flota: 1 ciągn., 0 nacz., 2 kier.',
    });
    // Unknown keys are not own marks either.
    expect(headerText(pl, ['junk'], fleet, fill).props).toEqual({});
  });

  it("own + fleet marks: a button to 'first' whose name lists the OWN fields only", () => {
    const { props, text } = headerText(pl, ['phone', 'nip'], { vehicles: 2, trailers: 1, drivers: 0 }, fill);
    expect(props.onSelect).toBeTypeOf('function');
    expect(text?.ariaLabel).toBe('Do uzupełnienia: Telefon, NIP / Tax ID — uzupełnij dane');
    // The fleet stays in the mouse tooltip, as on the static face.
    expect(text?.title).toBe('Do uzupełnienia: Telefon, NIP / Tax ID · Flota: 2 ciągn., 1 nacz., 0 kier.');
  });

  it.each([pl, en])('whenever it is a button, its name never claims the fleet', (t) => {
    const fleets = [
      { vehicles: 0, trailers: 0, drivers: 0 },
      { vehicles: 3, trailers: 0, drivers: 0 },
      { vehicles: 1, trailers: 1, drivers: 1 },
    ];
    const ownSets: string[][] = [[], ['junk'], ['email'], ['insuranceValue', 'junk'], [...PENDABLE_FIELDS.carrier]];
    for (const fleet of fleets) {
      for (const own of ownSets) {
        const { props, text } = headerText(t, own, fleet, fill);
        if (props.onSelect === undefined) continue;
        const fleetLine = t('pendingData.fleetTitle', fleet);
        expect(text?.ariaLabel).not.toContain(fleetLine);
        expect(text?.ariaLabel?.startsWith(t('pendingData.badge'))).toBe(true);
      }
    }
  });

  it('without the callback (or the right) the own-marks badge stays static too', () => {
    const fleet = { vehicles: 1, trailers: 0, drivers: 0 };
    for (const handler of [pendingFillAction(true, undefined), pendingFillAction(false, fill)]) {
      const { props, text } = headerText(pl, ['phone'], fleet, handler);
      expect(props).toEqual({});
      expect(text).toEqual({
        title: 'Do uzupełnienia: Telefon · Flota: 1 ciągn., 0 nacz., 0 kier.',
        ariaLabel: 'Do uzupełnienia: Telefon · Flota: 1 ciągn., 0 nacz., 0 kier.',
      });
    }
  });
});

// The cards cannot be rendered here — pin how they route their badges.
describe('sources', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  /** Comments out — a note may mention anything. */
  const code = (path: string) =>
    read(path)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

  const CARDS = {
    carrier: { file: '../carriers/CarrierDetailModal.tsx', record: 'carrier', right: 'carriers.write', canVar: 'canWriteCarrier' },
    vehicle: { file: '../vehicles/VehicleDetailModal.tsx', record: 'vehicle', right: 'fleet.write', canVar: 'canWriteFleet' },
    trailer: { file: '../trailers/TrailerDetailModal.tsx', record: 'trailer', right: 'fleet.write', canVar: 'canWriteFleet' },
    driver: { file: '../drivers/DriverDetailModal.tsx', record: 'driver', right: 'fleet.write', canVar: 'canWriteFleet' },
  } as const satisfies Record<PendingEntity, { file: string; record: string; right: string; canVar: string }>;

  /**
   * Where a card's label / value rows live when not in the card itself: the
   * carrier's §6.10 sections are shared with the archived carrier card (docs/14
   * §19.17.5) — the modal passes its `marked` in.
   */
  const ROWS_FILE: Partial<Record<PendingEntity, string>> = {
    carrier: '../carriers/carrierDetailSections.tsx',
  };

  const NAMESPACE: Record<PendingEntity, string> = {
    carrier: 'carriers',
    vehicle: 'vehicles',
    trailer: 'trailers',
    driver: 'drivers',
  };

  /**
   * `[key, rowLabelField]` of every bare badge: rows `label: f('X'), value:
   * marked('K', …)` (the trailer passes its label field: `marked('K', 'X', …)`),
   * plus the vehicle's `label: f('rateX'), value: rateValue('rateX')`.
   * The non-field marks (`markedAfter('K', …)`) are `afterBadges`.
   */
  function bareBadges(entity: PendingEntity, src: string): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const rowRe =
      entity === 'trailer'
        ? /label: f\('(\w+)'\),\s*value: marked\(\s*'(\w+)',\s*'(\w+)',/g
        : /label: f\('(\w+)'\),\s*value: marked\(\s*'(\w+)',/g;
    for (const m of src.matchAll(rowRe)) {
      const [, rowLabel, key, labelField] = m;
      if (entity === 'trailer') expect(labelField).toBe(rowLabel);
      out.push([key!, rowLabel!]);
    }
    if (entity === 'vehicle') {
      for (const m of src.matchAll(/label: f\('(\w+)'\), value: rateValue\('(\w+)'\)/g)) {
        expect(m[2]).toBe(m[1]);
        out.push([m[2]!, m[1]!]);
      }
    }
    return out;
  }

  /** `[key, rowLabelField]` of every `label: f('X'), value: markedAfter('K', …)` row. */
  function afterBadges(src: string): Array<[string, string]> {
    return [...src.matchAll(/label: f\('(\w+)'\),\s*value: markedAfter\(\s*'(\w+)',/g)].map(
      (m) => [m[2]!, m[1]!],
    );
  }

  /** §19.12.4 (D9) — the row each non-field mark sits after. */
  const AFTER_ROW: Record<string, string> = {
    gpsAgreementScan: 'gpsDeviceDetail',
    countries: 'fr',
    certXlFile: 'certXl',
    adrCertificateFile: 'adr',
  };

  for (const entity of ENTITIES) {
    const card = CARDS[entity];

    it(`${entity}: onFillPending prop, gated by ${card.right} through pendingFillAction`, () => {
      const src = code(card.file);
      expect(src).toContain('onFillPending?: FillPendingHandler;');
      expect(src).toContain(`const ${card.canVar} = useCan('${card.right}');`);
      expect(src).toContain(`const fill = pendingFillAction(${card.canVar}, onFillPending);`);
      // Hooks first: the right is read before the card bails on a null record.
      expect(src.indexOf(`useCan('${card.right}')`)).toBeLessThan(src.indexOf('return null;'));
      // The callback is never called around the gate.
      expect(src.match(/onFillPending/g)).toHaveLength(3); // prop, destructuring, gate
    });

    it(`${entity}: every <PendingDataBadge> takes its props from pendingFill only`, () => {
      const tags = [...code(card.file).matchAll(/<PendingDataBadge\b[\s\S]*?\/>/g)].map((m) => m[0]);
      // The header badge + the `marked` helper (+ `markedAfter` where the
      // entity has non-field marks, §19.12.4).
      expect(tags).toHaveLength(PENDING_STATE_KEYS[entity].length > 0 ? 3 : 2);
      for (const tag of tags) {
        expect(tag).toMatch(/\{\.\.\.pending(Field|Header)BadgeProps\(fill, /);
        // No hand-wired button face around the gate.
        expect(tag).not.toMatch(/onSelect|fieldLabel|action=|context=/);
      }
    });

    it(`${entity}: the header row badge — its own marks, 'first' via pendingHeaderBadgeProps`, () => {
      const r = card.record;
      // Own marks only on every card — the carrier's dropped `pendingFleet` in stage 7.
      expect(code(card.file)).toMatch(
        new RegExp(
          `const badges: ReactNode = \\([\\s\\S]*?<PendingDataBadge\\s+entity="${entity}"\\s+` +
            `pendingFields=\\{${r}\\.pendingFields\\}\\s+` +
            `\\{\\.\\.\\.pendingHeaderBadgeProps\\(fill, '${entity}', ${r}\\.pendingFields\\)\\}\\s*\\/>\\s*<\\/>\\s*\\);`,
        ),
      );
    });

    it(`${entity}: \`marked\` — the bare badge asks for ITS key, named after its row`, () => {
      const src = code(card.file);
      const r = card.record;
      const label = entity === 'trailer' ? 'f(labelField)' : 'f(key)';
      expect(src).toMatch(
        new RegExp(
          `${r}\\.pendingFields\\.includes\\(key\\) \\? \\(\\s*` +
            `<PendingDataBadge \\{\\.\\.\\.pendingFieldBadgeProps\\(fill, key, ${label.replace(/[()]/g, '\\$&')}\\)\\} \\/>`,
        ),
      );
    });

    it(`${entity}: a bare badge on every pendable key, each once, with the row's own label`, () => {
      const pairs = bareBadges(entity, code(ROWS_FILE[entity] ?? card.file));
      const keys = pairs.map(([key]) => key);
      expect([...keys].sort()).toEqual([...PENDABLE_FIELDS[entity]].sort());
      expect(new Set(keys).size).toBe(keys.length);
      // The row label is the one the header badge lists the field under.
      for (const [key, rowLabel] of pairs) {
        expect(`${NAMESPACE[entity]}.fields.${rowLabel}`).toBe(
          pendingFieldLabelKey(entity, key as never),
        );
      }
    });

    it(`${entity}: a badge AFTER the row of every non-field key, each once (D9)`, () => {
      const src = code(card.file);
      const pairs = afterBadges(src);
      expect(pairs.map(([key]) => key).sort()).toEqual([...PENDING_STATE_KEYS[entity]].sort());
      for (const [key, rowLabel] of pairs) expect(rowLabel).toBe(AFTER_ROW[key]);
      if (pairs.length === 0) return;
      // The value stays, the badge follows it — named after the MARK.
      const r = card.record;
      expect(src).toMatch(
        new RegExp(
          `const markedAfter = \\(key: PendingStateKey<'${entity}'>, value: ReactNode\\): ReactNode =>\\s*` +
            `${r}\\.pendingFields\\.includes\\(key\\) \\? \\(\\s*<span className="flex flex-wrap items-center gap-2">\\s*` +
            `\\{value\\}\\s*<PendingDataBadge \\{\\.\\.\\.pendingFieldBadgeProps\\(fill, key, tMark\\(key\\)\\)\\} \\/>`,
        ),
      );
      expect(src).toContain("const tMark = useTranslations('pendingData.markLabels');");
    });
  }

  it('vehicle: the rates go through `marked` too', () => {
    expect(code(CARDS.vehicle.file)).toMatch(
      /const rateValue = \([\s\S]*?\): ReactNode =>\s*marked\(key, <span className="tabular-nums">\{formatEur\(vehicle\[key\]\)\}<\/span>\);/,
    );
  });

  // §19.12.4 — the read-only fleet cards: the same rows, a STATIC badge after the value.
  it.each([
    ['./FleetVehicleDetailModal.tsx', 'vehicle', [['gpsAgreementScan', 'gpsDeviceDetail'], ['countries', 'fr']]],
    ['./FleetTrailerDetailModal.tsx', 'trailer', [['certXlFile', 'certXl']]],
    ['./FleetDriverDetailModal.tsx', 'driver', [['adrCertificateFile', 'adr']]],
  ] as const)('%s: a static badge after the row of each non-field mark', (file, record, rows) => {
    const src = code(file);
    for (const [key, row] of rows) {
      expect(src).toMatch(
        new RegExp(`label: tFields\\('${row}'\\),\\s*value: markedAfter\\(\\s*'${key}',`),
      );
    }
    expect(src).toMatch(
      new RegExp(
        `const markedAfter = \\(key: string, value: ReactNode\\): ReactNode =>\\s*${record}\\.pendingFields\\.includes\\(key\\)[\\s\\S]*?<PendingDataBadge \\/>`,
      ),
    );
  });

  // §19.11.5 — supervision / read-only surfaces never make the badges buttons.
  // (The opieka drill-down left this list on 2026-11-23 — its badges are
  // buttons now, pinned in carrierChainModel.test.ts and below.)
  it.each([
    './PlanistaVehicleDetailModal.tsx',
    '../carrier/CarrierFleetPanel.tsx',
    // docs/42 stage 4 — the phone cards of the same read-only tabs.
    '../carrier/CarrierFleetCards.tsx',
    './FleetVehicleDetailModal.tsx',
    './FleetTrailerDetailModal.tsx',
    './FleetDriverDetailModal.tsx',
  ])('%s never passes onFillPending', (file) => {
    expect(read(file)).not.toContain('onFillPending');
  });

  // 2026-11-23 (docs/14 §19.16) — «Moja opieka»: every fleet card and row badge
  // asks the relay; no card gets «Edytuj».
  it('OpiekunCarrierDetailView: the three cards and row badges fill through the relay', () => {
    const src = read('../../app/(employee)/employee/opieka/carriers/[login]/OpiekunCarrierDetailView.tsx');
    for (const relay of ['vehicleRelay', 'trailerRelay', 'driverRelay']) {
      expect(src).toContain(`onFillPending={${relay}.detail.onFillPending}`);
      expect(src).toContain(`onFillRow={canWriteFleet ? ${relay}.fillFromRow : undefined}`);
      expect(src).toContain(`focusPendingField={${relay}.form.focusPendingField}`);
    }
    expect(src).toContain("const canWriteFleet = useCan('fleet.write');");
    expect(src.match(/context="tableRow"/g)).toHaveLength(3);
    expect(src).not.toMatch(/\bonEdit=/);
  });
});
