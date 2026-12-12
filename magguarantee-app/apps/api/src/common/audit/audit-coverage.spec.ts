// Phase 8 — audit-coverage spot-checks (roadmap item 3).
//
// Goal: prove that the MOST CRITICAL mutating endpoints actually emit an audit
// row through the real `@Audit()` → `AuditInterceptor` → `AuditWriter.log()`
// path. Not a re-test of the interceptor mechanics (those live in
// `audit.interceptor.spec.ts`) — this asserts each *named endpoint* carries a
// correct decorator and that decorator produces the expected
// action/targetType/targetKey (+ `before` snapshot / `reason` metadata where
// the flow captures them).
//
// Why this layer and not the existing service specs: the service-level specs
// (`claims.service.update.spec.ts` et al.) open the ambient `AuditContext`
// themselves via a `withAuditContext()` helper. That simulates what the
// interceptor does — so a controller method MISSING its `@Audit()` decorator
// still passes those specs, because the test opens a context the production
// interceptor never would. This harness reads the decorator straight off the
// controller via a real `Reflector` and runs the production interceptor, so a
// missing/incorrect decorator fails here. (It caught exactly that on
// `PATCH /claims/:nrZgl` — see git history / the Phase 8 report.)
//
// No live DB: Prisma `$transaction` + `AuditWriter` are faked by the harness.
//
// Complement: `audit-coverage.inverse.spec.ts` scans EVERY registered route and
// fails on any POST/PUT/PATCH/DELETE without `@Audit()` that is not in its
// reasoned allowlist. This file checks the decorator's CONTENT on the critical
// routes; that one checks that no route is forgotten.

import { CarrierFleetAttachmentsController } from '../../modules/carriers/carrier-fleet-attachments.controller';
import { CarriersController } from '../../modules/carriers/carriers.controller';
import { DocumentVerificationController } from '../../modules/document-verification/document-verification.controller';
import { ClaimsController } from '../../modules/claims/claims.controller';
import { DelegationsController } from '../../modules/delegations/delegations.controller';
import { MARK_READY_AUDIT_ACTIONS } from '../../modules/delegations/delegations.service';
import { DriversController } from '../../modules/drivers/drivers.controller';
import { LimitsController } from '../../modules/limits/limits.controller';
import { SettingsController } from '../../modules/settings/settings.controller';
import { TrailerTypesController } from '../../modules/trailer-types/trailer-types.controller';
import { TrailersController } from '../../modules/trailers/trailers.controller';
import { UsersController } from '../../modules/users/users.controller';
import { VehiclesController } from '../../modules/vehicles/vehicles.controller';
import { AuditContext } from './audit-context';
import {
  readAuditConfig,
  runAuditedHandler,
  type HarnessRequest,
} from './testing/audit-coverage.harness';
import { makeAuthUser } from '../testing/make-auth-user';

// ─── shared fixtures ─────────────────────────────────────────

const ADMIN: HarnessRequest['user'] = makeAuthUser('admin', {
  sub: 'admin-1',
  login: 'admin',
  email: 'admin@example.com',
  name: 'Admin',
  mustChangePassword: false,
});
const PRACOWNIK: HarnessRequest['user'] = makeAuthUser('pracownik', {
  sub: 'prac-1',
  login: 'prac',
  email: 'prac@example.com',
  name: 'Pracownik',
  mustChangePassword: false,
});

function req(over: Partial<HarnessRequest>): HarnessRequest {
  return {
    user: ADMIN,
    params: {},
    body: {},
    headers: { 'user-agent': 'jest' },
    ip: '10.0.0.7',
    method: 'POST',
    url: '/api/v1/x',
    ...over,
  };
}

interface AuditConfigShape {
  action: string;
  targetType?: string;
  targetKey?: (r: unknown, result: unknown) => string | undefined;
}

// ─── 1. Decorator presence (catches a wholly-missing @Audit) ───

describe('audit coverage — decorator presence on critical mutating endpoints', () => {
  const cases: Array<{
    name: string;
    controller: new (...args: never[]) => object;
    method: string;
    action: string;
    targetType: string;
  }> = [
    {
      name: 'PATCH /claims/:nrZgl (verification)',
      controller: ClaimsController,
      method: 'update',
      action: 'updateClaim',
      targetType: 'Claim',
    },
    {
      name: 'PATCH /claims/:nrZgl/verification',
      controller: ClaimsController,
      method: 'verify',
      action: 'claim.verify',
      targetType: 'Claim',
    },
    {
      name: 'PUT /limits/:isoWeek',
      controller: LimitsController,
      method: 'upsert',
      action: 'limits.update',
      targetType: 'WeeklyLimit',
    },
    {
      name: 'POST /limits/bulk',
      controller: LimitsController,
      method: 'bulkUpsert',
      action: 'limits.bulkUpdate',
      targetType: 'WeeklyLimit',
    },
    {
      name: 'PUT /settings/kontrola',
      controller: SettingsController,
      method: 'updateKontrola',
      action: 'settings.updateKontrola',
      targetType: 'AppConfig',
    },
    {
      name: 'PUT /settings/data-fill-mode',
      controller: SettingsController,
      method: 'updateDataFillMode',
      action: 'settings.updateDataFillMode',
      targetType: 'AppConfig',
    },
    {
      name: 'POST /claims/:nrZgl/recalc-limits',
      controller: ClaimsController,
      method: 'recalcLimits',
      action: 'claim.limitsRefresh',
      targetType: 'Claim',
    },
    {
      name: 'POST /users',
      controller: UsersController,
      method: 'create',
      action: 'createUser',
      targetType: 'User',
    },
    {
      name: 'PATCH /users/:id',
      controller: UsersController,
      method: 'update',
      action: 'updateUser',
      targetType: 'User',
    },
    {
      name: 'DELETE /users/:id',
      controller: UsersController,
      method: 'delete',
      action: 'deleteUser',
      targetType: 'User',
    },
    {
      name: 'DELETE /carriers/:id/hard',
      controller: CarriersController,
      method: 'hardDelete',
      action: 'hardDeleteCarrier',
      targetType: 'Carrier',
    },
    {
      name: 'DELETE /drivers/:id/hard',
      controller: DriversController,
      method: 'hardDelete',
      action: 'hardDeleteDriver',
      targetType: 'Driver',
    },
    {
      name: 'DELETE /trailers/:id/hard',
      controller: TrailersController,
      method: 'hardDelete',
      action: 'hardDeleteTrailer',
      targetType: 'Trailer',
    },
    {
      name: 'DELETE /trailer-types/:id/hard',
      controller: TrailerTypesController,
      method: 'hardDelete',
      action: 'hardDeleteTrailerType',
      targetType: 'TrailerType',
    },
    // docs/30 stage 4 — verification decisions. The decorator's targetType is
    // the default; the service names the model of `:kind`
    // (`AuditContext.setTargetType`, covered in the service spec).
    {
      name: 'POST /document-verification/:kind/:attachmentId/approve',
      controller: DocumentVerificationController,
      method: 'approve',
      action: 'approveDocument',
      targetType: 'CarrierAttachment',
    },
    {
      name: 'POST /document-verification/:kind/:attachmentId/reject',
      controller: DocumentVerificationController,
      method: 'reject',
      action: 'rejectDocument',
      targetType: 'CarrierAttachment',
    },
    {
      name: 'POST /carriers/:id/vehicles/:vehicleId/attachments',
      controller: CarrierFleetAttachmentsController,
      method: 'uploadToVehicle',
      action: 'uploadCarrierFleetAttachment',
      targetType: 'VehicleAttachment',
    },
    {
      name: 'POST /carriers/:id/trailers/:trailerId/attachments',
      controller: CarrierFleetAttachmentsController,
      method: 'uploadToTrailer',
      action: 'uploadCarrierFleetAttachment',
      targetType: 'TrailerAttachment',
    },
    {
      name: 'POST /carriers/:id/drivers/:driverId/attachments',
      controller: CarrierFleetAttachmentsController,
      method: 'uploadToDriver',
      action: 'uploadCarrierFleetAttachment',
      targetType: 'DriverAttachment',
    },
    // docs/31 §5.3 — the planista's explanation of a km-board day.
    {
      name: 'PUT /vehicles/:id/daily-km/:date/explanation',
      controller: VehiclesController,
      method: 'explainDailyKm',
      action: 'vehicle.explainDailyKm',
      targetType: 'VehicleDailyKm',
    },
  ];

  it.each(cases)(
    '$name carries @Audit({ action: $action, targetType: $targetType })',
    ({ controller, method, action, targetType }) => {
      const config = readAuditConfig(controller, method) as
        | AuditConfigShape
        | undefined;
      expect(config).toBeDefined();
      expect(config!.action).toBe(action);
      expect(config!.targetType).toBe(targetType);
      // Every critical endpoint resolves a stable target key.
      expect(typeof config!.targetKey).toBe('function');
    },
  );
});

// ─── 2. End-to-end: interceptor writes a row with correct fields ───

describe('audit coverage — interceptor writes a row end-to-end', () => {
  it('POST /document-verification/:kind/:id/reject → rejectDocument row on the model of :kind, atomic', async () => {
    const out = await runAuditedHandler({
      controller: DocumentVerificationController,
      method: 'reject',
      req: req({
        user: PRACOWNIK,
        params: { kind: 'trailer', attachmentId: 'att-9' },
        method: 'POST',
        url: '/api/v1/document-verification/trailer/att-9/reject',
      }),
      result: { attachmentId: 'att-9', status: 'rejected', rejectReason: 'Zły plik' },
      duringHandler: () => {
        AuditContext.setTargetType('TrailerAttachment');
        AuditContext.setBefore({ attachmentId: 'att-9', status: 'pending', rejectReason: null });
        AuditContext.setMetadata({ kind: 'trailer', carrierId: 'c-1', category: 'cert_xl', reason: 'Zły plik' });
      },
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('rejectDocument');
    expect(out.entry!.targetType).toBe('TrailerAttachment');
    expect(out.entry!.targetKey).toBe('att-9');
    expect(out.entry!.before).toEqual({ attachmentId: 'att-9', status: 'pending', rejectReason: null });
    expect(out.entry!.metadata).toMatchObject({ kind: 'trailer', carrierId: 'c-1', category: 'cert_xl', reason: 'Zły plik' });
    // The decision commits atomically with its audit row (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PUT /vehicles/:id/daily-km/:date/explanation → vehicle.explainDailyKm on the cell, before → after, atomic', async () => {
    const PLANISTA = makeAuthUser('planista', { sub: 'pl-1' });
    const beforeRow = {
      id: 'dk-1',
      vehicleId: 'veh-1',
      date: '2026-11-03',
      state: 'drove',
      km: 312,
      lowKm: true,
      explanation: null,
    };
    const afterRow = {
      ...beforeRow,
      explanation: {
        text: 'Czekał na załadunek.',
        by: { id: 'pl-1', login: 'planista', name: 'planista' },
        at: '2026-11-04T09:12:00.000Z',
      },
    };
    const out = await runAuditedHandler({
      controller: VehiclesController,
      method: 'explainDailyKm',
      req: req({
        user: PLANISTA,
        params: { id: 'veh-1', date: '2026-11-03' },
        body: { text: 'Czekał na załadunek.' },
        method: 'PUT',
        url: '/api/v1/vehicles/veh-1/daily-km/2026-11-03/explanation',
      }),
      result: afterRow,
      duringHandler: () => AuditContext.setBefore(beforeRow),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('vehicle.explainDailyKm');
    expect(out.entry!.targetType).toBe('VehicleDailyKm');
    // The cell: `<vehicleId>:<YYYY-MM-DD>`.
    expect(out.entry!.targetKey).toBe('veh-1:2026-11-03');
    expect(out.entry!.actor).toMatchObject({ userId: 'pl-1', userRole: 'planista' });
    expect(out.entry!.before).toEqual(beforeRow);
    expect(out.entry!.after).toMatchObject({
      explanation: { text: 'Czekał na załadunek.', by: { id: 'pl-1' } },
    });
    // The explanation commits with its audit row (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PATCH /claims/:nrZgl → updateClaim row, targetKey=nrZgl, before snapshot', async () => {
    // The service stashes a `before` snapshot via AuditContext.setBefore(...)
    // mid-handler; we simulate that exact contribution here so the assertion
    // covers the service's audit responsibility too.
    const out = await runAuditedHandler({
      controller: ClaimsController,
      method: 'update',
      req: req({
        user: PRACOWNIK,
        params: { nrZgl: 'ZGL-2026-04-0007' },
        method: 'PATCH',
        url: '/api/v1/claims/ZGL-2026-04-0007',
      }),
      result: { nrZgl: 'ZGL-2026-04-0007', status: 'ZAAKCEPTOWANO' },
      duringHandler: () =>
        AuditContext.setBefore({ status: 'NA_WERYFIKACJI' }),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('updateClaim');
    expect(out.entry!.targetType).toBe('Claim');
    expect(out.entry!.targetKey).toBe('ZGL-2026-04-0007');
    expect(out.entry!.actor).toEqual({
      userId: 'prac-1',
      userRole: 'pracownik',
      ipAddress: '10.0.0.7',
    });
    // `before` snapshot survives to the writer, trimmed to after's key-set
    // (`status` is present in both → kept).
    expect(out.entry!.before).toEqual({ status: 'NA_WERYFIKACJI' });
    expect(out.entry!.after).toMatchObject({ status: 'ZAAKCEPTOWANO' });
    // Decision endpoint must commit atomically (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PATCH /claims/:nrZgl/verification → claim.verify row, targetKey=nrZgl, before snapshot', async () => {
    const out = await runAuditedHandler({
      controller: ClaimsController,
      method: 'verify',
      req: req({
        user: PRACOWNIK,
        params: { nrZgl: 'ZGL-2026-04-0007' },
        method: 'PATCH',
        url: '/api/v1/claims/ZGL-2026-04-0007/verification',
      }),
      result: { nrZgl: 'ZGL-2026-04-0007', verifiedAt: '2026-05-15T10:00:00.000Z' },
      duringHandler: () => AuditContext.setBefore({ verifiedAt: null }),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('claim.verify');
    expect(out.entry!.targetType).toBe('Claim');
    expect(out.entry!.targetKey).toBe('ZGL-2026-04-0007');
    expect(out.entry!.before).toEqual({ verifiedAt: null });
    expect(out.entry!.after).toMatchObject({
      verifiedAt: '2026-05-15T10:00:00.000Z',
    });
    // Checkpoint must commit atomically (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PUT /limits/:isoWeek → limits.update row, targetKey = the `YYYY-Www` key', async () => {
    const out = await runAuditedHandler({
      controller: LimitsController,
      method: 'upsert',
      req: req({
        params: { isoWeek: '2026-W23' },
        method: 'PUT',
        url: '/api/v1/limits/2026-W23',
      }),
      result: { isoYear: 2026, isoWeek: 23, kmPerDay: 500, ratePerKm: 0.9 },
      duringHandler: () =>
        AuditContext.setBefore({ id: 'wl-1', isoYear: 2026, isoWeek: 23, kmPerDay: 540, ratePerKm: 0.9 }),
    });

    expect(out.entry!.action).toBe('limits.update');
    expect(out.entry!.targetType).toBe('WeeklyLimit');
    expect(out.entry!.targetKey).toBe('2026-W23');
    expect(out.entry!.before).toEqual({ id: 'wl-1', isoYear: 2026, isoWeek: 23, kmPerDay: 540, ratePerKm: 0.9 });
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('POST /limits/bulk → limits.bulkUpdate row, targetKey = `YYYY-Www..Www`, before + payload', async () => {
    const body = { isoYear: 2026, weeks: [22, 10, 15], kmPerDay: 0 };
    const out = await runAuditedHandler({
      controller: LimitsController,
      method: 'bulkUpsert',
      req: req({ method: 'POST', url: '/api/v1/limits/bulk', body }),
      // The handler returns an ARRAY of rows — the interceptor keeps the
      // service's `before` object whole in that case (no key-trim).
      result: [{ isoYear: 2026, isoWeek: 10, kmPerDay: 0 }],
      duringHandler: () => {
        AuditContext.setBefore({ isoYear: 2026, weeks: [10, 15, 22], rows: [] });
        AuditContext.setMetadata({ payload: { isoYear: 2026, weeks: [10, 15, 22], kmPerDay: 0 } });
      },
    });

    expect(out.entry!.action).toBe('limits.bulkUpdate');
    expect(out.entry!.targetType).toBe('WeeklyLimit');
    // ISO year + first/last week touched, whatever the body order.
    expect(out.entry!.targetKey).toBe('2026-W10..W22');
    expect(out.entry!.before).toEqual({ isoYear: 2026, weeks: [10, 15, 22], rows: [] });
    expect(out.entry!.after).toEqual([{ isoYear: 2026, isoWeek: 10, kmPerDay: 0 }]);
    expect(out.entry!.metadata).toMatchObject({
      payload: { isoYear: 2026, weeks: [10, 15, 22], kmPerDay: 0 },
    });
    // Bulk MUST be atomic — one ambient transaction for N weeks + audit row.
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PUT /settings/kontrola → settings.updateKontrola on AppConfig / kontrola, before → after, atomic', async () => {
    const before = { values: { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 500 } };
    const result = {
      values: { obsadzenieMinPct: 65, gpsMinPct: 95, postojDays: 10, kmLowThreshold: 450 },
      defaults: { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 500 },
      lastChange: { at: '2026-11-04T12:00:00.000Z', by: { id: 'admin-1', login: 'admin', name: 'Admin' } },
    };
    const out = await runAuditedHandler({
      controller: SettingsController,
      method: 'updateKontrola',
      req: req({ method: 'PUT', url: '/api/v1/settings/kontrola', body: result.values }),
      result,
      duringHandler: () => AuditContext.setBefore(before),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('settings.updateKontrola');
    expect(out.entry!.targetType).toBe('AppConfig');
    expect(out.entry!.targetKey).toBe('kontrola');
    expect(out.entry!.before).toEqual(before);
    expect(out.entry!.after).toMatchObject({ values: result.values });
    // The four app_config rows commit with their audit row (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('PUT /settings/data-fill-mode → settings.updateDataFillMode on AppConfig / data-fill-mode, before → after, atomic', async () => {
    const before = { enabled: false, until: null };
    const result = {
      enabled: true,
      until: '2026-11-30',
      active: true,
      lastChange: { at: '2026-11-19T12:00:00.000Z', by: { id: 'admin-1', login: 'admin', name: 'Admin' } },
    };
    const out = await runAuditedHandler({
      controller: SettingsController,
      method: 'updateDataFillMode',
      req: req({ method: 'PUT', url: '/api/v1/settings/data-fill-mode', body: { enabled: true, until: '2026-11-30' } }),
      result,
      duringHandler: () => AuditContext.setBefore(before),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('settings.updateDataFillMode');
    expect(out.entry!.targetType).toBe('AppConfig');
    expect(out.entry!.targetKey).toBe('data-fill-mode');
    expect(out.entry!.before).toEqual(before);
    expect(out.entry!.after).toMatchObject({ enabled: true, until: '2026-11-30', active: true });
    // The two app_config rows commit with their audit row (ambient transaction).
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it.each([
    ['POST /carriers', CarriersController, 'createCarrier', 'Carrier', { id: 'c-new', pendingFields: ['nip', 'email'] }],
    ['POST /vehicles', VehiclesController, 'createVehicle', 'Vehicle', { id: 'v-new', pendingFields: ['type', 'countries'] }],
    ['POST /trailers', TrailersController, 'createTrailer', 'Trailer', { id: 't-new', pendingFields: ['trailerTypeId'] }],
    ['POST /drivers', DriversController, 'createDriver', 'Driver', { loginSlug: 'jan.nowak', pendingFields: ['phone'] }],
  ] as const)(
    '%s in the data-fill mode → %s row whose after snapshot carries pendingFields (docs/37)',
    async (_name, controller, action, targetType, result) => {
      const out = await runAuditedHandler({
        controller,
        method: 'create',
        req: req({ method: 'POST', url: '/api/v1/x' }),
        result,
        duringHandler: () => AuditContext.setMetadata({ dataFillMode: true }),
      });
      expect(out.entries).toHaveLength(1);
      expect(out.entry!.action).toBe(action);
      expect(out.entry!.targetType).toBe(targetType);
      expect(out.entry!.after).toMatchObject({ pendingFields: result.pendingFields });
      expect(out.entry!.metadata).toMatchObject({ dataFillMode: true });
    },
  );

  it.each([
    [{ isoYear: 2026, weeks: [5], kmPerSaturday: 0 }, '2026-W05..W05'],
    [{ isoYear: 2026, weeks: [53, 1], ratePerKm: 0.5 }, '2026-W01..W53'],
  ])('POST /limits/bulk targetKey for %j is %s', async (body, key) => {
    const out = await runAuditedHandler({
      controller: LimitsController,
      method: 'bulkUpsert',
      req: req({ method: 'POST', url: '/api/v1/limits/bulk', body }),
      result: [],
    });
    expect(out.entry!.targetKey).toBe(key);
  });

  it('POST /claims/:nrZgl/recalc-limits → claim.limitsRefresh row with before/after', async () => {
    const out = await runAuditedHandler({
      controller: ClaimsController,
      method: 'recalcLimits',
      req: req({
        user: ADMIN,
        params: { nrZgl: 'ZGL-2026-04-0007' },
        method: 'POST',
        url: '/api/v1/claims/ZGL-2026-04-0007/recalc-limits',
      }),
      result: { nrZgl: 'ZGL-2026-04-0007', kmGuaranteed: 5_400, paymentEur: 0 },
      duringHandler: () =>
        AuditContext.setBefore({ kmGuaranteed: 10_800, paymentEur: 1_400 }),
    });

    expect(out.entry!.action).toBe('claim.limitsRefresh');
    expect(out.entry!.targetType).toBe('Claim');
    expect(out.entry!.targetKey).toBe('ZGL-2026-04-0007');
    expect(out.entry!.before).toEqual({
      kmGuaranteed: 10_800,
      paymentEur: 1_400,
    });
    expect(out.entry!.after).toMatchObject({ kmGuaranteed: 5_400 });
    expect(out.txOpens).toBe(1);
    expect(out.committed).toBe(true);
  });

  it('POST /users → createUser row, targetKey from result.login', async () => {
    const out = await runAuditedHandler({
      controller: UsersController,
      method: 'create',
      req: req({ url: '/api/v1/users' }),
      result: { id: 'u-1', login: 'jkowalski', temporaryPassword: 'secret123' },
    });

    expect(out.entry!.action).toBe('createUser');
    expect(out.entry!.targetType).toBe('User');
    expect(out.entry!.targetKey).toBe('jkowalski');
    // Sensitive result fields scrubbed in the persisted `after`.
    const after = out.entry!.after as Record<string, unknown>;
    expect(after.login).toBe('jkowalski');
    expect(after.temporaryPassword).not.toBe('secret123');
  });

  it('PATCH /users/:id → updateUser row, targetKey from path param', async () => {
    const out = await runAuditedHandler({
      controller: UsersController,
      method: 'update',
      req: req({
        params: { id: 'user-uuid-7' },
        method: 'PATCH',
        url: '/api/v1/users/user-uuid-7',
      }),
      result: { id: 'user-uuid-7', login: 'jkowalski', active: true },
    });

    expect(out.entry!.action).toBe('updateUser');
    expect(out.entry!.targetType).toBe('User');
    expect(out.entry!.targetKey).toBe('user-uuid-7');
  });

  it('PATCH /users/:id → a per-user permission change (docs/25 B6) lands in updateUser before → after', async () => {
    // Decision Q3: an admin edit (grant, revocation, or the prune a role
    // change forces) is recorded by THIS row — `UserDtoFull` carries both
    // lists — not by a separate `system.pruneUserPermissions` row.
    const out = await runAuditedHandler({
      controller: UsersController,
      method: 'update',
      req: req({
        params: { id: 'user-uuid-8' },
        method: 'PATCH',
        url: '/api/v1/users/user-uuid-8',
        body: { extraPermissions: ['carrier_documents.read', 'carrier_documents.add'] },
      }),
      duringHandler: () =>
        AuditContext.setBefore({ id: 'user-uuid-8', extraPermissions: [], deniedPermissions: [] }),
      result: {
        id: 'user-uuid-8',
        extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
        deniedPermissions: [],
      },
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('updateUser');
    expect(out.entry!.before).toMatchObject({ extraPermissions: [], deniedPermissions: [] });
    expect(out.entry!.after).toMatchObject({
      extraPermissions: ['carrier_documents.read', 'carrier_documents.add'],
      deniedPermissions: [],
    });
  });

  it('DELETE /users/:id → deleteUser row, void result', async () => {
    const out = await runAuditedHandler({
      controller: UsersController,
      method: 'delete',
      req: req({
        params: { id: 'user-uuid-9' },
        method: 'DELETE',
        url: '/api/v1/users/user-uuid-9',
      }),
      result: undefined,
    });

    expect(out.entry!.action).toBe('deleteUser');
    expect(out.entry!.targetType).toBe('User');
    expect(out.entry!.targetKey).toBe('user-uuid-9');
    expect(out.committed).toBe(true);
  });

  // ─── one route, two intents: runtime action override ───
  // `POST /delegations/:id/ready` is the `zgloszony → gotowy` flip by default
  // and the `gotowy → zgloszony` rollback with `rollback: true`. The service
  // renames the row via `AuditContext.setAction` (2026-08-14 audit, item 22).

  const EKSPORT: HarnessRequest['user'] = makeAuthUser('eksport', {
    sub: 'eks-1',
    login: 'eks',
    email: 'eks@example.com',
    name: 'Eksport',
    mustChangePassword: false,
  });
  const readyReq = req({
    user: EKSPORT,
    params: { id: 'deleg-uuid-1' },
    url: '/api/v1/delegations/deleg-uuid-1/ready',
  });

  it('POST /delegations/:id/ready (rollback) → delegation.rollbackReady row, diff gotowy → zgloszony', async () => {
    const out = await runAuditedHandler({
      controller: DelegationsController,
      method: 'markReady',
      req: readyReq,
      result: { id: 'deleg-uuid-1', status: 'zgloszony', spedOrderNumber: null },
      // Mirrors `DelegationsService._auditMarkReady` on the rollback branch.
      duringHandler: () => {
        AuditContext.setAction(MARK_READY_AUDIT_ACTIONS.rollback);
        AuditContext.setBefore({ status: 'gotowy', spedOrderNumber: 'SPED-1' });
      },
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('delegation.rollbackReady');
    expect(out.entry!.targetType).toBe('Delegation');
    expect(out.entry!.targetKey).toBe('deleg-uuid-1');
    expect(out.entry!.before).toEqual({ status: 'gotowy', spedOrderNumber: 'SPED-1' });
    expect(out.entry!.after).toMatchObject({ status: 'zgloszony', spedOrderNumber: null });
    expect(out.committed).toBe(true);
  });

  it('POST /delegations/:id/ready (flip) → decorator default delegation.markReady', async () => {
    const out = await runAuditedHandler({
      controller: DelegationsController,
      method: 'markReady',
      req: readyReq,
      result: { id: 'deleg-uuid-1', status: 'gotowy', spedOrderNumber: 'SPED-2' },
      duringHandler: () =>
        AuditContext.setBefore({ status: 'zgloszony', spedOrderNumber: null }),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe(MARK_READY_AUDIT_ACTIONS.ready);
    expect(out.entry!.action).toBe('delegation.markReady');
    expect(out.entry!.before).toEqual({ status: 'zgloszony', spedOrderNumber: null });
  });

  // `POST /delegations/:id/restore` — «Przywróć» (docs/33 §4.2): the row reads
  // anulowany → zgloszony with the restore stamp and the new planista.
  it('POST /delegations/:id/restore → delegation.restore row, diff anulowany → zgloszony', async () => {
    const out = await runAuditedHandler({
      controller: DelegationsController,
      method: 'restore',
      req: req({
        user: ADMIN,
        params: { id: 'deleg-uuid-2' },
        url: '/api/v1/delegations/deleg-uuid-2/restore',
      }),
      result: {
        id: 'deleg-uuid-2',
        status: 'zgloszony',
        restoredAt: '2026-11-10T09:30:00.000Z',
        plannerId: 'plan-new',
      },
      // Mirrors `DelegationsService.restore`.
      duringHandler: () =>
        AuditContext.setBefore({ status: 'anulowany', restoredAt: null, plannerId: 'plan-old' }),
    });

    expect(out.entries).toHaveLength(1);
    expect(out.entry!.action).toBe('delegation.restore');
    expect(out.entry!.targetType).toBe('Delegation');
    expect(out.entry!.targetKey).toBe('deleg-uuid-2');
    expect(out.entry!.before).toEqual({ status: 'anulowany', restoredAt: null, plannerId: 'plan-old' });
    expect(out.entry!.after).toMatchObject({ status: 'zgloszony', plannerId: 'plan-new' });
    expect(out.committed).toBe(true);
  });

  // ─── hard-deletes: before snapshot + reason metadata ───

  const hardDeleteCases: Array<{
    name: string;
    controller: new (...args: never[]) => object;
    action: string;
    targetType: string;
    beforeSnapshot: Record<string, unknown>;
  }> = [
    {
      name: 'carriers',
      controller: CarriersController,
      action: 'hardDeleteCarrier',
      targetType: 'Carrier',
      beforeSnapshot: { id: 'c-1', login: 'pwz1', name: 'Some Carrier' },
    },
    {
      name: 'drivers',
      controller: DriversController,
      action: 'hardDeleteDriver',
      targetType: 'Driver',
      beforeSnapshot: { id: 'd-1', name: 'Jan Kierowca' },
    },
    {
      name: 'trailers',
      controller: TrailersController,
      action: 'hardDeleteTrailer',
      targetType: 'Trailer',
      beforeSnapshot: { id: 't-1', plateNumber: 'WX-TR-99' },
    },
    {
      name: 'trailer-types',
      controller: TrailerTypesController,
      action: 'hardDeleteTrailerType',
      targetType: 'TrailerType',
      beforeSnapshot: { id: 'tt-1', name: 'Plandeka' },
    },
  ];

  it.each(hardDeleteCases)(
    'DELETE /$name/:id/hard → $action row with before snapshot + reason metadata',
    async ({ controller, action, targetType, beforeSnapshot }) => {
      const out = await runAuditedHandler({
        controller,
        method: 'hardDelete',
        req: req({
          params: { id: String(beforeSnapshot.id) },
          method: 'DELETE',
          url: `/api/v1/x/${String(beforeSnapshot.id)}/hard`,
        }),
        result: undefined,
        // Mirror the service: stash the full pre-delete row + the operator's
        // reason before the destructive write.
        duringHandler: () => {
          AuditContext.setBefore(beforeSnapshot);
          AuditContext.setMetadata({ reason: 'duplicate registration' });
        },
      });

      expect(out.entries).toHaveLength(1);
      expect(out.entry!.action).toBe(action);
      expect(out.entry!.targetType).toBe(targetType);
      expect(out.entry!.targetKey).toBe(String(beforeSnapshot.id));
      // `omitResultBody` is NOT set on these routes; with a void result the
      // `after` is undefined, so the full `before` snapshot is preserved.
      expect(out.entry!.before).toEqual(beforeSnapshot);
      // `reason` is the audit-trail's non-optional field for hard-deletes
      // (docs/04-data-model.md) — it must land in metadata.
      expect(out.entry!.metadata).toMatchObject({
        reason: 'duplicate registration',
      });
      expect(out.committed).toBe(true);
    },
  );
});
