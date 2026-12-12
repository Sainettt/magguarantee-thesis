import { Logger } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';
import { KONTROLA_CONFIG_KEYS, KONTROLA_DEFAULTS } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type {
  KontrolaConfigRepository,
  KontrolaSettingsChangeRow,
} from './kontrola-config.repository';
import { KontrolaConfigService } from './kontrola-config.service';

function makeService(values: Record<string, string>): {
  service: KontrolaConfigService;
  findValues: jest.Mock;
} {
  const findValues = jest.fn(async (keys: readonly string[]) => {
    const out = new Map<string, string>();
    for (const k of keys) if (values[k] !== undefined) out.set(k, values[k]!);
    return out;
  });
  const repo = { findValues } as unknown as KontrolaConfigRepository;
  return { service: new KontrolaConfigService(repo), findValues };
}

describe('KontrolaConfigService.getThresholds (docs/31 §4.4)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('reads the four app_config keys in one call', async () => {
    const { service, findValues } = makeService({});
    await service.getThresholds();
    expect(findValues).toHaveBeenCalledTimes(1);
    expect([...(findValues.mock.calls[0]![0] as string[])].sort()).toEqual(
      [
        'km_low_threshold',
        'kontrola_gps_min_pct',
        'kontrola_obsadzenie_min_pct',
        'kontrola_postoj_days',
      ].sort(),
    );
  });

  it('parses the stored values', async () => {
    const { service } = makeService({
      [KONTROLA_CONFIG_KEYS.obsadzenieMinPct]: '65',
      [KONTROLA_CONFIG_KEYS.gpsMinPct]: '90',
      [KONTROLA_CONFIG_KEYS.postojDays]: ' 10 ',
      [KONTROLA_CONFIG_KEYS.kmLowThreshold]: '450',
    });
    await expect(service.getThresholds()).resolves.toEqual({
      obsadzenieMinPct: 65,
      gpsMinPct: 90,
      postojDays: 10,
      kmLowThreshold: 450,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('missing rows fall back to the shared defaults (70 / 100 / 7 / 500), silently', async () => {
    const { service } = makeService({});
    await expect(service.getThresholds()).resolves.toEqual({
      obsadzenieMinPct: 70,
      gpsMinPct: 100,
      postojDays: 7,
      kmLowThreshold: 500,
    });
    expect(KONTROLA_DEFAULTS).toEqual({ obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 500 });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['', 'abc', '12.5', '-3', 'NaN'])('an unparsable value %j falls back per key and is logged', async (raw) => {
    const { service } = makeService({
      [KONTROLA_CONFIG_KEYS.kmLowThreshold]: raw,
      [KONTROLA_CONFIG_KEYS.postojDays]: '9',
    });
    const out = await service.getThresholds();
    expect(out.kmLowThreshold).toBe(500);
    expect(out.postojDays).toBe(9);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ key: 'km_low_threshold', fallback: 500 });
  });

  it('0 is a valid value (a deliberately disabled threshold), not a fallback', async () => {
    const { service } = makeService({ [KONTROLA_CONFIG_KEYS.kmLowThreshold]: '0' });
    await expect(service.getThresholds()).resolves.toMatchObject({ kmLowThreshold: 0 });
  });
});

// ── «Ustawienia» — GET / PUT /settings/kontrola (docs/31 §3 п. 27) ──────────

describe('KontrolaConfigService — settings (docs/14 §20.10)', () => {
  const ADMIN = makeAuthUser('admin', { sub: 'adm-1', login: 'admin', name: 'Admin' });
  const NOW = new Date('2026-11-04T12:00:00.000Z');

  function makeSettingsService(
    values: Record<string, string>,
    lastChange: KontrolaSettingsChangeRow | null = null,
  ) {
    const findValues = jest.fn(async (keys: readonly string[]) => {
      const out = new Map<string, string>();
      for (const k of keys) if (values[k] !== undefined) out.set(k, values[k]!);
      return out;
    });
    const upsertValues = jest.fn(async () => undefined);
    const findLastSettingsChange = jest.fn(async () => lastChange);
    const repo = { findValues, upsertValues, findLastSettingsChange } as unknown as KontrolaConfigRepository;
    return { service: new KontrolaConfigService(repo), upsertValues, findLastSettingsChange };
  }

  async function inAuditContext<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
    const store: AuditContextStore = {
      tx: { __sentinel: 'tx' } as unknown as Prisma.TransactionClient,
      actor: { userId: 'adm-1', userRole: 'admin' },
      ipAddress: null,
    };
    const result = await AuditContext.run(store, fn);
    return { result, store };
  }

  it('GET: the values in force (defaults for missing rows), the defaults, the last change', async () => {
    const at = new Date('2026-11-03T08:30:00.000Z');
    const { service } = makeSettingsService(
      { [KONTROLA_CONFIG_KEYS.postojDays]: '10' },
      { at, by: { id: 'adm-1', login: 'admin', name: null } },
    );
    await expect(service.getSettings()).resolves.toEqual({
      values: { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 10, kmLowThreshold: 500 },
      defaults: { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 500 },
      lastChange: { at: at.toISOString(), by: { id: 'adm-1', login: 'admin', name: null } },
    });
  });

  it('GET: never saved through the API → lastChange null', async () => {
    const { service } = makeSettingsService({});
    await expect(service.getSettings()).resolves.toMatchObject({ lastChange: null });
  });

  it('PUT: writes the four rows as strings, `before` = the values in force, returns the new state', async () => {
    const { service, upsertValues } = makeSettingsService({ [KONTROLA_CONFIG_KEYS.kmLowThreshold]: '450' });
    const dto = { obsadzenieMinPct: 65, gpsMinPct: 95, postojDays: 10, kmLowThreshold: 400 };

    const { result, store } = await inAuditContext(() => service.updateThresholds(dto, ADMIN, NOW));

    expect(upsertValues).toHaveBeenCalledTimes(1);
    expect(upsertValues).toHaveBeenCalledWith([
      { key: 'kontrola_obsadzenie_min_pct', value: '65' },
      { key: 'kontrola_gps_min_pct', value: '95' },
      { key: 'kontrola_postoj_days', value: '10' },
      { key: 'km_low_threshold', value: '400' },
    ]);
    expect(store.before).toEqual({
      values: { obsadzenieMinPct: 70, gpsMinPct: 100, postojDays: 7, kmLowThreshold: 450 },
    });
    expect(result).toEqual({
      values: dto,
      defaults: { ...KONTROLA_DEFAULTS },
      lastChange: { at: NOW.toISOString(), by: { id: 'adm-1', login: 'admin', name: 'Admin' } },
    });
  });

  it('PUT then GET: the next read sees the new values (no cache to invalidate)', async () => {
    const stored: Record<string, string> = {};
    const findValues = jest.fn(async (keys: readonly string[]) => {
      const out = new Map<string, string>();
      for (const k of keys) if (stored[k] !== undefined) out.set(k, stored[k]!);
      return out;
    });
    const upsertValues = jest.fn(async (entries: ReadonlyArray<{ key: string; value: string }>) => {
      for (const e of entries) stored[e.key] = e.value;
    });
    const repo = {
      findValues,
      upsertValues,
      findLastSettingsChange: jest.fn(async () => null),
    } as unknown as KontrolaConfigRepository;
    const service = new KontrolaConfigService(repo);

    await expect(service.getThresholds()).resolves.toMatchObject({ kmLowThreshold: 500 });
    await inAuditContext(() =>
      service.updateThresholds({ obsadzenieMinPct: 60, gpsMinPct: 90, postojDays: 5, kmLowThreshold: 350 }, ADMIN, NOW),
    );
    await expect(service.getThresholds()).resolves.toEqual({
      obsadzenieMinPct: 60,
      gpsMinPct: 90,
      postojDays: 5,
      kmLowThreshold: 350,
    });
  });
});
