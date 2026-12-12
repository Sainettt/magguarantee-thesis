import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import {
  ApprovePlannerTransferSchema,
  CreatePlannerResignationSchema,
  CreatePlannerTransferSchema,
  PlannerTransferListQuerySchema,
  RejectPlannerTransferSchema,
  UnassignVehiclePlannerSchema,
  UuidSchema,
  type ApprovePlannerTransferDto,
  type CreatePlannerResignationDto,
  type CreatePlannerTransferDto,
  type PlannerTransferDto,
  type PlannerTransferListDto,
  type PlannerTransferListQuery,
  type RejectPlannerTransferDto,
  type UnassignVehiclePlannerDto,
  type VehiclePlannerHistoryDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { OpiekunOwnershipGuard, OpiekunOwns } from '../../common/guards';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  CurrentUser,
  type AuthUser,
} from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import {
  PLANNER_TRANSFER_AUDIT_ACTIONS,
  PLANNER_TRANSFER_AUDIT_TARGET,
  PLANNER_UNASSIGN_AUDIT_ACTION,
  PLANNER_UNASSIGN_AUDIT_TARGET,
} from './planner-transfer.rules';
import { PlannerTransfersService } from './planner-transfers.service';
import { LiveTopic } from '../live/live-topic.decorator';

/**
 * Vehicle planner transfer — docs/13-api-design.md#vehicle-planner-transfers,
 * docs/29 §3.1. Two path families on one controller (the
 * `GuaranteeWatchdogController` precedent): the vehicle-scoped
 * `vehicles/:id/planner-*` pair and the request-scoped `planner-transfers/*`.
 *
 * Guards: global `JwtAuthGuard`; global `PermissionsGuard` + per-route
 * `@RequirePermission` (docs/25 §3 B2; mirrored per route in the generated
 * fixture `common/authz/__fixtures__/endpoint-permissions.snapshot.json`) —
 * `vehicles.planner_transfer.request` to file and cancel,
 * `vehicles.planner_transfer.decide` to approve / reject (admin; a planista
 * holds it only with the leader flag, `LIDER_PERMISSIONS`), either of the two
 * for the list, `vehicles.planner_history.read` for the vehicle journal;
 * removing the planista (stage B, 2026-11-13) is `.decide` too — the same
 * deciders (docs/29 §12); asking to be taken off (2026-11-17, docs/29 §13) is
 * `.request` — the planista's own filing. `OpiekunOwnershipGuard` scopes an
 * opiekun to vehicles of his carriers on the two vehicle routes he can act on
 * (no-op for other roles; he never reaches the removal, and on the
 * resignation route the service refuses everybody but the vehicle's current
 * planista, an opiekun included). Everything else — "current planista of this
 * vehicle", "lider of THIS fromPlanner / of the planista being removed",
 * "author" — is a resource-level check in the service (docs/29 §3.1: no
 * `LiderGuard`).
 *
 * The six mutations carry `@Audit` WITHOUT `manualTransaction`: the approval,
 * the removal and the resignation filing lock the vehicle row (`SELECT … FOR
 * UPDATE`) inside the interceptor's transaction, and every write + the audit
 * row commit together.
 */
@Controller()
@UseGuards(OpiekunOwnershipGuard)
export class PlannerTransfersController {
  constructor(private readonly transfers: PlannerTransfersService) {}

  /**
   * File a request — an admin (any vehicle), the opiekun of the vehicle's
   * carrier or its current planista (R2, U1 as of 2026-10-23). The ownership
   * guard scopes only the opiekun; R4 keeps an admin from deciding his own.
   */
  @Post('vehicles/:id/planner-transfers')
  @LiveTopic('planner_transfer')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('vehicles.planner_transfer.request')
  @OpiekunOwns('id', 'param', 'vehicleId')
  @Audit({
    action: PLANNER_TRANSFER_AUDIT_ACTIONS.request,
    targetType: PLANNER_TRANSFER_AUDIT_TARGET,
    targetKey: (_req, result) => (result as { id?: string }).id,
  })
  async request(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) vehicleId: string,
    @Body(new ZodValidationPipe(CreatePlannerTransferSchema))
    dto: CreatePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    return this.transfers.request(user, vehicleId, dto);
  }

  /**
   * «Zrezygnuj z ciągnika» (2026-11-17, docs/29 §13) — the vehicle's CURRENT
   * planista asks to be taken off it: a `resignation` request, no target,
   * decided like a transfer (approve = the stage-B removal). Anyone else —
   * admin, opiekun, lider, another planista — 403
   * `PLANNER_RESIGNATION_FORBIDDEN` from the service (no ownership scope: it
   * would only turn an opiekun's 403 into a code-less one). Audited as the
   * transfer filing (`plannerTransfer.request`, `metadata.kind =
   * 'resignation'`). No e-mail (R9).
   */
  @Post('vehicles/:id/planner-resignation')
  @LiveTopic('planner_transfer')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('vehicles.planner_transfer.request')
  @Audit({
    action: PLANNER_TRANSFER_AUDIT_ACTIONS.request,
    targetType: PLANNER_TRANSFER_AUDIT_TARGET,
    targetKey: (_req, result) => (result as { id?: string }).id,
  })
  async resign(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) vehicleId: string,
    @Body(new ZodValidationPipe(CreatePlannerResignationSchema))
    dto: CreatePlannerResignationDto,
  ): Promise<PlannerTransferDto> {
    return this.transfers.requestResignation(user, vehicleId, dto);
  }

  /**
   * Remove the planista from the vehicle (stage B, docs/29 §12): an admin or
   * the CURRENT lider of that planista (service); 422 while the vehicle has an
   * unfinished trip, 409 when its planista is no longer `plannerId`. The team
   * stays; the pending transfer request is cancelled. Answers the journal
   * after the removal (`VehiclePlannerHistoryDto`) — a lider can no longer
   * re-read it (U11). The response body is not copied into the audit row
   * (`omitResultBody`): the service puts who / why into `metadata`.
   * `vehicle`: the planista, «czeka na przypisanie», the planista's fleet.
   */
  @Post('vehicles/:id/planner/unassign')
  @LiveTopic('planner_transfer', 'vehicle')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('vehicles.planner_transfer.decide')
  @Audit({
    action: PLANNER_UNASSIGN_AUDIT_ACTION,
    targetType: PLANNER_UNASSIGN_AUDIT_TARGET,
    targetKey: (req) => req.params?.id,
    omitResultBody: true,
  })
  async unassign(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) vehicleId: string,
    @Body(new ZodValidationPipe(UnassignVehiclePlannerSchema))
    dto: UnassignVehiclePlannerDto,
  ): Promise<VehiclePlannerHistoryDto> {
    return this.transfers.unassign(user, vehicleId, dto);
  }

  /** The vehicle's planista journal + all its requests (visibility U11). */
  @Get('vehicles/:id/planner-history')
  @RequirePermission('vehicles.planner_history.read')
  @OpiekunOwns('id', 'param', 'vehicleId')
  async history(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) vehicleId: string,
  ): Promise<VehiclePlannerHistoryDto> {
    return this.transfers.history(user, vehicleId);
  }

  /**
   * Inbox (`scope=decide`) or own requests (`scope=mine`) — one route, two
   * inboxes, so either permission opens it; the service 403s `scope=decide`
   * for a non-decider.
   */
  @Get('planner-transfers')
  @RequirePermission('vehicles.planner_transfer.request', 'vehicles.planner_transfer.decide')
  async list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(PlannerTransferListQuerySchema))
    query: PlannerTransferListQuery,
  ): Promise<PlannerTransferListDto> {
    return this.transfers.list(user, query);
  }

  /**
   * Admin or the current lider of `fromPlanner`; never author / target (R3/R4).
   * `vehicles.planner_transfer.decide` lets admin and a planista-lider reach
   * the handler; "lider of THIS fromPlanner" stays the service's call. A
   * resignation's approval removes the planista (2026-11-17) — `vehicle`
   * covers both outcomes.
   */
  @Post('planner-transfers/:id/approve')
  @LiveTopic('planner_transfer', 'vehicle') // the vehicle changes planista
  @HttpCode(HttpStatus.OK)
  @RequirePermission('vehicles.planner_transfer.decide')
  @Audit({
    action: PLANNER_TRANSFER_AUDIT_ACTIONS.approve,
    targetType: PLANNER_TRANSFER_AUDIT_TARGET,
    targetKey: (req) => req.params?.id,
  })
  async approve(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(ApprovePlannerTransferSchema))
    dto: ApprovePlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    return this.transfers.approve(user, id, dto);
  }

  /** Same deciders as approve; `reason` required (U3). */
  @Post('planner-transfers/:id/reject')
  @LiveTopic('planner_transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('vehicles.planner_transfer.decide')
  @Audit({
    action: PLANNER_TRANSFER_AUDIT_ACTIONS.reject,
    targetType: PLANNER_TRANSFER_AUDIT_TARGET,
    targetKey: (req) => req.params?.id,
  })
  async reject(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(RejectPlannerTransferSchema))
    dto: RejectPlannerTransferDto,
  ): Promise<PlannerTransferDto> {
    return this.transfers.reject(user, id, dto);
  }

  /** The author withdraws his own pending request (U4) — every role that files. No body. */
  @Post('planner-transfers/:id/cancel')
  @LiveTopic('planner_transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('vehicles.planner_transfer.request')
  @Audit({
    action: PLANNER_TRANSFER_AUDIT_ACTIONS.cancel,
    targetType: PLANNER_TRANSFER_AUDIT_TARGET,
    targetKey: (req) => req.params?.id,
  })
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<PlannerTransferDto> {
    return this.transfers.cancel(user, id);
  }
}
