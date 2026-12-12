import { NotFoundException } from '@nestjs/common';

import {
  CarrierReadinessService,
  claimDataIncompleteOf,
  deriveReadiness,
  readinessInputsOf,
  readinessToAttentionReasons,
  type CarrierReadinessInputs,
} from './carrier-readiness.service';
import {
  CarriersRepository,
  type CarrierApprovedDocument,
  type CarrierRow,
  type TripClaimData,
} from './carriers.repository';

const NOW = new Date('2026-11-18T10:00:00.000Z');

// ─── Pure derivation ──────────────────────────────────────
//
// Readiness = a complete active fleet (vehicle + trailer + driver) AND none of
// the carrier's OWN «braki danych» (docs/36 decisions 1, 12 — its marks, its
// missing company documents). Marks on the fleet are the NON-blocking
// `pendingFleet` (docs/37 decision 7, 2026-11-20): only that record is
// refused for a new wyjazd. The carrier-level ADR document was removed as a
// concept (2026-07).

function inputs(
  overrides: Partial<CarrierReadinessInputs> = {},
): CarrierReadinessInputs {
  return {
    activeVehicles: 1,
    activeTrailers: 1,
    activeDrivers: 1,
    pendingFields: [],
    missingDocuments: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    ...overrides,
  };
}

describe('deriveReadiness (pure rule)', () => {
  it('ready: full fleet, nothing pending', () => {
    const r = deriveReadiness(inputs());
    expect(r).toEqual({
      hasVehicle: true,
      hasTrailer: true,
      hasDriver: true,
      incompleteFleet: false,
      pendingData: false,
      pendingFleet: false,
      ready: true,
    });
  });

  it.each([
    ['no vehicle', { activeVehicles: 0 }],
    ['no trailer', { activeTrailers: 0 }],
    ['no driver', { activeDrivers: 0 }],
  ])('incompleteFleet → not ready (%s)', (_label, override) => {
    const r = deriveReadiness(inputs(override));
    expect(r.incompleteFleet).toBe(true);
    expect(r.pendingData).toBe(false);
    expect(r.ready).toBe(false);
  });

  it('all three missing → incompleteFleet, not ready', () => {
    const r = deriveReadiness(
      inputs({ activeVehicles: 0, activeTrailers: 0, activeDrivers: 0 }),
    );
    expect(r.hasVehicle).toBe(false);
    expect(r.hasTrailer).toBe(false);
    expect(r.hasDriver).toBe(false);
    expect(r.incompleteFleet).toBe(true);
    expect(r.ready).toBe(false);
  });

  it('multiple active children of each type → still ready', () => {
    const r = deriveReadiness(
      inputs({ activeVehicles: 5, activeTrailers: 3, activeDrivers: 4 }),
    );
    expect(r.ready).toBe(true);
    expect(r.incompleteFleet).toBe(false);
  });

  it.each([
    ['a mark on the carrier', { pendingFields: ['accountEur'] }],
    ['a missing mandatory document', { missingDocuments: ['insurance' as const] }],
  ] satisfies Array<[string, Partial<CarrierReadinessInputs>]>)(
    'own braki danych → pendingData, not ready, fleet complete (%s)',
    (_label, override) => {
      const r = deriveReadiness(inputs(override));
      expect(r.pendingData).toBe(true);
      expect(r.pendingFleet).toBe(false);
      expect(r.incompleteFleet).toBe(false);
      expect(r.ready).toBe(false);
    },
  );

  // docs/37 decision 7 — a marked record blocks only itself.
  it.each([
    ['a marked active vehicle', { pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 } }],
    ['a marked active trailer', { pendingFleet: { vehicles: 0, trailers: 1, drivers: 0 } }],
    ['a marked active driver', { pendingFleet: { vehicles: 0, trailers: 0, drivers: 1 } }],
    ['many marked records', { pendingFleet: { vehicles: 5, trailers: 2, drivers: 3 } }],
  ] satisfies Array<[string, Partial<CarrierReadinessInputs>]>)(
    'fleet marks only → pendingFleet, STILL ready (%s)',
    (_label, override) => {
      const r = deriveReadiness(inputs(override));
      expect(r.pendingFleet).toBe(true);
      expect(r.pendingData).toBe(false);
      expect(r.ready).toBe(true);
    },
  );

  it('own marks AND fleet marks → both flags, not ready (the own part decides)', () => {
    const r = deriveReadiness(
      inputs({ pendingFields: ['nip'], pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 } }),
    );
    expect(r).toMatchObject({ pendingData: true, pendingFleet: true, ready: false });
  });
});

describe('readinessToAttentionReasons', () => {
  it('empty when ready', () => {
    expect(readinessToAttentionReasons(deriveReadiness(inputs()))).toEqual([]);
  });
  it('incompleteFleet alone', () => {
    expect(
      readinessToAttentionReasons(deriveReadiness(inputs({ activeDrivers: 0 }))),
    ).toEqual(['incompleteFleet']);
  });
  it('pendingData alone', () => {
    expect(
      readinessToAttentionReasons(deriveReadiness(inputs({ pendingFields: ['nip'] }))),
    ).toEqual(['pendingData']);
  });
  it('pendingFleet alone — the carrier is ready but still counts for the opiekun (docs/37 decision 14)', () => {
    const r = deriveReadiness(inputs({ pendingFleet: { vehicles: 0, trailers: 1, drivers: 0 } }));
    expect(r.ready).toBe(true);
    expect(readinessToAttentionReasons(r)).toEqual(['pendingFleet']);
  });
  it('both blocking reasons, in a fixed order', () => {
    expect(
      readinessToAttentionReasons(
        deriveReadiness(inputs({ activeTrailers: 0, missingDocuments: ['registry_unset'] })),
      ),
    ).toEqual(['incompleteFleet', 'pendingData']);
  });
  it('all three, in a fixed order', () => {
    expect(
      readinessToAttentionReasons(
        deriveReadiness(
          inputs({
            activeDrivers: 0,
            pendingFields: ['phone'],
            pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 },
          }),
        ),
      ),
    ).toEqual(['incompleteFleet', 'pendingData', 'pendingFleet']);
  });
});

// ─── Row → inputs ─────────────────────────────────────────

function doc(category: CarrierApprovedDocument['category']): CarrierApprovedDocument {
  return { category, status: 'approved', expiresAt: null, createdAt: NOW };
}

/**
 * The readiness-relevant part of a `CarrierRow`: a complete fleet, nothing
 * pending, OCP + CEIDG approved. The rest of the row is irrelevant here.
 */
function carrierRow(overrides: Partial<CarrierRow> = {}): CarrierRow {
  return {
    id: 'c-1',
    counts: { vehicles: 1, trailers: 1, drivers: 1 },
    pendingFields: [],
    pendingFleet: { vehicles: 0, trailers: 0, drivers: 0 },
    registryKind: 'ceidg',
    cabotageDe: false,
    approvedDocuments: [doc('insurance'), doc('ceidg')],
    ...overrides,
  } as CarrierRow;
}

describe('readinessInputsOf / claimDataIncompleteOf', () => {
  it('maps the counts, marks, pending children and the missing documents', () => {
    expect(
      readinessInputsOf(
        carrierRow({
          counts: { vehicles: 2, trailers: 3, drivers: 4 },
          pendingFields: ['phone'],
          pendingFleet: { vehicles: 1, trailers: 0, drivers: 2 },
          cabotageDe: true,
          approvedDocuments: [doc('ceidg')],
        }),
      ),
    ).toEqual({
      activeVehicles: 2,
      activeTrailers: 3,
      activeDrivers: 4,
      pendingFields: ['phone'],
      missingDocuments: ['insurance', 'cabotage_de_insurance'],
      pendingFleet: { vehicles: 1, trailers: 0, drivers: 2 },
    });
  });

  it('without a trip (legacy wniosek): own marks or documents missing NOW — NOT the fleet marks', () => {
    expect(claimDataIncompleteOf(carrierRow(), null)).toBe(false);
    expect(claimDataIncompleteOf(carrierRow({ pendingFields: ['email'] }), null)).toBe(true);
    expect(claimDataIncompleteOf(carrierRow({ approvedDocuments: [doc('insurance')] }), null)).toBe(
      true,
    );
    expect(claimDataIncompleteOf(carrierRow({ registryKind: null }), null)).toBe(true);
    expect(
      claimDataIncompleteOf(
        carrierRow({ pendingFleet: { vehicles: 3, trailers: 1, drivers: 1 } }),
        null,
      ),
    ).toBe(false);
  });

  // User decision 2026-11-18 — company documents «departure OR now»; the marks
  // (carrier's and the trip's records) stay «now».
  describe('with a trip — documents «departure OR now», marks «now»', () => {
    const trip = (overrides: Partial<TripClaimData> = {}): TripClaimData => ({
      pendingRecords: false,
      carrierDocsCompleteAtDeparture: true,
      ...overrides,
    });
    const docsMissingNow = carrierRow({ approvedDocuments: [doc('ceidg')] });

    it.each<[string, Partial<CarrierRow>, Partial<TripClaimData>, boolean]>([
      ['complete now, complete at departure', {}, {}, false],
      // The user's example for the carrier documents: there for the trip, gone now.
      ['missing now, complete at departure', { approvedDocuments: [doc('ceidg')] }, {}, false],
      // Uploaded since — «now» unblocks too.
      ['complete now, missing at departure', {}, { carrierDocsCompleteAtDeparture: false }, false],
      ['complete now, no snapshot', {}, { carrierDocsCompleteAtDeparture: null }, false],
      ['missing now AND at departure', { approvedDocuments: [doc('ceidg')] }, { carrierDocsCompleteAtDeparture: false }, true],
      ['missing now, no snapshot (pre-release trip) → «now»', { approvedDocuments: [doc('ceidg')] }, { carrierDocsCompleteAtDeparture: null }, true],
      ['kabotaż DE switched on since, policy missing now, complete at departure', { cabotageDe: true }, {}, false],
      // Marks are never covered by the snapshot.
      ['a mark on the carrier now, documents complete at departure', { pendingFields: ['nip'] }, {}, true],
      ["a mark on the trip's records now", {}, { pendingRecords: true }, true],
      ["documents saved by the snapshot, the trip's records marked", { approvedDocuments: [doc('ceidg')] }, { pendingRecords: true }, true],
    ])('%s → %s', (_label, carrier, tripOverrides, expected) => {
      expect(claimDataIncompleteOf(carrierRow(carrier), trip(tripOverrides))).toBe(expected);
    });

    it('a delegation that is gone (trip null) → the carrier «now»', () => {
      expect(claimDataIncompleteOf(docsMissingNow, null)).toBe(true);
    });
  });

  it('a document awaiting approval is not on the row (approved only) → still missing', () => {
    // The repository selects approved, live files only; an uploaded OCP still
    // waiting for the opiekun is simply absent here.
    expect(readinessInputsOf(carrierRow({ approvedDocuments: [doc('ceidg')] })).missingDocuments)
      .toEqual(['insurance']);
  });
});

// ─── Service ──────────────────────────────────────────────

function makeService(opts: {
  carrier: CarrierRow | null;
  tripPending?: boolean;
  /** `Delegation.carrierDocsCompleteAtDeparture` of the trip (default `true`). */
  docsAtDeparture?: boolean | null;
  /** The delegation is gone → `findTripClaimData` answers `null`. */
  noTrip?: boolean;
}) {
  const findById = jest.fn(async () => opts.carrier);
  const findTripClaimData = jest.fn(
    async (): Promise<TripClaimData | null> =>
      opts.noTrip
        ? null
        : {
            pendingRecords: opts.tripPending ?? false,
            carrierDocsCompleteAtDeparture:
              opts.docsAtDeparture === undefined ? true : opts.docsAtDeparture,
          },
  );
  const carriers = { findById, findTripClaimData } as unknown as CarriersRepository;
  return {
    svc: new CarrierReadinessService(carriers),
    findById,
    findTripClaimData,
  };
}

describe('CarrierReadinessService.forCarrier', () => {
  it('ready: full fleet, nothing pending, documents approved', async () => {
    const { svc, findById } = makeService({ carrier: carrierRow() });
    await expect(svc.forCarrier('c-1')).resolves.toMatchObject({
      ready: true,
      pendingData: false,
    });
    expect(findById).toHaveBeenCalledTimes(1);
  });

  it('not ready: missing trailer', async () => {
    const { svc } = makeService({
      carrier: carrierRow({ counts: { vehicles: 1, trailers: 0, drivers: 1 } }),
    });
    const r = await svc.forCarrier('c-1');
    expect(r.ready).toBe(false);
    expect(r.incompleteFleet).toBe(true);
  });

  it('not ready: missing driver', async () => {
    const { svc } = makeService({
      carrier: carrierRow({ counts: { vehicles: 1, trailers: 1, drivers: 0 } }),
    });
    const r = await svc.forCarrier('c-1');
    expect(r.ready).toBe(false);
    expect(r.incompleteFleet).toBe(true);
  });

  it.each([
    ['a mark on the carrier', { pendingFields: ['accountEur'] }],
    ['the import placeholder e-mail mark', { pendingFields: ['email'] }],
    ['no approved OCP', { approvedDocuments: [doc('ceidg')] }],
    ['no registry kind', { registryKind: null }],
    ['a KRS carrier with a CEIDG file only', { registryKind: 'krs' as const }],
    ['kabotaż DE without its policy', { cabotageDe: true }],
  ] satisfies Array<[string, Partial<CarrierRow>]>)(
    'not ready — pendingData: %s',
    async (_label, overrides) => {
      const { svc } = makeService({ carrier: carrierRow(overrides) });
      const r = await svc.forCarrier('c-1');
      expect(r).toMatchObject({ incompleteFleet: false, pendingData: true, ready: false });
    },
  );

  it.each([
    ['a marked active vehicle', { pendingFleet: { vehicles: 1, trailers: 0, drivers: 0 } }],
    ['a marked active trailer', { pendingFleet: { vehicles: 0, trailers: 1, drivers: 0 } }],
    ['a marked active driver', { pendingFleet: { vehicles: 0, trailers: 0, drivers: 1 } }],
  ] satisfies Array<[string, Partial<CarrierRow>]>)(
    'READY with fleet marks only — pendingFleet: %s (docs/37 decision 7)',
    async (_label, overrides) => {
      const { svc } = makeService({ carrier: carrierRow(overrides) });
      const r = await svc.forCarrier('c-1');
      expect(r).toMatchObject({ pendingData: false, pendingFleet: true, ready: true });
    },
  );

  it('marked inactive / deleted children do not count — they are absent from pendingFleet', async () => {
    // `pendingFleet` comes from the repository's filtered nested selects
    // (active, live children only — carriers.repository.spec.ts). A carrier
    // whose only marked records are inactive or deleted reads `0` there.
    const { svc } = makeService({ carrier: carrierRow() });
    await expect(svc.forCarrier('c-1')).resolves.toMatchObject({ ready: true });
  });

  it('404 when the carrier does not exist', async () => {
    const { svc } = makeService({ carrier: null });
    await expect(svc.forCarrier('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('CarrierReadinessService.forCarriers (batched, pure)', () => {
  it('derives per-id without touching repos', () => {
    const { svc, findById } = makeService({ carrier: null });
    const out = svc.forCarriers(
      new Map<string, CarrierReadinessInputs>([
        ['ready', inputs()],
        ['incomplete', inputs({ activeVehicles: 0 })],
        ['pending', inputs({ pendingFleet: { vehicles: 0, trailers: 0, drivers: 1 } })],
      ]),
    );
    expect(out.get('ready')?.ready).toBe(true);
    expect(out.get('incomplete')?.incompleteFleet).toBe(true);
    expect(out.get('incomplete')?.ready).toBe(false);
    expect(out.get('pending')?.pendingData).toBe(false);
    expect(out.get('pending')?.pendingFleet).toBe(true);
    expect(out.get('pending')?.ready).toBe(true);
    expect(findById).not.toHaveBeenCalled();
  });
});

// docs/36 decisions 10, 16 — the wniosek / reklamacja block, scoped to one trip.
describe('CarrierReadinessService.claimDataIncomplete', () => {
  it('complete carrier, clean trip → false', async () => {
    const { svc, findTripClaimData } = makeService({ carrier: carrierRow() });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(false);
    expect(findTripClaimData).toHaveBeenCalledWith('deleg-1');
  });

  it("the trip's vehicle / trailer / driver holds marks → true", async () => {
    const { svc } = makeService({ carrier: carrierRow(), tripPending: true });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
  });

  it("marks on the carrier's OTHER records do not block a trip", async () => {
    const { svc } = makeService({
      carrier: carrierRow({ pendingFleet: { vehicles: 4, trailers: 2, drivers: 3 } }),
      tripPending: false,
    });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(false);
  });

  it("a mark on the carrier blocks every trip — the trip is not read", async () => {
    const { svc, findTripClaimData } = makeService({ carrier: carrierRow({ pendingFields: ['nip'] }) });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
    expect(findTripClaimData).not.toHaveBeenCalled();
  });

  describe('a mandatory document missing NOW — «departure OR now» (decision 2026-11-18)', () => {
    const missingNow = () => carrierRow({ approvedDocuments: [doc('ceidg')] });

    it('complete at departure → not blocked (the document was there for the trip)', async () => {
      const { svc, findTripClaimData } = makeService({ carrier: missingNow(), docsAtDeparture: true });
      await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(false);
      expect(findTripClaimData).toHaveBeenCalledWith('deleg-1');
    });

    it('missing at departure too → blocked', async () => {
      const { svc } = makeService({ carrier: missingNow(), docsAtDeparture: false });
      await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
    });

    it('no snapshot (pre-release trip) → blocked, «now» decides', async () => {
      const { svc } = makeService({ carrier: missingNow(), docsAtDeparture: null });
      await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
    });

    it('the delegation is gone → blocked, «now» decides', async () => {
      const { svc } = makeService({ carrier: missingNow(), noTrip: true });
      await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
    });

    it("complete at departure, but the trip's records hold marks now → blocked", async () => {
      const { svc } = makeService({ carrier: missingNow(), docsAtDeparture: true, tripPending: true });
      await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(true);
    });
  });

  it('missing at departure, uploaded and approved since → not blocked («now» also counts)', async () => {
    const { svc } = makeService({ carrier: carrierRow(), docsAtDeparture: false });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(false);
  });

  it('an incomplete fleet is NOT a claim block (readiness only)', async () => {
    const { svc } = makeService({
      carrier: carrierRow({ counts: { vehicles: 1, trailers: 0, drivers: 0 } }),
    });
    await expect(svc.claimDataIncomplete('c-1', 'deleg-1')).resolves.toBe(false);
  });

  it('a legacy wniosek without an outing checks the carrier only, documents «now»', async () => {
    const clean = makeService({ carrier: carrierRow(), tripPending: true });
    await expect(clean.svc.claimDataIncomplete('c-1', null)).resolves.toBe(false);
    expect(clean.findTripClaimData).not.toHaveBeenCalled();

    const marked = makeService({ carrier: carrierRow({ pendingFields: ['phone'] }) });
    await expect(marked.svc.claimDataIncomplete('c-1', null)).resolves.toBe(true);

    const noOcp = makeService({ carrier: carrierRow({ approvedDocuments: [doc('ceidg')] }) });
    await expect(noOcp.svc.claimDataIncomplete('c-1', null)).resolves.toBe(true);
    expect(noOcp.findTripClaimData).not.toHaveBeenCalled();
  });

  it('departure readiness (forCarrier) stays «now» — no snapshot is consulted', async () => {
    const { svc, findTripClaimData } = makeService({
      carrier: carrierRow({ approvedDocuments: [doc('ceidg')] }),
      docsAtDeparture: true,
    });
    await expect(svc.forCarrier('c-1')).resolves.toMatchObject({ pendingData: true, ready: false });
    expect(findTripClaimData).not.toHaveBeenCalled();
  });

  it('404 when the carrier does not exist', async () => {
    const { svc } = makeService({ carrier: null });
    await expect(svc.claimDataIncomplete('missing', 'deleg-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
