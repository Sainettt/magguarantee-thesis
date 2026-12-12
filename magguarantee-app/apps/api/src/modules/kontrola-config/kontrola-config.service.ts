import { Injectable, Logger } from '@nestjs/common';

import {
  KONTROLA_CONFIG_KEYS,
  KONTROLA_DEFAULTS,
  type KontrolaSettingsChange,
  type KontrolaSettingsDto,
  type KontrolaThresholds,
  type UpdateKontrolaSettingsDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  KontrolaConfigRepository,
  type KontrolaSettingsChangeRow,
} from './kontrola-config.repository';

type ThresholdField = keyof KontrolaThresholds;

const FIELDS = Object.keys(KONTROLA_CONFIG_KEYS) as ThresholdField[];

/**
 * The four Kontrola thresholds from `app_config` (docs/31 §4.4, 2026-11-04):
 * `kontrola_obsadzenie_min_pct` (A1), `kontrola_gps_min_pct` (A2),
 * `kontrola_postoj_days` (A4, A5), `km_low_threshold` (km-board «poniżej
 * progu», A6, the planista e-mail).
 *
 * Same posture as `KmCalcService`'s AppConfig fallbacks: a missing row or a
 * value that is not a non-negative integer yields the shared default
 * (`KONTROLA_DEFAULTS` — 70 / 100 / 7 / 500); an unparsable value is logged
 * (a typo in config), a missing one is not (the migration inserts all four).
 * No cache: one indexed read of four primary keys per call, so an admin's
 * change («Ustawienia», `PUT /settings/kontrola`) is visible on the next
 * request of every reader — there is nothing to invalidate.
 *
 * Consumers: the km-board / km-report / daily-km reads (stage 3), the planista
 * digest cron (stage 5), `GET /opiekun/kontrola` and `GET` / `PUT
 * /settings/kontrola` (stage 6).
 */
@Injectable()
export class KontrolaConfigService {
  private readonly logger = new Logger(KontrolaConfigService.name);

  constructor(private readonly repo: KontrolaConfigRepository) {}

  async getThresholds(): Promise<KontrolaThresholds> {
    const values = await this.repo.findValues(FIELDS.map((f) => KONTROLA_CONFIG_KEYS[f]));
    const out: KontrolaThresholds = { ...KONTROLA_DEFAULTS };
    for (const field of FIELDS) {
      out[field] = this._parse(values.get(KONTROLA_CONFIG_KEYS[field]), field);
    }
    return out;
  }

  /**
   * `GET /settings/kontrola` (docs/31 §3 п. 27; docs/14 §20.10): the values in
   * force (exactly what {@link getThresholds} gives every reader), the shared
   * defaults, and the last save through the API (from the audit log).
   */
  async getSettings(): Promise<KontrolaSettingsDto> {
    const [values, lastChange] = await Promise.all([
      this.getThresholds(),
      this.repo.findLastSettingsChange(),
    ]);
    return {
      values,
      defaults: { ...KONTROLA_DEFAULTS },
      lastChange: lastChange === null ? null : toChangeDto(lastChange),
    };
  }

  /**
   * `PUT /settings/kontrola` — writes the four `app_config` rows inside the
   * `@Audit` transaction (`before` = the values in force until now, `after` =
   * this response). The body is already validated against the ranges
   * (`UpdateKontrolaSettingsSchema`). The response's `lastChange` is this save:
   * its audit row is written by the interceptor after the handler returns, in
   * the same transaction.
   */
  async updateThresholds(
    dto: UpdateKontrolaSettingsDto,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<KontrolaSettingsDto> {
    AuditContext.setBefore({ values: await this.getThresholds() });
    const values: KontrolaThresholds = { ...KONTROLA_DEFAULTS };
    for (const field of FIELDS) values[field] = dto[field];
    await this.repo.upsertValues(
      FIELDS.map((field) => ({ key: KONTROLA_CONFIG_KEYS[field], value: String(values[field]) })),
    );
    return {
      values,
      defaults: { ...KONTROLA_DEFAULTS },
      lastChange: {
        at: now.toISOString(),
        by: { id: actor.sub, login: actor.login, name: actor.name },
      },
    };
  }

  /** A non-negative integer, else the default (logged when the row exists but does not parse). */
  private _parse(raw: string | undefined, field: ThresholdField): number {
    const fallback = KONTROLA_DEFAULTS[field];
    if (raw === undefined) return fallback;
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (trimmed !== '' && Number.isInteger(parsed) && parsed >= 0) return parsed;
    this.logger.warn({
      msg: 'kontrolaConfig.invalid_value',
      key: KONTROLA_CONFIG_KEYS[field],
      value: raw,
      fallback,
    });
    return fallback;
  }
}

function toChangeDto(row: KontrolaSettingsChangeRow): KontrolaSettingsChange {
  return { at: row.at.toISOString(), by: row.by };
}
