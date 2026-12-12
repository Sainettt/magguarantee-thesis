import { Controller, Get, Query } from '@nestjs/common';

import {
  KontrolaQuerySchema,
  type KontrolaQuery,
  type KontrolaResponse,
  type OpiekunCarriersResponse,
} from '@magguarantee/shared';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { KontrolaService } from './kontrola.service';
import { OpiekunService } from './opiekun.service';

/**
 * Phase 5 — opiekun-scoped surface.
 *
 * `GET /api/v1/opiekun/carriers` — lighter sibling of `/fleet/opiekun`.
 * Returns the identity + active-child counts of every carrier under the
 * caller's supervision (admin → all carriers; opiekun → own only). Used
 * for the dashboard sidebar / navigation rail.
 *
 * `GET /api/v1/opiekun/kontrola` — «Kontrola» (docs/31 §4, docs/13
 * «Kontrola»): thresholds, A1–A6 totals, per-carrier comparison, the A4 / A5 /
 * A6 lists, the planista weekly rating. Read-only, no `@Audit`.
 *
 * Gate mirrors `/fleet/opiekun`: `@RequirePermission('panel.opiekun')`
 * (admin, opiekun; docs/25 §3 B2, global `PermissionsGuard`).
 * Ownership scoping is applied server-side in the services (the
 * OpiekunOwnershipGuard is decorator-driven and only fires on
 * single-resource lookups).
 */
@Controller('opiekun')
export class OpiekunController {
  constructor(
    private readonly opiekun: OpiekunService,
    private readonly kontrola: KontrolaService,
  ) {}

  @Get('carriers')
  @RequirePermission('panel.opiekun')
  async carriers(
    @CurrentUser() user: AuthUser,
  ): Promise<OpiekunCarriersResponse> {
    return this.opiekun.listMyCarriers(user);
  }

  /**
   * Query (`KontrolaQuerySchema`, strict): `carrier`, `planista` (id | `none`),
   * `opiekun` (admin only — 403 `KONTROLA_OPIEKUN_FILTER_ADMIN_ONLY` for an
   * opiekun), `week` (`YYYY-Www`, default: the current Warsaw week). An
   * opiekun's `carrier` that is not his → 403 `KONTROLA_CARRIER_NOT_IN_SCOPE`.
   */
  @Get('kontrola')
  @RequirePermission('panel.opiekun')
  async kontrolaView(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(KontrolaQuerySchema)) query: KontrolaQuery,
  ): Promise<KontrolaResponse> {
    return this.kontrola.getKontrola(user, query);
  }
}
