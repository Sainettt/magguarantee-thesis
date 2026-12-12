import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { KONTROLA_SETTINGS_AUDIT } from './kontrola-config.constants';

/** The last `PUT /settings/kontrola`: when, and by whom (`null` = user gone). */
export interface KontrolaSettingsChangeRow {
  at: Date;
  by: { id: string; login: string; name: string | null } | null;
}

/**
 * Read access to the Kontrola rows of `app_config` (docs/31 §4.4). Keeps the
 * service off Prisma (api-agent rule). Goes through `prisma.tx`, so a read made
 * inside an `@Audit`-opened transaction (e.g. the daily-km explanation route
 * building its response) uses the same connection and snapshot.
 *
 * Writes: the admin «Ustawienia» save (`PUT /settings/kontrola`, docs/31 §3
 * п. 27) — inside the `@Audit` transaction, so the four rows and the audit row
 * commit together.
 */
@Injectable()
export class KontrolaConfigRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `key → value` of the requested keys that exist; absent keys are simply missing. */
  async findValues(keys: readonly string[]): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    const rows = await this.prisma.tx.appConfig.findMany({
      where: { key: { in: [...keys] } },
      select: { key: true, value: true },
    });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  /**
   * Upserts `key → value` rows: an existing row keeps its `description` and
   * gets the new `value`; a missing one (the migration inserts all four, so
   * only after a manual delete) is created without a description. One
   * statement per key, on `prisma.tx` — the ambient `@Audit` transaction.
   */
  async upsertValues(entries: ReadonlyArray<{ key: string; value: string }>): Promise<void> {
    for (const { key, value } of entries) {
      await this.prisma.tx.appConfig.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    }
  }

  /**
   * The newest audit row of the «Ustawienia» save (`settings.updateKontrola`,
   * `AppConfig` / `kontrola`) — served by the `(targetType, targetKey)` index.
   * `null` when the thresholds were never saved through the API.
   */
  async findLastSettingsChange(): Promise<KontrolaSettingsChangeRow | null> {
    const row = await this.prisma.tx.auditLog.findFirst({
      where: {
        targetType: KONTROLA_SETTINGS_AUDIT.targetType,
        targetKey: KONTROLA_SETTINGS_AUDIT.targetKey,
        action: KONTROLA_SETTINGS_AUDIT.update,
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
