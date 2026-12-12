import { Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';

import {
  DATA_FILL_MODE_CONFIG_KEYS,
  DATA_FILL_MODE_UNTIL_IN_PAST,
  DATA_FILL_MODE_UNTIL_IN_PAST_MESSAGE,
  businessTodayIso,
  dataFillModeStatus,
  IsoDateSchema,
  isDataFillModeActive,
  type DataFillModeConfig,
  type DataFillModeSettingsDto,
  type DataFillModeStatusDto,
  type UpdateDataFillModeDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import {
  DataFillModeRepository,
  type DataFillModeChangeRow,
  type DataFillModeRawConfig,
} from './data-fill-mode.repository';

/**
 * «Tryb uzupełniania danych» (docs/37 §4.1–4.3): the switch in `app_config`
 * and its lazy auto-off.
 *
 * - **Read on every create.** The four create routes call {@link isActive}
 *   ONCE per request and pick the strict or the relaxed schema from that one
 *   snapshot (§4.3) — the client never sends the mode. No cache: one indexed
 *   read of two primary keys, so a save is in force on the next request.
 * - **Lazy auto-off.** Active = enabled AND (no end date OR today in
 *   Europe/Warsaw ≤ the end date, inclusive) — shared `isDataFillModeActive`
 *   over `businessTodayIso()`. Nothing is written when the date passes; no cron.
 * - **Fails closed.** A missing row is «disabled»; an `enabled` value other
 *   than `'true'` is disabled; an end date that does not parse disables the
 *   mode (logged) — the strict validation is the safe side.
 */
@Injectable()
export class DataFillModeService {
  private readonly logger = new Logger(DataFillModeService.name);

  constructor(private readonly repo: DataFillModeRepository) {}

  /** The stored switch, parsed (see the class doc for the fail-closed rules). */
  async readConfig(): Promise<DataFillModeConfig> {
    return this._parse(await this.repo.findRaw());
  }

  /** The snapshot a create request takes — ONE call per request. */
  async isActive(now: Date = new Date()): Promise<boolean> {
    return isDataFillModeActive(await this.readConfig(), businessTodayIso(now));
  }

  /** `GET /data-fill-mode` — `{ active, until }` for the creators (banner, create forms). */
  async getStatus(now: Date = new Date()): Promise<DataFillModeStatusDto> {
    return dataFillModeStatus(await this.readConfig(), businessTodayIso(now));
  }

  /** `GET /settings/data-fill-mode` — the stored switch, `active` today, the last save. */
  async getSettings(now: Date = new Date()): Promise<DataFillModeSettingsDto> {
    const [config, lastChange] = await Promise.all([
      this.readConfig(),
      this.repo.findLastChange(),
    ]);
    return {
      ...config,
      active: isDataFillModeActive(config, businessTodayIso(now)),
      lastChange: lastChange === null ? null : toChangeDto(lastChange),
    };
  }

  /**
   * `PUT /settings/data-fill-mode` — writes both rows inside the `@Audit`
   * transaction (`before` = the stored switch, `after` = this response). The
   * schema already refused an end date with the mode off; here: an end date
   * before today (Europe/Warsaw) is 422 `DATA_FILL_MODE_UNTIL_IN_PAST` (today
   * is fine — inclusive). Switching off stores `until = ''` (docs/37 §4.2).
   * The response's `lastChange` is this save (its audit row is written by the
   * interceptor after the handler, in the same transaction).
   */
  async update(
    dto: UpdateDataFillModeDto,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<DataFillModeSettingsDto> {
    const today = businessTodayIso(now);
    if (dto.enabled && dto.until !== null && dto.until < today) {
      throw new UnprocessableEntityException({
        message: DATA_FILL_MODE_UNTIL_IN_PAST_MESSAGE,
        extensions: { code: DATA_FILL_MODE_UNTIL_IN_PAST, field: 'until' },
      });
    }
    AuditContext.setBefore(await this.readConfig());
    const next: DataFillModeConfig = {
      enabled: dto.enabled,
      until: dto.enabled ? dto.until : null,
    };
    await this.repo.save(next.enabled, next.until);
    return {
      ...next,
      active: isDataFillModeActive(next, today),
      lastChange: {
        at: now.toISOString(),
        by: { id: actor.sub, login: actor.login, name: actor.name },
      },
    };
  }

  private _parse(raw: DataFillModeRawConfig): DataFillModeConfig {
    const enabled = raw.enabled?.trim() === 'true';
    const until = raw.until?.trim() ?? '';
    if (until === '') return { enabled, until: null };
    if (IsoDateSchema.safeParse(until).success) return { enabled, until };
    this.logger.warn({
      msg: 'dataFillMode.invalid_until',
      key: DATA_FILL_MODE_CONFIG_KEYS.until,
      value: raw.until,
    });
    return { enabled: false, until: null };
  }
}

function toChangeDto(row: DataFillModeChangeRow): DataFillModeSettingsDto['lastChange'] {
  return { at: row.at.toISOString(), by: row.by };
}
