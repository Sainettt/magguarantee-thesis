import { Injectable } from '@nestjs/common';

import { DATA_FILL_MODE_CONFIG_KEYS } from '@magguarantee/shared';

import { PrismaService } from '../prisma/prisma.service';
import { DATA_FILL_MODE_SETTINGS_AUDIT } from './data-fill-mode.constants';

/** The raw `app_config` values of the switch; a missing row is `null`. */
export interface DataFillModeRawConfig {
  enabled: string | null;
  until: string | null;
}

/** The last `PUT /settings/data-fill-mode`: when, and by whom (`null` = user gone). */
export interface DataFillModeChangeRow {
  at: Date;
  by: { id: string; login: string; name: string | null } | null;
}

/**
 * The two `app_config` rows of «Tryb uzupełniania danych» (docs/37 §4.1) and
 * the newest audit row of its save. No migration: a missing row reads as
 * `null`. Goes through `prisma.tx`, so the save writes inside the `@Audit`
 * transaction (rows + audit row commit together) and a read made inside one
 * sees the same snapshot.
 */
@Injectable()
export class DataFillModeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** One indexed read of the two primary keys. */
  async findRaw(): Promise<DataFillModeRawConfig> {
    const rows = await this.prisma.tx.appConfig.findMany({
      where: {
        key: { in: [DATA_FILL_MODE_CONFIG_KEYS.enabled, DATA_FILL_MODE_CONFIG_KEYS.until] },
      },
      select: { key: true, value: true },
    });
    const byKey = new Map(rows.map((r) => [r.key, r.value]));
    return {
      enabled: byKey.get(DATA_FILL_MODE_CONFIG_KEYS.enabled) ?? null,
      until: byKey.get(DATA_FILL_MODE_CONFIG_KEYS.until) ?? null,
    };
  }

  /** Upserts both rows (`'true'` / `'false'`; `YYYY-MM-DD` or `''`), on the ambient transaction. */
  async save(enabled: boolean, until: string | null): Promise<void> {
    const entries = [
      { key: DATA_FILL_MODE_CONFIG_KEYS.enabled, value: enabled ? 'true' : 'false' },
      { key: DATA_FILL_MODE_CONFIG_KEYS.until, value: until ?? '' },
    ];
    for (const { key, value } of entries) {
      await this.prisma.tx.appConfig.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    }
  }

  /**
   * The newest audit row of the save (`settings.updateDataFillMode`,
   * `AppConfig` / `data-fill-mode`) — the `(targetType, targetKey)` index.
   * `null` when the mode was never saved through the API.
   */
  async findLastChange(): Promise<DataFillModeChangeRow | null> {
    const row = await this.prisma.tx.auditLog.findFirst({
      where: {
        targetType: DATA_FILL_MODE_SETTINGS_AUDIT.targetType,
        targetKey: DATA_FILL_MODE_SETTINGS_AUDIT.targetKey,
        action: DATA_FILL_MODE_SETTINGS_AUDIT.update,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        createdAt: true,
        user: { select: { id: true, login: true, name: true } },
      },
    });
    if (row === null) return null;
    return { at: row.createdAt, by: row.user ?? null };
  }
}
