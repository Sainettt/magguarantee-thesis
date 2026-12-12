import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import {
  CreateTeamSchema,
  TeamFiltersSchema,
  TeamPlannerImpactRequestSchema,
  UpdateTeamSchema,
  UuidSchema,
  type CreateTeamDto,
  type TeamDto,
  type TeamFilters,
  type TeamPlannerImpactDto,
  type TeamPlannerImpactRequestDto,
  type UpdateTeamDto,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RequirePermission } from '../auth/decorators/require-permission.decorator';
import { TeamsService } from './teams.service';
import { LiveTopic, NoLiveTopic } from '../live/live-topic.decorator';

/**
 * Team admin CRUD per docs/13-api-design.md#teams-admin-only.
 *
 * Every endpoint requires `teams.manage` (class-level `@RequirePermission`,
 * docs/25 §3 B2; global `PermissionsGuard`), held only by `admin` — the
 * Phase 11 "admin-only" gate. A `Team` is a company-wide team (revised
 * 2026-11-12) with two rosters — dispatchers and planiści (`dispatcherIds` /
 * `plannerIds` in the bodies); a vehicle is assigned to a team through
 * `Vehicle.dispatchTeamId` (it replaced the legacy single
 * `Vehicle.dispatcherId`). The team catalog is an explicit replacement for the
 * external "raport DAF" Excel.
 *
 * Every mutation is audited on the team (`before` → `after` carry both
 * rosters) and publishes the `user` live topic, which also re-reads every
 * lookup (`/lookups/teams`, `/lookups/planisci`) on the web (docs/35 §4.3).
 * Since T2 (2026-11-13) create / update / reactivate may move vehicles into the
 * team (their planista joined it, or it came back to life), so those three
 * publish `vehicle` too; deactivate and delete move nothing.
 *
 * Hard-delete is GUARDED (409 if the team still references dispatchers,
 * planiści or vehicles) — deactivate via `/teams/:id/deactivate` to take a
 * referenced team out of service.
 */
@Controller('teams')
@RequirePermission('teams.manage')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(TeamFiltersSchema)) query: TeamFilters,
  ): Promise<TeamDto[]> {
    return this.teams.list(query);
  }

  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TeamDto> {
    return this.teams.getById(id);
  }

  /**
   * Read-only preview (T2): the vehicles a save of the planiści roster would
   * move into the team — for the web confirmation dialog (docs/14 §7.9.20 B).
   * POST because the body carries up to 50 uuids; nothing is written, so no
   * `@Audit` (allowlisted in `audit-coverage.inverse.spec.ts`) and no topic.
   * Declared before `:id/...` routes for readability only (no overlap).
   */
  @Post('planner-impact')
  @NoLiveTopic('read-only preview of a roster save, persists nothing')
  @HttpCode(HttpStatus.OK)
  async plannerImpact(
    @Body(new ZodValidationPipe(TeamPlannerImpactRequestSchema)) dto: TeamPlannerImpactRequestDto,
  ): Promise<TeamPlannerImpactDto> {
    return this.teams.plannerImpact(dto);
  }

  @Post()
  @LiveTopic('user', 'vehicle') // T2: joining planiści bring their vehicles
  @HttpCode(HttpStatus.CREATED)
  @Audit({
    action: 'createTeam',
    targetType: 'Team',
    targetKey: (_req, result) => (result as { id?: string }).id,
  })
  async create(
    @Body(new ZodValidationPipe(CreateTeamSchema)) dto: CreateTeamDto,
  ): Promise<TeamDto> {
    return this.teams.create(dto);
  }

  @Patch(':id')
  @LiveTopic('user', 'vehicle') // T2: joining planiści bring their vehicles
  @Audit({
    action: 'updateTeam',
    targetType: 'Team',
    targetKey: (req) => req.params?.id,
  })
  async update(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateTeamSchema)) dto: UpdateTeamDto,
  ): Promise<TeamDto> {
    return this.teams.update(id, dto);
  }

  @Post(':id/deactivate')
  @LiveTopic('user')
  @HttpCode(HttpStatus.OK)
  @Audit({
    action: 'deactivateTeam',
    targetType: 'Team',
    targetKey: (req) => req.params?.id,
  })
  async deactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TeamDto> {
    return this.teams.deactivate(id);
  }

  @Post(':id/reactivate')
  @LiveTopic('user', 'vehicle') // T2: its planiści' vehicles come back into it
  @HttpCode(HttpStatus.OK)
  @Audit({
    action: 'reactivateTeam',
    targetType: 'Team',
    targetKey: (req) => req.params?.id,
  })
  async reactivate(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<TeamDto> {
    return this.teams.reactivate(id);
  }

  /**
   * Hard-delete (admin-only). GUARDED: 409 when the team still references
   * dispatchers, planiści or vehicles — deactivate instead. No `reason` body (Team is a
   * small admin catalog, unlike Vehicle/Carrier hard-delete which require one).
   */
  @Delete(':id')
  @LiveTopic('user')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Audit({
    action: 'deleteTeam',
    targetType: 'Team',
    targetKey: (req) => req.params?.id,
  })
  async delete(
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    await this.teams.hardDelete(id);
  }
}
