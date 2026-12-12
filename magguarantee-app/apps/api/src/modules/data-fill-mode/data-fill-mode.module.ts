import { Module } from '@nestjs/common';

import { DataFillModeController } from './data-fill-mode.controller';
import { DataFillModeRepository } from './data-fill-mode.repository';
import { DataFillModeService } from './data-fill-mode.service';

/**
 * «Tryb uzupełniania danych» (docs/37): the switch in `app_config`, read on
 * every create of a carrier / vehicle / trailer / driver (their modules import
 * this one) and by `GET /data-fill-mode`; written by
 * `PUT /settings/data-fill-mode` (controller in `SettingsModule`). Depends only
 * on the global `PrismaService` and the audit interceptor.
 */
@Module({
  controllers: [DataFillModeController],
  providers: [DataFillModeService, DataFillModeRepository],
  exports: [DataFillModeService],
})
export class DataFillModeModule {}
