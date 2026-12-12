// KontrolaConfigRepository — the exact queries of the «Ustawienia» write
// (`PUT /settings/kontrola`: upsert keeps the description, runs on the ambient
// `prisma.tx`) and of the «last change» read (newest audit row of
// `settings.updateKontrola` on `AppConfig` / `kontrola`).

import type { PrismaService } from '../prisma/prisma.service';
import { KontrolaConfigRepository } from './kontrola-config.repository';

function harness(audit: unknown = null) {
  const upsert = jest.fn(async (_a: unknown) => ({}));
  const findFirst = jest.fn(async (_a: unknown) => audit);
  const tx = { appConfig: { upsert }, auditLog: { findFirst } };
  const repo = new KontrolaConfigRepository({ tx } as unknown as PrismaService);
  return { repo, upsert, findFirst };
}

describe('KontrolaConfigRepository.upsertValues', () => {
  it('one upsert per key on prisma.tx: update touches only `value`, create has no description', async () => {
    const h = harness();
    await h.repo.upsertValues([
      { key: 'kontrola_postoj_days', value: '10' },
      { key: 'km_low_threshold', value: '450' },
    ]);
    expect(h.upsert.mock.calls.map(([a]) => a)).toEqual([
      {
        where: { key: 'kontrola_postoj_days' },
        create: { key: 'kontrola_postoj_days', value: '10' },
        update: { value: '10' },
      },
      {
        where: { key: 'km_low_threshold' },
        create: { key: 'km_low_threshold', value: '450' },
        update: { value: '450' },
      },
    ]);
  });
});

describe('KontrolaConfigRepository.findLastSettingsChange', () => {
  it('reads the newest settings.updateKontrola row of AppConfig / kontrola', async () => {
    const at = new Date('2026-11-04T12:00:00.000Z');
    const h = harness({ createdAt: at, user: { id: 'adm-1', login: 'admin', name: 'Admin' } });
    await expect(h.repo.findLastSettingsChange()).resolves.toEqual({
      at,
      by: { id: 'adm-1', login: 'admin', name: 'Admin' },
    });
    expect(h.findFirst).toHaveBeenCalledWith({
      where: { targetType: 'AppConfig', targetKey: 'kontrola', action: 'settings.updateKontrola' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, user: { select: { id: true, login: true, name: true } } },
    });
  });

  it('a row whose user is gone → by null; no row → null', async () => {
    const at = new Date('2026-11-04T12:00:00.000Z');
    await expect(harness({ createdAt: at, user: null }).repo.findLastSettingsChange()).resolves.toEqual({
      at,
      by: null,
    });
    await expect(harness(null).repo.findLastSettingsChange()).resolves.toBeNull();
  });
});
