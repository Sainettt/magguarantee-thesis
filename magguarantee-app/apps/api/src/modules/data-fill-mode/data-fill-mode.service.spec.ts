// DataFillModeService (docs/37 §4.1–4.3): parsing the two `app_config` rows
// (fail closed), the lazy auto-off on the Warsaw calendar day, and the save
// (past date 422, switching off clears the date, the audit `before`).

import { Logger, UnprocessableEntityException } from '@nestjs/common';

import { DATA_FILL_MODE_UNTIL_IN_PAST } from '@magguarantee/shared';

import { AuditContext, type AuditContextStore } from '../../common/audit';
import { makeAuthUser } from '../../common/testing/make-auth-user';
import type {
  DataFillModeChangeRow,
  DataFillModeRawConfig,
  DataFillModeRepository,
} from './data-fill-mode.repository';
import { DataFillModeService } from './data-fill-mode.service';

const ADMIN = makeAuthUser('admin', { sub: 'u-admin', login: 'admin', name: 'Admin' });

function build(raw: Partial<DataFillModeRawConfig> = {}, lastChange: DataFillModeChangeRow | null = null) {
  const repo = {
    findRaw: jest.fn(async (): Promise<DataFillModeRawConfig> => ({
      enabled: null,
      until: null,
      ...raw,
    })),
    save: jest.fn(async () => undefined),
    findLastChange: jest.fn(async () => lastChange),
  };
  return { service: new DataFillModeService(repo as unknown as DataFillModeRepository), repo };
}

describe('DataFillModeService.readConfig — the stored switch, fail closed', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('no rows → disabled, no date (no migration needed)', async () => {
    await expect(build().service.readConfig()).resolves.toEqual({ enabled: false, until: null });
  });

  it.each([
    [{ enabled: 'true', until: '' }, { enabled: true, until: null }],
    [{ enabled: ' true ', until: ' 2026-11-30 ' }, { enabled: true, until: '2026-11-30' }],
    [{ enabled: 'false', until: '2026-11-30' }, { enabled: false, until: '2026-11-30' }],
    [{ enabled: 'TRUE' }, { enabled: false, until: null }],
    [{ enabled: '1' }, { enabled: false, until: null }],
  ])('%j → %j', async (raw, expected) => {
    await expect(build(raw).service.readConfig()).resolves.toEqual(expected);
  });

  it('a malformed date disables the mode and is logged', async () => {
    await expect(build({ enabled: 'true', until: '30.11.2026' }).service.readConfig()).resolves.toEqual({
      enabled: false,
      until: null,
    });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ msg: 'dataFillMode.invalid_until' }));
  });
});

describe('DataFillModeService.isActive — lazy auto-off on the Warsaw day', () => {
  // 2026-11-30 is the last day; Warsaw is UTC+1 in winter.
  const until = { enabled: 'true', until: '2026-11-30' };

  it('active at 23:59 Warsaw on the end day', async () => {
    await expect(build(until).service.isActive(new Date('2026-11-30T22:59:00.000Z'))).resolves.toBe(true);
  });

  it('inactive from 00:00 Warsaw the next day (still 23:xx UTC)', async () => {
    await expect(build(until).service.isActive(new Date('2026-11-30T23:00:00.000Z'))).resolves.toBe(false);
  });

  it('no end date → active while enabled; disabled → never', async () => {
    await expect(build({ enabled: 'true' }).service.isActive()).resolves.toBe(true);
    await expect(build({ enabled: 'false' }).service.isActive()).resolves.toBe(false);
  });

  it('one indexed read per call (the create routes take one snapshot per request)', async () => {
    const { service, repo } = build(until);
    await service.isActive(new Date('2026-11-20T10:00:00.000Z'));
    expect(repo.findRaw).toHaveBeenCalledTimes(1);
    expect(repo.save).not.toHaveBeenCalled();
  });
});

describe('DataFillModeService.getStatus / getSettings', () => {
  const at = new Date('2026-11-19T10:00:00.000Z');

  it('status: active with the end day; expired → inactive, until null', async () => {
    await expect(build({ enabled: 'true', until: '2026-11-19' }).service.getStatus(at)).resolves.toEqual({
      active: true,
      until: '2026-11-19',
    });
    await expect(build({ enabled: 'true', until: '2026-11-18' }).service.getStatus(at)).resolves.toEqual({
      active: false,
      until: null,
    });
  });

  it('settings: the stored switch (even expired), active today, the last change', async () => {
    const change: DataFillModeChangeRow = {
      at: new Date('2026-11-10T08:00:00.000Z'),
      by: { id: 'u-admin', login: 'admin', name: 'Admin' },
    };
    await expect(
      build({ enabled: 'true', until: '2026-11-18' }, change).service.getSettings(at),
    ).resolves.toEqual({
      enabled: true,
      until: '2026-11-18',
      active: false,
      lastChange: { at: '2026-11-10T08:00:00.000Z', by: change.by },
    });
  });
});

describe('DataFillModeService.update — PUT /settings/data-fill-mode', () => {
  const at = new Date('2026-11-19T10:00:00.000Z');

  async function audited<T>(fn: () => Promise<T>): Promise<{ result: T; store: AuditContextStore }> {
    const store: AuditContextStore = { actor: { userId: ADMIN.sub, userRole: 'admin' }, ipAddress: null };
    const result = await AuditContext.run(store, fn);
    return { result, store };
  }

  it('on until today: saved, active, lastChange = this save, audit before = the stored switch', async () => {
    const { service, repo } = build({ enabled: 'false' });
    const { result, store } = await audited(() =>
      service.update({ enabled: true, until: '2026-11-19' }, ADMIN, at),
    );
    expect(repo.save).toHaveBeenCalledWith(true, '2026-11-19');
    expect(result).toEqual({
      enabled: true,
      until: '2026-11-19',
      active: true,
      lastChange: { at: at.toISOString(), by: { id: 'u-admin', login: 'admin', name: 'Admin' } },
    });
    expect(store.before).toEqual({ enabled: false, until: null });
  });

  it('422 DATA_FILL_MODE_UNTIL_IN_PAST for yesterday — nothing saved', async () => {
    const { service, repo } = build();
    const err = await service.update({ enabled: true, until: '2026-11-18' }, ADMIN, at).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    const body = (err as UnprocessableEntityException).getResponse() as { extensions?: unknown };
    expect(body.extensions).toEqual({ code: DATA_FILL_MODE_UNTIL_IN_PAST, field: 'until' });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('«today» is the Warsaw day: 23:30 UTC on the 18th is already the 19th in Warsaw', async () => {
    const { service, repo } = build();
    await expect(
      service.update({ enabled: true, until: '2026-11-18' }, ADMIN, new Date('2026-11-18T23:30:00.000Z')),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await service.update({ enabled: true, until: '2026-11-19' }, ADMIN, new Date('2026-11-18T23:30:00.000Z'));
    expect(repo.save).toHaveBeenCalledWith(true, '2026-11-19');
  });

  it('off: the date is cleared (saved as no date), inactive', async () => {
    const { service, repo } = build({ enabled: 'true', until: '2026-12-31' });
    const result = await service.update({ enabled: false, until: null }, ADMIN, at);
    expect(repo.save).toHaveBeenCalledWith(false, null);
    expect(result).toMatchObject({ enabled: false, until: null, active: false });
  });

  it('on without a date: open-ended, active', async () => {
    const { service, repo } = build();
    const result = await service.update({ enabled: true, until: null }, ADMIN, at);
    expect(repo.save).toHaveBeenCalledWith(true, null);
    expect(result).toMatchObject({ enabled: true, until: null, active: true });
  });
});
