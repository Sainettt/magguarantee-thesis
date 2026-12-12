/**
 * Integration tests for the phase3_blocks SQL CHECK constraints.
 *
 * These tests connect to the local Postgres instance referenced by
 * `DATABASE_URL` and verify that:
 *   1. `claim_accepted_payment_complete` rejects ZAAKCEPTOWANO with NULL
 *      `orderNumber`/`orderDate`/`amountApproved`.
 *
 * (The former `vehicle_gps_device_when_gps_on` CHECK was DROPPED on 2026-06-17
 * together with the `vehicles.gps` column, so there is no conditional
 * constraint to test. History: the device-number column `gpsMobilePhone` went
 * nullable in 2026-07 and was dropped in docs/31 stage 12 — the number lives
 * in `gps_devices`.)
 *
 * Each test is self-contained: it creates the minimum needed parent rows
 * (User → Carrier → Vehicle), executes the bad insert via raw SQL, and
 * tears its data down. A constraint violation is recognized by Postgres'
 * sqlState `23514` (check_violation).
 *
 * Skipped when `DATABASE_URL` is not set (e.g. unit-test-only CI lane).
 */

import { prisma } from '@magguarantee/database';

const SKIP_REASON = 'DATABASE_URL not set — skipping constraint integration tests';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

if (!process.env.DATABASE_URL) {
  // eslint-disable-next-line no-console
  console.log(SKIP_REASON);
}

interface ConstraintError {
  code?: string;
  meta?: { code?: string };
  message: string;
}

/**
 * Prisma wraps Postgres errors. The raw `executeRawUnsafe` path surfaces
 * the underlying SQLSTATE via `code` (Prisma `P2010`) plus `meta.code`
 * (`23514` = check_violation).
 */
function isCheckViolation(err: unknown): boolean {
  const e = err as ConstraintError;
  if (!e || typeof e !== 'object') return false;
  if (e.meta?.code === '23514') return true;
  return /23514|check_violation|check constraint/i.test(e.message);
}

describeIfDb('phase3_blocks CHECK constraints', () => {
  let userId: string;
  let carrierId: string;
  let opiekunId: string;
  const cleanupIds: { vehicles: string[]; claims: string[] } = {
    vehicles: [],
    claims: [],
  };

  beforeAll(async () => {
    // Create an opiekun + carrier we can attach vehicles/claims to.
    const opiekun = await prisma.user.create({
      data: {
        login: `checktest-op-${Date.now()}`,
        email: `checktest-op-${Date.now()}@example.com`,
        passwordHash: 'placeholder',
        role: 'opiekun',
        name: 'Check Op',
      },
    });
    opiekunId = opiekun.id;

    const carrierUser = await prisma.user.create({
      data: {
        login: `checktest-car-${Date.now()}`,
        email: `checktest-car-${Date.now()}@example.com`,
        passwordHash: 'placeholder',
        role: 'przewoznik',
        name: 'Check Carrier',
      },
    });
    userId = carrierUser.id;

    const carrier = await prisma.carrier.create({
      data: {
        userId: carrierUser.id,
        opiekunId: opiekun.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'Test',
        phone: '+480000',
        ordersEmail: 'orders@example.com',
        accountEur: 'PL00',
        insuranceValue: 100000,
        companyAddress: 'ul. Testowa 1',
      },
    });
    carrierId = carrier.id;
  });

  afterAll(async () => {
    for (const id of cleanupIds.claims) {
      await prisma.claim.deleteMany({ where: { id } });
    }
    for (const id of cleanupIds.vehicles) {
      await prisma.vehicle.deleteMany({ where: { id } });
    }
    if (carrierId) {
      await prisma.carrier.deleteMany({ where: { id: carrierId } });
    }
    if (userId) {
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    if (opiekunId) {
      await prisma.user.deleteMany({ where: { id: opiekunId } });
    }
    await prisma.$disconnect();
  });

  it('claim_accepted_payment_complete rejects ZAAKCEPTOWANO with NULL orderNumber', async () => {
    // First make a vehicle to anchor the claim to.
    const vehicle = await prisma.vehicle.create({
      data: {
        carrierId,
        plateNumber: `CHK-CL-${Date.now()}`,
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
    });
    cleanupIds.vehicles.push(vehicle.id);

    let caught: unknown;
    try {
      // Insert a ZAAKCEPTOWANO row with null orderNumber — must be rejected.
      await prisma.claim.create({
        data: {
          nrZgl: `CHK-CL-${Date.now()}`,
          carrierId,
          vehicleId: vehicle.id,
          vehiclePlateSnapshot: vehicle.plateNumber,
          dateStart: new Date('2026-04-01'),
          dateEnd: new Date('2026-04-30'),
          timeFrom: '08:00',
          timeTo: '17:00',
          drivenDays: 20,
          mileage: 8000,
          kmPerDay: 400,
          kmGuaranteed: 10800,
          kmDifference: 2800,
          paymentEur: 1400,
          ratePerKmEffective: 0.5,
          status: 'ZAAKCEPTOWANO',
          // The CHECK demands orderNumber, orderDate, amountApproved.
          orderNumber: null,
          orderDate: null,
          amountApproved: null,
        },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(isCheckViolation(caught)).toBe(true);
  });

  it('claim_accepted_payment_complete accepts NA_WERYFIKACJI with NULL orderNumber', async () => {
    const vehicle = await prisma.vehicle.create({
      data: {
        carrierId,
        plateNumber: `CHK-CL2-${Date.now()}`,
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
    });
    cleanupIds.vehicles.push(vehicle.id);

    const claim = await prisma.claim.create({
      data: {
        nrZgl: `CHK-CL2-${Date.now()}`,
        carrierId,
        vehicleId: vehicle.id,
        vehiclePlateSnapshot: vehicle.plateNumber,
        dateStart: new Date('2026-04-01'),
        dateEnd: new Date('2026-04-30'),
        timeFrom: '08:00',
        timeTo: '17:00',
        drivenDays: 20,
        mileage: 8000,
        kmPerDay: 400,
        kmGuaranteed: 10800,
        kmDifference: 2800,
        paymentEur: 1400,
        ratePerKmEffective: 0.5,
        // NA_WERYFIKACJI is the carrier-submit default — NULL fields ok.
        status: 'NA_WERYFIKACJI',
        orderNumber: null,
        orderDate: null,
        amountApproved: null,
      },
    });
    cleanupIds.claims.push(claim.id);
    expect(claim.id).toBeTruthy();
  });
});

/**
 * docs/28 — the database half of `lider ⇒ role ∈ LIDER_ROLES`
 * (migration 20260925120000_user_lider_flag). The api services refuse the same
 * pairs with 422 `USER_LIDER_REQUIRES_LIDER_ROLE` before a write; these tests
 * pin the guarantee underneath them.
 */
describeIfDb('docs/28 lider CHECK constraints', () => {
  const stamp = `${Date.now()}`;
  const userIds: string[] = [];
  const mappingCodes: string[] = [];

  async function createUser(role: 'planista' | 'weryfikator' | 'admin', lider: boolean): Promise<string> {
    const n = userIds.length;
    const user = await prisma.user.create({
      data: {
        login: `checktest-lider-${stamp}-${n}`,
        email: `checktest-lider-${stamp}-${n}@example.com`,
        passwordHash: 'placeholder',
        role,
        lider,
        name: 'Check Lider',
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  async function violation(p: Promise<unknown>): Promise<boolean> {
    try {
      await p;
    } catch (err) {
      return isCheckViolation(err);
    }
    return false;
  }

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.stanowiskoRoleMapping.deleteMany({ where: { stanowiskoCode: { in: mappingCodes } } });
    await prisma.$disconnect();
  });

  it('user_lider_requires_lider_role accepts planista + lider', async () => {
    const id = await createUser('planista', true);
    expect(id).toBeTruthy();
  });

  it.each(['weryfikator', 'admin'] as const)(
    'user_lider_requires_lider_role rejects %s + lider on insert',
    async (role) => {
      const n = userIds.length;
      await expect(
        violation(
          prisma.user.create({
            data: {
              login: `checktest-lider-bad-${stamp}-${role}-${n}`,
              email: `checktest-lider-bad-${stamp}-${role}-${n}@example.com`,
              passwordHash: 'placeholder',
              role,
              lider: true,
            },
          }),
        ),
      ).resolves.toBe(true);
    },
  );

  it('user_lider_requires_lider_role rejects a role change that strands the flag', async () => {
    // The partial-PATCH case the service refuses with 422 (docs/28 rule D.4).
    const id = await createUser('planista', true);
    await expect(
      violation(prisma.user.update({ where: { id }, data: { role: 'weryfikator' } })),
    ).resolves.toBe(true);
    // …and accepts the same change when the flag goes in the same UPDATE.
    const updated = await prisma.user.update({
      where: { id },
      data: { role: 'weryfikator', lider: false },
    });
    expect(updated).toMatchObject({ role: 'weryfikator', lider: false });
  });

  it('stanowisko_role_mapping_lider_requires_lider_role accepts planista + lider', async () => {
    const code = `CHK_LIDER_OK_${stamp}`;
    mappingCodes.push(code);
    const row = await prisma.stanowiskoRoleMapping.create({
      data: { stanowiskoCode: code, stanowiskoName: 'Check', role: 'planista', lider: true },
    });
    expect(row.lider).toBe(true);
  });

  it('stanowisko_role_mapping_lider_requires_lider_role rejects weryfikator + lider', async () => {
    const code = `CHK_LIDER_BAD_${stamp}`;
    mappingCodes.push(code);
    await expect(
      violation(
        prisma.stanowiskoRoleMapping.create({
          data: { stanowiskoCode: code, stanowiskoName: 'Check', role: 'weryfikator', lider: true },
        }),
      ),
    ).resolves.toBe(true);
  });
});

/**
 * docs/31 §5.1 — CHECK `vehicle_daily_km_state_km` (migration
 * 20261104120000_kontrola_stage1_daily_km_explanation_app_config):
 *   idle  ⇒ km IS NULL                ("nie jeździ", the carrier's fault)
 *   drove ⇒ km IS NULL OR km >= 0     (`0` = w trasie without a load)
 * The api refuses the same pairs with 422 (`_normalizeStateKm`, Zod
 * `SetVehicleDailyKmSchema`) before a write; these tests pin the guarantee
 * underneath them. Each row gets its own day (`@@unique([vehicleId, date])`).
 *
 * docs/34 (migration 20261109120000_daily_km_decimal_gps_import): `km` is
 * DECIMAL(7,1) — the CHECK carried over; a second decimal is rounded by
 * Postgres, ≥ 1 000 000 overflows; `source` gained `gps_import`.
 */
describeIfDb('docs/31 vehicle_daily_km_state_km CHECK', () => {
  const stamp = `${Date.now()}`;
  const userIds: string[] = [];
  let carrierId: string | undefined;
  let vehicleId = '';

  async function violation(p: Promise<unknown>): Promise<boolean> {
    try {
      await p;
    } catch (err) {
      return isCheckViolation(err);
    }
    return false;
  }

  function day(state: 'drove' | 'idle', km: number | null, date: string) {
    return prisma.vehicleDailyKm.create({
      data: { vehicleId, date: new Date(`${date}T00:00:00.000Z`), state, km },
    });
  }

  /** `km` is DECIMAL(7,1) since docs/34 — Prisma hands out a `Decimal`; compare as a number. */
  async function storedKm(p: Promise<{ km: unknown; state: string }>): Promise<{ state: string; km: number | null }> {
    const row = await p;
    return { state: row.state, km: row.km === null ? null : Number(row.km) };
  }

  beforeAll(async () => {
    const opiekun = await prisma.user.create({
      data: {
        login: `checktest-dk-op-${stamp}`,
        email: `checktest-dk-op-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'opiekun',
        name: 'Check DK Op',
      },
    });
    userIds.push(opiekun.id);
    const carrierUser = await prisma.user.create({
      data: {
        login: `checktest-dk-car-${stamp}`,
        email: `checktest-dk-car-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'przewoznik',
        name: 'Check DK Carrier',
      },
    });
    userIds.push(carrierUser.id);
    const carrier = await prisma.carrier.create({
      data: {
        userId: carrierUser.id,
        opiekunId: opiekun.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'Test',
        phone: '+480000',
        ordersEmail: 'orders@example.com',
        accountEur: 'PL00',
        insuranceValue: 100000,
        companyAddress: 'ul. Testowa 1',
      },
    });
    carrierId = carrier.id;
    const vehicle = await prisma.vehicle.create({
      data: {
        carrierId,
        plateNumber: `CHK-DK-${stamp}`,
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
    });
    vehicleId = vehicle.id;
  });

  afterAll(async () => {
    // `vehicle_daily_km.vehicleId` is ON DELETE CASCADE.
    if (vehicleId) await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    if (carrierId) await prisma.carrier.deleteMany({ where: { id: carrierId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('accepts drove 0 (w trasie without a load)', async () => {
    await expect(storedKm(day('drove', 0, '2026-11-02'))).resolves.toEqual({ state: 'drove', km: 0 });
  });

  it('accepts drove with km > 0 and idle with km NULL', async () => {
    await expect(storedKm(day('drove', 540, '2026-11-03'))).resolves.toMatchObject({ km: 540 });
    await expect(storedKm(day('idle', null, '2026-11-04'))).resolves.toEqual({ state: 'idle', km: null });
  });

  it('accepts drove with km NULL (kept open for future GPS rows)', async () => {
    await expect(storedKm(day('drove', null, '2026-11-05'))).resolves.toMatchObject({ km: null });
  });

  // docs/34 (migration 20261109120000_daily_km_decimal_gps_import): DECIMAL(7,1).
  it('stores a fractional km exactly (632.7) and the max 999 999.9', async () => {
    await expect(storedKm(day('drove', 632.7, '2026-10-01'))).resolves.toEqual({ state: 'drove', km: 632.7 });
    await expect(storedKm(day('drove', 999_999.9, '2026-10-02'))).resolves.toMatchObject({ km: 999_999.9 });
  });

  it('rounds a second decimal on write (632.75 → 632.8) — the api refuses it before (Zod / 422)', async () => {
    await expect(storedKm(day('drove', 632.75, '2026-10-03'))).resolves.toMatchObject({ km: 632.8 });
  });

  it('a value rounding to ≥ 1 000 000 overflows (not a CHECK violation — the api caps it)', async () => {
    let caught: unknown;
    try {
      await day('drove', 999_999.95, '2026-10-04');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(isCheckViolation(caught)).toBe(false);
  });

  it('rejects drove -0.1 (fractional negative)', async () => {
    await expect(violation(day('drove', -0.1, '2026-10-05'))).resolves.toBe(true);
  });

  it('accepts source gps_import (docs/34 decision 11)', async () => {
    const row = await prisma.vehicleDailyKm.create({
      data: {
        vehicleId,
        date: new Date('2026-10-06T00:00:00.000Z'),
        state: 'drove',
        km: 455.9,
        source: 'gps_import',
      },
    });
    expect(row.source).toBe('gps_import');
    expect(Number(row.km)).toBe(455.9);
  });

  it.each([0, 5])('rejects idle with km = %d', async (km) => {
    await expect(violation(day('idle', km, km === 0 ? '2026-11-06' : '2026-11-07'))).resolves.toBe(true);
  });

  it('rejects drove -1', async () => {
    await expect(violation(day('drove', -1, '2026-11-09'))).resolves.toBe(true);
  });

  it('rejects an UPDATE that strands km on an idle row', async () => {
    const row = await day('drove', 120, '2026-11-10');
    await expect(
      violation(prisma.vehicleDailyKm.update({ where: { id: row.id }, data: { state: 'idle' } })),
    ).resolves.toBe(true);
  });
});

/**
 * Stage 14 (docs/31 follow-up, 2026-11-05) — CHECK
 * `trailer_side_clearance_non_negative` (migration
 * 20261105120000_trailer_side_clearance_metres): `Trailer.sideClearance`
 * (metres, DECIMAL(8,2), was `sideClearanceCm`) >= 0. Only the lower bound is
 * in the DB — the 5.00 m cap is Zod-only (older rows may exceed it), so a value
 * above it must be ACCEPTED here.
 */
describeIfDb('stage 14 trailer_side_clearance_non_negative CHECK', () => {
  const stamp = `${Date.now()}`;
  const userIds: string[] = [];
  let carrierId = '';
  let trailerTypeId = '';
  let n = 0;

  async function violation(p: Promise<unknown>): Promise<boolean> {
    try {
      await p;
    } catch (err) {
      return isCheckViolation(err);
    }
    return false;
  }

  function trailer(sideClearance: number) {
    n += 1;
    return prisma.trailer.create({
      data: { carrierId, trailerTypeId, plateNumber: `CHK-SC-${stamp}-${n}`, sideClearance },
    });
  }

  beforeAll(async () => {
    const opiekun = await prisma.user.create({
      data: {
        login: `checktest-sc-op-${stamp}`,
        email: `checktest-sc-op-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'opiekun',
        name: 'Check SC Op',
      },
    });
    userIds.push(opiekun.id);
    const carrierUser = await prisma.user.create({
      data: {
        login: `checktest-sc-car-${stamp}`,
        email: `checktest-sc-car-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'przewoznik',
        name: 'Check SC Carrier',
      },
    });
    userIds.push(carrierUser.id);
    const carrier = await prisma.carrier.create({
      data: {
        userId: carrierUser.id,
        opiekunId: opiekun.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'Test',
        phone: '+480000',
        ordersEmail: 'orders@example.com',
        accountEur: 'PL00',
        insuranceValue: 100000,
        companyAddress: 'ul. Testowa 1',
      },
    });
    carrierId = carrier.id;
    const type = await prisma.trailerType.create({ data: { name: `CHK-SC-${stamp}` } });
    trailerTypeId = type.id;
  });

  afterAll(async () => {
    // `trailers.carrierId` / `trailerTypeId` are RESTRICT — trailers go first.
    if (carrierId) await prisma.trailer.deleteMany({ where: { carrierId } });
    if (trailerTypeId) await prisma.trailerType.deleteMany({ where: { id: trailerTypeId } });
    if (carrierId) await prisma.carrier.deleteMany({ where: { id: carrierId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('accepts 0 and stores metres with two decimals', async () => {
    const zero = await trailer(0);
    expect(zero.sideClearance.toFixed(2)).toBe('0.00');
    const demo = await trailer(2.7);
    expect(demo.sideClearance.toFixed(2)).toBe('2.70');
  });

  it('accepts a value above the 5.00 m form limit (no DB upper bound)', async () => {
    const row = await trailer(12.5);
    expect(row.sideClearance.toFixed(2)).toBe('12.50');
  });

  it('rejects -0.01 on insert', async () => {
    await expect(violation(trailer(-0.01))).resolves.toBe(true);
  });

  it('rejects an UPDATE to a negative value', async () => {
    const row = await trailer(2.5);
    await expect(
      violation(prisma.trailer.update({ where: { id: row.id }, data: { sideClearance: -1 } })),
    ).resolves.toBe(true);
  });
});

/**
 * Certyfikat XL — 3 states (owner decisions 2026-11-23, migration
 * 20261123120000_trailer_cert_xl_valid): CHECK
 * `trailer_cert_xl_valid_when_cert_xl` = `("certXl" IS TRUE) = ("certXlValid"
 * IS NOT NULL)`. `certXlValid` (true = «Jest, ważny», false = «Jest,
 * nieważny») is set exactly when `certXl` is true; with `certXl` NULL / false
 * («Brak») it must be NULL. The api writes both in one statement.
 */
describeIfDb('trailer_cert_xl_valid_when_cert_xl CHECK', () => {
  const stamp = `${Date.now()}`;
  const userIds: string[] = [];
  let carrierId = '';
  let trailerTypeId = '';
  let n = 0;

  async function violation(p: Promise<unknown>): Promise<boolean> {
    try {
      await p;
    } catch (err) {
      return isCheckViolation(err);
    }
    return false;
  }

  function trailer(certXl: boolean | null, certXlValid: boolean | null) {
    n += 1;
    return prisma.trailer.create({
      data: {
        carrierId,
        trailerTypeId,
        plateNumber: `CHK-XL-${stamp}-${n}`,
        sideClearance: 2.5,
        certXl,
        certXlValid,
      },
    });
  }

  beforeAll(async () => {
    const opiekun = await prisma.user.create({
      data: {
        login: `checktest-xl-op-${stamp}`,
        email: `checktest-xl-op-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'opiekun',
        name: 'Check XL Op',
      },
    });
    userIds.push(opiekun.id);
    const carrierUser = await prisma.user.create({
      data: {
        login: `checktest-xl-car-${stamp}`,
        email: `checktest-xl-car-${stamp}@example.com`,
        passwordHash: 'placeholder',
        role: 'przewoznik',
        name: 'Check XL Carrier',
      },
    });
    userIds.push(carrierUser.id);
    const carrier = await prisma.carrier.create({
      data: {
        userId: carrierUser.id,
        opiekunId: opiekun.id,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'Test',
        phone: '+480000',
        ordersEmail: 'orders@example.com',
        accountEur: 'PL00',
        insuranceValue: 100000,
        companyAddress: 'ul. Testowa 1',
      },
    });
    carrierId = carrier.id;
    const type = await prisma.trailerType.create({ data: { name: `CHK-XL-${stamp}` } });
    trailerTypeId = type.id;
  });

  afterAll(async () => {
    // `trailers.carrierId` / `trailerTypeId` are RESTRICT — trailers go first.
    if (carrierId) await prisma.trailer.deleteMany({ where: { carrierId } });
    if (trailerTypeId) await prisma.trailerType.deleteMany({ where: { id: trailerTypeId } });
    if (carrierId) await prisma.carrier.deleteMany({ where: { id: carrierId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('accepts the four legal pairs: Brak (NULL / false, NULL), ważny, nieważny', async () => {
    await expect(trailer(null, null)).resolves.toMatchObject({ certXl: null, certXlValid: null });
    await expect(trailer(false, null)).resolves.toMatchObject({ certXl: false, certXlValid: null });
    await expect(trailer(true, true)).resolves.toMatchObject({ certXl: true, certXlValid: true });
    await expect(trailer(true, false)).resolves.toMatchObject({ certXl: true, certXlValid: false });
  });

  it('rejects certXl = true without certXlValid', async () => {
    await expect(violation(trailer(true, null))).resolves.toBe(true);
  });

  it('rejects certXlValid set while certXl is false or NULL', async () => {
    await expect(violation(trailer(false, true))).resolves.toBe(true);
    await expect(violation(trailer(false, false))).resolves.toBe(true);
    await expect(violation(trailer(null, true))).resolves.toBe(true);
  });

  it('rejects an UPDATE that strands certXlValid (certXl → false only)', async () => {
    const row = await trailer(true, true);
    await expect(
      violation(prisma.trailer.update({ where: { id: row.id }, data: { certXl: false } })),
    ).resolves.toBe(true);
  });

  it('accepts switching both columns in one UPDATE (Tak → Brak → Tak, nieważny)', async () => {
    const row = await trailer(true, true);
    await expect(
      prisma.trailer.update({ where: { id: row.id }, data: { certXl: false, certXlValid: null } }),
    ).resolves.toMatchObject({ certXl: false, certXlValid: null });
    await expect(
      prisma.trailer.update({ where: { id: row.id }, data: { certXl: true, certXlValid: false } }),
    ).resolves.toMatchObject({ certXl: true, certXlValid: false });
  });
});

/**
 * Stage 15 (docs/31 follow-up, 2026-11-05) — «ID urządzenia» `GpsDevice.gpsId`
 * (migration 20261105130000_gps_device_gps_id): nullable; when set — trimmed,
 * not blank (CHECK `gps_device_gps_id_trimmed_not_blank`), ≤ 64 characters
 * (CHECK `gps_device_gps_id_length`) and unique among LIVE devices (PARTIAL
 * UNIQUE "GpsDevice_live_gps_id_key" WHERE deletedAt IS NULL AND gpsId IS NOT
 * NULL). A duplicate surfaces as P2002 with `meta.target = ["gpsId"]` — the
 * api maps it to 409 GPS_DEVICE_GPS_ID_TAKEN. The devices are `wolny` without
 * a vehicle, so no parent rows are needed.
 */
describeIfDb('stage 15 GpsDevice.gpsId constraints', () => {
  const stamp = `${Date.now()}`;
  const prefix = `CHK-GID-${stamp}-`;
  let n = 0;

  async function violation(p: Promise<unknown>): Promise<boolean> {
    try {
      await p;
    } catch (err) {
      return isCheckViolation(err);
    }
    return false;
  }

  /** The P2002 `meta.target` of a rejected write, or `null` if it succeeded / failed otherwise. */
  async function uniqueTarget(p: Promise<unknown>): Promise<unknown> {
    try {
      await p;
    } catch (err) {
      const e = err as { code?: string; meta?: { target?: unknown } };
      return e.code === 'P2002' ? (e.meta?.target ?? null) : null;
    }
    return null;
  }

  function device(gpsId: string | null) {
    n += 1;
    return prisma.gpsDevice.create({ data: { number: `${prefix}${n}`, gpsId, status: 'wolny' } });
  }

  afterAll(async () => {
    await prisma.gpsDevice.deleteMany({ where: { number: { startsWith: prefix } } });
    await prisma.$disconnect();
  });

  it('accepts many devices without an ID (NULLs never collide)', async () => {
    const rows = await Promise.all([device(null), device(null), device(null)]);
    expect(rows.map((r) => r.gpsId)).toEqual([null, null, null]);
  });

  it('rejects a second LIVE device with the same ID — P2002 target ["gpsId"]', async () => {
    const id = `${prefix}LIVE`;
    await device(id);
    await expect(uniqueTarget(device(id))).resolves.toEqual(['gpsId']);
  });

  it('rejects an UPDATE onto an ID another live device holds — P2002 target ["gpsId"]', async () => {
    const id = `${prefix}UPD`;
    await device(id);
    const other = await device(null);
    await expect(
      uniqueTarget(prisma.gpsDevice.update({ where: { id: other.id }, data: { gpsId: id } })),
    ).resolves.toEqual(['gpsId']);
  });

  it('a soft-deleted device frees its ID: soft-deleted + live with the same ID are allowed', async () => {
    const id = `${prefix}FREED`;
    const old = await device(id);
    await prisma.gpsDevice.update({ where: { id: old.id }, data: { deletedAt: new Date() } });
    const live = await device(id);
    expect(live.gpsId).toBe(id);
    // …and restoring the old one onto the taken ID is refused again.
    await expect(
      uniqueTarget(prisma.gpsDevice.update({ where: { id: old.id }, data: { deletedAt: null } })),
    ).resolves.toEqual(['gpsId']);
  });

  it('is case-sensitive, like the number: "abc" and "ABC" are two IDs', async () => {
    await device(`${prefix}case-abc`);
    await expect(device(`${prefix}CASE-ABC`)).resolves.toMatchObject({
      gpsId: `${prefix}CASE-ABC`,
    });
  });

  it.each([
    ['empty', ''],
    ['whitespace only', '   '],
    ['leading space', ' A1'],
    ['trailing TAB', 'A1\t'],
    ['trailing LF', 'A1\n'],
  ])('gps_device_gps_id_trimmed_not_blank rejects %s', async (_label, gpsId) => {
    await expect(violation(device(gpsId))).resolves.toBe(true);
  });

  it('keeps inner spaces (they are part of the ID)', async () => {
    await expect(device(`${prefix}MOB 12 34`)).resolves.toMatchObject({
      gpsId: `${prefix}MOB 12 34`,
    });
  });

  it('gps_device_gps_id_length accepts 64 characters and rejects 65', async () => {
    // Unique per run (the prefix) so a leftover row of an aborted run cannot collide.
    const id64 = prefix.padEnd(64, 'x');
    expect(id64).toHaveLength(64);
    await expect(device(id64)).resolves.toMatchObject({ gpsId: id64 });
    await expect(violation(device(`${id64}y`))).resolves.toBe(true);
    // Counted in characters, not bytes: 64 characters of which 51 are «ł»
    // (115 bytes in UTF-8) pass; one more «ł» is rejected.
    const multi64 = 'ł'.repeat(64 - stamp.length) + stamp;
    expect(multi64).toHaveLength(64);
    await expect(device(multi64)).resolves.toMatchObject({ gpsId: multi64 });
    await expect(violation(device(`ł${multi64}`))).resolves.toBe(true);
  });
});

/**
 * docs/35 stage 4 (2026-11-12) — `PushSubscription` (migration
 * 20261112120000_push_subscriptions). One row per browser: `endpoint` is UNIQUE
 * (a duplicate is P2002 with `meta.target = ["endpoint"]`; the stage-5 api
 * upserts by it), the FK to `users` is ON DELETE CASCADE (like refresh_tokens),
 * and five hand-added CHECKs guard the columns:
 *   push_subscription_endpoint_length    char_length 1..2048
 *   push_subscription_endpoint_https     LIKE 'https://%' (case-sensitive)
 *   push_subscription_p256dh_not_blank   btrim(ASCII whitespace) <> ''
 *   push_subscription_auth_not_blank     btrim(ASCII whitespace) <> ''
 *   push_subscription_user_agent_length  NULL or ≤ 512 characters
 * `locale` has NO CHECK on purpose (the list lives in code; Zod + 'pl' fallback).
 * Each case asserts the NAME of the violated CHECK, so one CHECK cannot pass
 * for another.
 */
describeIfDb('docs/35 push_subscriptions constraints', () => {
  const stamp = `${Date.now()}`;
  const prefix = `https://push.example.com/chk-${stamp}/`;
  const userIds: string[] = [];
  let ownerId: string;
  let n = 0;

  async function createUser(role: 'eksport' | 'weryfikator'): Promise<string> {
    const i = userIds.length;
    const user = await prisma.user.create({
      data: {
        login: `checktest-push-${stamp}-${i}`,
        email: `checktest-push-${stamp}-${i}@example.com`,
        passwordHash: 'placeholder',
        role,
        name: 'Check Push',
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  /** Name of the CHECK a rejected write violated; `null` if it succeeded or failed otherwise. */
  async function violatedCheck(p: Promise<unknown>): Promise<string | null> {
    try {
      await p;
    } catch (err) {
      if (!isCheckViolation(err)) return null;
      // Prisma's message embeds the Postgres one, quotes possibly escaped:
      // …violates check constraint \"push_subscription_…\"
      const m = /check constraint \\?"([a-z0-9_]+)\\?"/i.exec((err as Error).message);
      return m?.[1] ?? 'unnamed check';
    }
    return null;
  }

  /** The P2002 `meta.target` of a rejected write, or `null` if it succeeded / failed otherwise. */
  async function uniqueTarget(p: Promise<unknown>): Promise<unknown> {
    try {
      await p;
    } catch (err) {
      const e = err as { code?: string; meta?: { target?: unknown } };
      return e.code === 'P2002' ? (e.meta?.target ?? null) : null;
    }
    return null;
  }

  function subscription(
    over: Partial<{
      userId: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      locale: string;
      userAgent: string | null;
    }> = {},
  ) {
    n += 1;
    return prisma.pushSubscription.create({
      data: {
        userId: ownerId,
        endpoint: `${prefix}${n}`,
        p256dh:
          'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
        locale: 'pl',
        ...over,
      },
    });
  }

  beforeAll(async () => {
    ownerId = await createUser('eksport');
  });

  afterAll(async () => {
    await prisma.pushSubscription.deleteMany({ where: { endpoint: { startsWith: prefix } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('accepts a realistic row; createdAt / lastSeenAt default to now, lastSuccessAt and userAgent stay NULL', async () => {
    const before = Date.now();
    const row = await subscription();
    expect(row.lastSuccessAt).toBeNull();
    expect(row.userAgent).toBeNull();
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 60_000);
    expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(before - 60_000);
  });

  it('rejects a second row with the same endpoint — P2002 target ["endpoint"]', async () => {
    const endpoint = `${prefix}dup`;
    await subscription({ endpoint });
    await expect(uniqueTarget(subscription({ endpoint }))).resolves.toEqual(['endpoint']);
    // …also when the second row belongs to another user: one browser, one row.
    const other = await createUser('weryfikator');
    await expect(uniqueTarget(subscription({ endpoint, userId: other }))).resolves.toEqual([
      'endpoint',
    ]);
  });

  it('push_subscription_endpoint_length accepts 2048 characters and rejects 2049 and ""', async () => {
    const e2048 = prefix.padEnd(2048, 'x');
    expect(e2048).toHaveLength(2048);
    await expect(subscription({ endpoint: e2048 })).resolves.toMatchObject({ endpoint: e2048 });
    await expect(violatedCheck(subscription({ endpoint: `${e2048}y` }))).resolves.toBe(
      'push_subscription_endpoint_length',
    );
    // '' breaks both endpoint CHECKs; Postgres reports one of them.
    await expect(violatedCheck(subscription({ endpoint: '' }))).resolves.toMatch(
      /^push_subscription_endpoint_(length|https)$/,
    );
  });

  it.each([
    ['plain http', 'http://push.example.com/x'],
    ['upper-case scheme (case-sensitive)', 'HTTPS://push.example.com/x'],
    ['no scheme', 'push.example.com/x'],
  ])('push_subscription_endpoint_https rejects %s', async (_label, endpoint) => {
    await expect(violatedCheck(subscription({ endpoint: `${endpoint}-${stamp}` }))).resolves.toBe(
      'push_subscription_endpoint_https',
    );
  });

  it.each([
    ['empty', ''],
    ['spaces only', '   '],
    ['TAB + LF only', '\t\n'],
  ])('push_subscription_p256dh_not_blank / _auth_not_blank reject %s', async (_label, blank) => {
    await expect(violatedCheck(subscription({ p256dh: blank }))).resolves.toBe(
      'push_subscription_p256dh_not_blank',
    );
    await expect(violatedCheck(subscription({ auth: blank }))).resolves.toBe(
      'push_subscription_auth_not_blank',
    );
  });

  it('push_subscription_user_agent_length accepts NULL and 512 characters, rejects 513', async () => {
    const ua512 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '.padEnd(512, 'x');
    await expect(subscription({ userAgent: ua512 })).resolves.toMatchObject({ userAgent: ua512 });
    await expect(violatedCheck(subscription({ userAgent: `${ua512}y` }))).resolves.toBe(
      'push_subscription_user_agent_length',
    );
  });

  it('locale has no DB CHECK — any value is stored (the list lives in code, Zod checks it)', async () => {
    await expect(subscription({ locale: 'de' })).resolves.toMatchObject({ locale: 'de' });
  });

  it("hard-deleting the user removes that user's subscriptions (ON DELETE CASCADE), others stay", async () => {
    const doomed = await createUser('weryfikator');
    await subscription({ userId: doomed });
    await subscription({ userId: doomed });
    const kept = await subscription();
    expect(await prisma.pushSubscription.count({ where: { userId: doomed } })).toBe(2);

    // `prisma` here is the bare client (no soft-delete extension) → a real DELETE.
    await prisma.user.delete({ where: { id: doomed } });

    expect(await prisma.pushSubscription.count({ where: { userId: doomed } })).toBe(0);
    await expect(
      prisma.pushSubscription.findUnique({ where: { id: kept.id } }),
    ).resolves.not.toBeNull();
  });
});

/**
 * Stage B «remove the planista from a vehicle» (2026-11-13) — the journal row
 * closed by a removal carries who and why (migration
 * 20261113180000_planner_assignment_end_reason):
 *   vehicle_planner_assignment_end_reason_closed    endReason IS NULL OR validTo IS NOT NULL
 *   vehicle_planner_assignment_ended_by_has_reason  endedById IS NULL OR endReason IS NOT NULL
 *   vehicle_planner_assignment_end_reason_not_blank endReason IS NULL OR btrim(endReason, ASCII ws) <> ''
 *   vehicle_planner_assignment_end_reason_length    endReason IS NULL OR char_length(endReason) <= 500
 * plus FK endedById → users ON DELETE SET NULL (the reason survives the user).
 * Each case asserts the NAME of the violated CHECK. The rows are CLOSED unless
 * a case needs an open one (≤ 1 open row per vehicle — partial unique index).
 */
describeIfDb('stage B vehicle_planner_assignments end-reason constraints', () => {
  const stamp = `${Date.now()}`;
  const userIds: string[] = [];
  let carrierId = '';
  let vehicleId = '';
  let plannerId = '';
  let removerId = '';
  const FROM = new Date('2026-01-01T00:00:00.000Z');
  const TO = new Date('2026-02-01T00:00:00.000Z');

  async function createUser(tag: string, role: 'opiekun' | 'przewoznik' | 'planista' | 'admin'): Promise<string> {
    const user = await prisma.user.create({
      data: {
        login: `checktest-endr-${stamp}-${tag}`,
        email: `checktest-endr-${stamp}-${tag}@example.com`,
        passwordHash: 'placeholder',
        role,
        name: `Check EndR ${tag}`,
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  /** Name of the CHECK a rejected write violated; `null` if it succeeded or failed otherwise. */
  async function violatedCheck(p: Promise<unknown>): Promise<string | null> {
    try {
      await p;
    } catch (err) {
      if (!isCheckViolation(err)) return null;
      const m = /check constraint \\?"([a-z0-9_]+)\\?"/i.exec((err as Error).message);
      return m?.[1] ?? 'unnamed check';
    }
    return null;
  }

  function row(over: { validTo?: Date | null; endedById?: string | null; endReason?: string | null }) {
    return prisma.vehiclePlannerAssignment.create({
      data: {
        vehicleId,
        plannerId,
        validFrom: FROM,
        validTo: over.validTo === undefined ? TO : over.validTo,
        source: 'create',
        endedById: over.endedById ?? null,
        endReason: over.endReason ?? null,
      },
    });
  }

  beforeAll(async () => {
    const opiekun = await createUser('op', 'opiekun');
    const carrierUser = await createUser('car', 'przewoznik');
    plannerId = await createUser('pl', 'planista');
    removerId = await createUser('adm', 'admin');
    const carrier = await prisma.carrier.create({
      data: {
        userId: carrierUser,
        opiekunId: opiekun,
        nip: '0000000000',
        vatId: 'PL0000000000',
        contactPerson: 'Test',
        phone: '+480000',
        ordersEmail: 'orders@example.com',
        accountEur: 'PL00',
        insuranceValue: 100000,
        companyAddress: 'ul. Testowa 1',
      },
    });
    carrierId = carrier.id;
    const vehicle = await prisma.vehicle.create({
      data: {
        carrierId,
        plateNumber: `CHK-ENDR-${stamp}`,
        certificateL: true,
        euro: 'VI',
        type: 'STD',
        rateDe: 0.5,
        rateUe: 0.5,
        rateExport: 0.5,
        rateImport: 0.5,
      },
    });
    vehicleId = vehicle.id;
  });

  afterAll(async () => {
    // Journal rows go with the vehicle (FK ON DELETE CASCADE).
    if (vehicleId) await prisma.vehicle.deleteMany({ where: { id: vehicleId } });
    if (carrierId) await prisma.carrier.deleteMany({ where: { id: carrierId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('accepts a removal-closed row (who + why) and a transfer-closed / open row (both NULL)', async () => {
    await expect(row({ endedById: removerId, endReason: 'Planista zrezygnował.' })).resolves.toMatchObject({
      endedById: removerId,
      endReason: 'Planista zrezygnował.',
    });
    await expect(row({})).resolves.toMatchObject({ endedById: null, endReason: null });
    const open = await row({ validTo: null });
    expect(open.validTo).toBeNull();
    await prisma.vehiclePlannerAssignment.delete({ where: { id: open.id } });
  });

  it('accepts a reason without endedById (the remover was deleted — FK SET NULL)', async () => {
    await expect(row({ endReason: 'Bez autora' })).resolves.toMatchObject({ endedById: null });
  });

  it('…_end_reason_closed rejects a reason on an OPEN row (with or without endedById)', async () => {
    await expect(violatedCheck(row({ validTo: null, endReason: 'Za wcześnie' }))).resolves.toBe(
      'vehicle_planner_assignment_end_reason_closed',
    );
    await expect(
      violatedCheck(row({ validTo: null, endedById: removerId, endReason: 'Za wcześnie' })),
    ).resolves.toBe('vehicle_planner_assignment_end_reason_closed');
  });

  it('…_end_reason_closed rejects re-opening a removal-closed row (UPDATE validTo = NULL)', async () => {
    const r = await row({ endedById: removerId, endReason: 'Zamknięta' });
    await expect(
      violatedCheck(prisma.vehiclePlannerAssignment.update({ where: { id: r.id }, data: { validTo: null } })),
    ).resolves.toBe('vehicle_planner_assignment_end_reason_closed');
  });

  it('…_ended_by_has_reason rejects endedById without a reason (closed or open row)', async () => {
    await expect(violatedCheck(row({ endedById: removerId }))).resolves.toBe(
      'vehicle_planner_assignment_ended_by_has_reason',
    );
    await expect(violatedCheck(row({ validTo: null, endedById: removerId }))).resolves.toBe(
      'vehicle_planner_assignment_ended_by_has_reason',
    );
  });

  it.each([
    ['empty', ''],
    ['spaces only', '   '],
    ['TAB + LF + CR only', '\t\n\r'],
    ['FF + VT only', '\f\v'],
  ])('…_end_reason_not_blank rejects %s', async (_label, reason) => {
    await expect(violatedCheck(row({ endedById: removerId, endReason: reason }))).resolves.toBe(
      'vehicle_planner_assignment_end_reason_not_blank',
    );
  });

  it('…_end_reason_not_blank keeps an untrimmed but non-blank reason (the api trims, the DB does not demand it)', async () => {
    await expect(row({ endedById: removerId, endReason: '  Powód  ' })).resolves.toMatchObject({
      endReason: '  Powód  ',
    });
  });

  it('…_end_reason_length accepts 500 characters (also multi-byte) and rejects 501', async () => {
    await expect(row({ endedById: removerId, endReason: 'x'.repeat(500) })).resolves.toBeTruthy();
    await expect(row({ endedById: removerId, endReason: 'ł'.repeat(500) })).resolves.toBeTruthy();
    await expect(violatedCheck(row({ endedById: removerId, endReason: 'x'.repeat(501) }))).resolves.toBe(
      'vehicle_planner_assignment_end_reason_length',
    );
  });

  it('deleting the remover nulls endedById and keeps the reason (FK SET NULL passes every CHECK)', async () => {
    const doomed = await createUser('gone', 'admin');
    const r = await row({ endedById: doomed, endReason: 'Planista odszedł' });
    // `prisma` here is the bare client (no soft-delete extension) → a real DELETE.
    await prisma.user.delete({ where: { id: doomed } });
    await expect(prisma.vehiclePlannerAssignment.findUnique({ where: { id: r.id } })).resolves.toMatchObject({
      endedById: null,
      endReason: 'Planista odszedł',
    });
  });
});
