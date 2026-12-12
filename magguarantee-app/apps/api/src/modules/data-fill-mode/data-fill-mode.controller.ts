import { Controller, Get } from '@nestjs/common';

import type { DataFillModeStatusDto } from '@magguarantee/shared';

import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { DataFillModeService } from './data-fill-mode.service';

/**
 * `GET /api/v1/data-fill-mode` — is «Tryb uzupełniania danych» in force today
 * (docs/37 §4.2): `{ active, until }`, `until` = the inclusive end day while
 * active (`null` otherwise). Read by the create forms and the banner (docs/14
 * §19.12.1). Not in `/auth/me` — it would go stale.
 *
 * Gate: any-of `carriers.write` | `fleet.write` — whoever can create one of the
 * four records (admin and opiekun by role). The admin settings of the switch
 * live under `/settings/data-fill-mode` (`limits.manage`, `SettingsController`).
 */
@Controller('data-fill-mode')
export class DataFillModeController {
  constructor(private readonly dataFillMode: DataFillModeService) {}

  @Get()
  @RequirePermission('carriers.write', 'fleet.write')
  async status(): Promise<DataFillModeStatusDto> {
    return this.dataFillMode.getStatus();
  }
}
