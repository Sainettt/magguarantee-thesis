import { Module } from '@nestjs/common';

import { KontrolaConfigRepository } from './kontrola-config.repository';
import { KontrolaConfigService } from './kontrola-config.service';

/**
 * Kontrola thresholds from `app_config` (docs/31 §4.4): the reader every
 * consumer uses (km board, planista digest, `GET /opiekun/kontrola`) and the
 * admin write behind `PUT /settings/kontrola` (controller in `SettingsModule`).
 * Provider-only; depends only on the global `PrismaService`. Imported by
 * `AppModule` too (docs/31 stage 6), so the feature is visible at the root.
 */
@Module({
  providers: [KontrolaConfigService, KontrolaConfigRepository],
  exports: [KontrolaConfigService],
})
export class KontrolaConfigModule {}
