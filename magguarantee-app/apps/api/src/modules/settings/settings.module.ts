import { Module } from '@nestjs/common';

import { DataFillModeModule } from '../data-fill-mode/data-fill-mode.module';
import { KontrolaConfigModule } from '../kontrola-config/kontrola-config.module';
import { SettingsController } from './settings.controller';

/**
 * Admin «Ustawienia» (`/api/v1/settings/*`, docs/31 §3 п. 27). Controller
 * only: each section delegates to the module that owns its parameters — the
 * Kontrola thresholds to `KontrolaConfigService` (read + write of the four
 * `app_config` rows), «Tryb uzupełniania danych» to `DataFillModeService`
 * (docs/37, two rows). `PrismaService` and the audit interceptor are global.
 */
@Module({
  imports: [KontrolaConfigModule, DataFillModeModule],
  controllers: [SettingsController],
})
export class SettingsModule {}
