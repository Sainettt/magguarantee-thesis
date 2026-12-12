import { Body, Controller, Get, Put } from '@nestjs/common';

import {
  UpdateDataFillModeSchema,
  UpdateKontrolaSettingsSchema,
  type DataFillModeSettingsDto,
  type KontrolaSettingsDto,
  type UpdateDataFillModeDto,
  type UpdateKontrolaSettingsDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DATA_FILL_MODE_SETTINGS_AUDIT } from '../data-fill-mode/data-fill-mode.constants';
import { DataFillModeService } from '../data-fill-mode/data-fill-mode.service';
import { KONTROLA_SETTINGS_AUDIT } from '../kontrola-config/kontrola-config.constants';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * Admin «Ustawienia» — system parameters (docs/31 §3 п. 27; docs/14 §20.10;
 * docs/13 «Settings»). The screen is named broadly on purpose: further
 * sections land here as `/settings/<section>`. Two sections:
 *
 *  - `GET /api/v1/settings/kontrola` — the four Kontrola thresholds in force,
 *    their defaults and the last change (who / when, from the audit log).
 *  - `PUT /api/v1/settings/kontrola` — all four at once
 *    (`UpdateKontrolaSettingsSchema`: integers, 1–100 % / 1–60 dni /
 *    1–2000 km). Audited `settings.updateKontrola` (`AppConfig` / `kontrola`);
 *    the rows and the audit row commit in the interceptor's transaction.
 *    Every reader picks the new values up on its next request
 *    (`KontrolaConfigService` has no cache).
 *  - `GET /api/v1/settings/data-fill-mode` — «Tryb uzupełniania danych»
 *    (docs/37 §4.2): the stored switch (`enabled`, `until`), `active` today
 *    and the last change (from the audit log, like Kontrola).
 *  - `PUT /api/v1/settings/data-fill-mode` — `UpdateDataFillModeSchema`
 *    (`until` must be `null` with the mode off — 400; a day before today in
 *    Europe/Warsaw — 422 `DATA_FILL_MODE_UNTIL_IN_PAST`). Switching off clears
 *    the date. Audited `settings.updateDataFillMode` (`AppConfig` /
 *    `data-fill-mode`); live topic `settings` (every open tab re-reads
 *    `GET /data-fill-mode`).
 *
 * Gate: `limits.manage` (admin only, like «Limity» — both are guarantee
 * parameters; no new permission), class-level, global `PermissionsGuard`.
 */
@Controller('settings')
@RequirePermission('limits.manage')
export class SettingsController {
  constructor(
    private readonly kontrolaConfig: KontrolaConfigService,
    private readonly dataFillMode: DataFillModeService,
  ) {}

  @Get('kontrola')
  async getKontrola(): Promise<KontrolaSettingsDto> {
    return this.kontrolaConfig.getSettings();
  }

  @Put('kontrola')
  @LiveTopic('settings', 'vehicle_km') // the thresholds reclassify the km board and Kontrola
  @Audit({
    action: KONTROLA_SETTINGS_AUDIT.update,
    targetType: KONTROLA_SETTINGS_AUDIT.targetType,
    targetKey: () => KONTROLA_SETTINGS_AUDIT.targetKey,
  })
  async updateKontrola(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateKontrolaSettingsSchema))
    dto: UpdateKontrolaSettingsDto,
  ): Promise<KontrolaSettingsDto> {
    return this.kontrolaConfig.updateThresholds(dto, user);
  }

  @Get('data-fill-mode')
  async getDataFillMode(): Promise<DataFillModeSettingsDto> {
    return this.dataFillMode.getSettings();
  }

  @Put('data-fill-mode')
  @LiveTopic('settings')
  @Audit({
    action: DATA_FILL_MODE_SETTINGS_AUDIT.update,
    targetType: DATA_FILL_MODE_SETTINGS_AUDIT.targetType,
    targetKey: () => DATA_FILL_MODE_SETTINGS_AUDIT.targetKey,
  })
  async updateDataFillMode(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateDataFillModeSchema))
    dto: UpdateDataFillModeDto,
  ): Promise<DataFillModeSettingsDto> {
    return this.dataFillMode.update(dto, user);
  }
}
