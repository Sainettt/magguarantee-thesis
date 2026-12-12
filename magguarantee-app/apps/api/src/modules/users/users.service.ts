import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  USER_CARRIER_ARCHIVE_ONLY,
  USER_CARRIER_ARCHIVE_ONLY_MESSAGE,
  USER_CARRIER_ROLE_LOCKED,
  USER_CARRIER_ROLE_LOCKED_MESSAGE,
  USER_LIDER_ID_INVALID,
  USER_LIDER_ID_INVALID_MESSAGE,
  USER_MANAGED_BY_MAGSPACE,
  type CreateUserDto,
  type Permission,
  type ResetPasswordModeDto,
  type UpdateUserDto,
  type UserDtoFull,
  type UserFilters,
  type UserWithTemporaryPasswordDto,
} from '@magguarantee/shared';

import type { Env } from '../../config/env.schema';
import { AuditContext } from '../../common/audit';
import { storedOverrideList } from '../../common/authz/effective-permissions';
import { PasswordService } from '../auth/password.service';
import { RefreshTokenRepository } from '../auth/refresh-token.repository';
import { MailService } from '../mail/mail.service';
import { pendingFieldsAfterSave } from '../../common/utils/pending-fields';
import { generateRandomPassword } from '../../common/utils/random-password';
import {
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import { assertLiderPair } from './lider-pair';
import { assertOverridesFit, overridePruneFor } from './permission-overrides';
import {
  membershipDropFlags,
  teamsLeftMetadata,
  teamsLeftOnRoleChange,
  type TeamsLeft,
} from './role-change-team-memberships';
import {
  UsersRepository,
  type UserLiderMiniRow,
  type UserRow,
  type UserTeamRefRow,
  type UserUpdateData,
} from './users.repository';

/** Why a `liderId` was refused — `extensions.reason` of `USER_LIDER_ID_INVALID`. */
type LiderIdRefusal =
  | 'role_not_planista'
  | 'self'
  | 'not_found'
  | 'not_planista'
  | 'inactive'
  | 'not_lider';

/** The role a user will effectively act as once the directory syncs (`roleOverride ?? role`). */
function effectiveRole(
  role: UserRow['role'],
  roleOverride: UserRow['roleOverride'],
): UserRow['role'] {
  return roleOverride ?? role;
}

/**
 * Phase 2 admin-CRUD service for `User`. The auth slice (login + 2FA) keeps
 * its own narrow methods at the bottom of this class — they are unchanged
 * from Phase 1.
 *
 * Per docs/13-api-design.md#users-admin-only every endpoint here is
 * admin-only. `przewoznik` users are NOT created via this service — they
 * come in through `CarriersService.create`, which provisions a user + carrier
 * row in the same transaction.
 */
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly repo: UsersRepository,
    private readonly passwords: PasswordService,
    private readonly refreshTokens: RefreshTokenRepository,
    // Optional so existing unit tests (which construct the service with three
    // args) keep compiling; production DI always injects both.
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly configService?: ConfigService<Env, true>,
  ) {}

  /** Sign-in URL for account lifecycle emails (APP_URL root). */
  private loginUrl(): string {
    const appUrl =
      this.configService?.get('APP_URL', { infer: true }) ??
      'http://localhost:3000';
    return appUrl.replace(/\/$/, '');
  }

  /**
   * Fire-and-log account-lifecycle email. Never throws into the caller — a
   * mail hiccup must not fail the admin's create/deactivate/reactivate action
   * (the DB mutation already committed). No-op when MailService is absent
   * (unit tests).
   */
  private notifyAccount(send: () => Promise<void>, context: string): void {
    if (!this.mailService) return;
    void send().catch((err) => {
      this.logger.warn({
        msg: `account ${context} email failed`,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // ── Admin CRUD ───────────────────────────────────────────

  async list(filters: UserFilters): Promise<{
    items: UserDtoFull[];
    nextCursor: string | null;
  }> {
    const rows = await this.repo.list({
      role: filters.role,
      active: filters.active,
      lider: filters.lider,
      liderId: filters.liderId,
      cursor: filters.cursor,
      limit: filters.limit,
    });
    const hasNext = rows.length > filters.limit;
    const page = hasNext ? rows.slice(0, filters.limit) : rows;
    // One batched lookup for every leader on the page (no N+1).
    const liderIds = [
      ...new Set(page.map((r) => r.liderId).filter((v): v is string => v !== null)),
    ];
    const liders = await this.repo.findLiderMinis(liderIds);
    return {
      items: page.map((r) =>
        this.toDto(r, r.liderId ? (liders.get(r.liderId) ?? null) : null),
      ),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async getById(id: string): Promise<UserDtoFull> {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException('Użytkownik nie znaleziony');
    return this.toDtoResolved(row);
  }

  async create(dto: CreateUserDto): Promise<UserWithTemporaryPasswordDto> {
    // The Zod schema already excludes `przewoznik`; this assertion is
    // defence-in-depth in case the pipe is bypassed in tests.
    if ((dto.role as string) === 'przewoznik') {
      throw new UnprocessableEntityException(
        'Przewoźników utwórz endpointem POST /carriers',
      );
    }
    // The controller's `CreateUserRequestSchema` already refused a bad pair
    // with the same 422; repeated here for callers that bypass the pipe.
    const lider = dto.lider ?? false;
    assertLiderPair(dto.role, lider);
    // docs/29 U9 — the planista's leader (a new account has no id yet, so
    // "not himself" holds trivially).
    const liderId = dto.liderId ?? null;
    if (liderId !== null) await this._assertLiderTarget(liderId, null, dto.role);
    const plain = dto.password ?? generateRandomPassword();
    const passwordHash = await this.passwords.hash(plain);
    let row: UserRow;
    try {
      row = await this.repo.create({
        login: dto.login,
        email: dto.email,
        name: dto.name,
        role: dto.role,
        passwordHash,
        liderId,
        active: dto.active ?? true,
        lider,
        // Force is always on: every admin-issued password (generated OR custom)
        // must be changed on first login. The issuance counts as a change, so
        // stamp `passwordChangedAt` too (docs/15-auth-strategy.md).
        mustChangePassword: true,
        passwordChangedAt: new Date(),
      });
    } catch (err) {
      throw uniqueViolationToConflict(
        err,
        'Login lub email są już zajęte',
      );
    }
    if (!dto.password) {
      this.logger.log({
        msg: 'user created with generated password',
        userId: row.id,
        login: row.login,
      });
    }
    // Account-created notification (no password — the admin hands the temp
    // password over out-of-band; it is returned on-screen below).
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountCreated(row.email, {
          name: row.name || row.login,
          loginName: row.login,
          temporaryPassword: plain,
          loginUrl: this.loginUrl(),
        }),
      'created',
    );
    return { ...(await this.toDtoResolved(row)), temporaryPassword: plain };
  }

  async update(id: string, dto: UpdateUserDto): Promise<UserDtoFull> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new NotFoundException('Użytkownik nie znaleziony');
    if (dto.role && (dto.role as string) === 'przewoznik') {
      throw new UnprocessableEntityException(
        'Nie można zmienić roli na przewoźnika tym endpointem',
      );
    }
    this._assertCarrierRoleKept(existing, dto);
    this._assertCarrierAccountNotSwitchedOff(existing, dto);
    // Hand-back: once the account is `local`, `role` is owned here and nothing
    // consults `roleOverride` any more. Leaving it set would be a trap — it
    // silently wins again the day someone flips the account back to
    // `magspace`, resurrecting a decision nobody remembers making. So the
    // hand-back clears it, and wins over any `roleOverride` in the same body;
    // the current `role` stays as it is (docs/24 §9). Resolved BEFORE the
    // checks below, which must judge the override the row will really carry.
    const handingBack = existing.managedBy === 'magspace' && dto.managedBy === 'local';
    const roleOverride = handingBack ? null : dto.roleOverride;
    this._assertDirectoryOwnedFields(existing, dto, roleOverride);
    this._assertLiderPairs(existing, dto, roleOverride);
    const overrides = this._resolveOverrides(existing, dto);
    const liderId = await this._resolveLiderId(existing, dto, roleOverride);
    const teamsLeft = await this._teamsToLeave(existing, dto, roleOverride);
    const carrierPendingFields = await this._carrierPendingAfterEmail(existing, dto);
    // Full pre-image; the interceptor trims it to the response's key-set, so
    // a leadership change lands in the `updateUser` row as before → after.
    AuditContext.setBefore(await this.toDtoResolved(existing));
    const data: UserUpdateData = {
      // `email` is NOT NULL post-phase3_blocks — patch with the value
      // verbatim; the Zod schema already rejected null upstream.
      ...(dto.email !== undefined ? { email: dto.email } : {}),
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      // `role` and `lider` go out in this one UPDATE: the CHECK
      // `user_lider_requires_lider_role` judges the final pair only.
      ...(dto.role !== undefined ? { role: dto.role } : {}),
      ...(dto.lider !== undefined ? { lider: dto.lider } : {}),
      ...(liderId !== undefined ? { liderId } : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
      ...(dto.managedBy !== undefined ? { managedBy: dto.managedBy } : {}),
      // Clearing the override hands the role decision back to the stanowisko
      // mapping; the change takes effect on the next sign-in or reconcile.
      ...(roleOverride !== undefined ? { roleOverride } : {}),
      // docs/25 B6 — the lists in the body, or the stored ones pruned by a
      // `(role, lider)` change; same UPDATE as the pair they are judged on.
      ...overrides,
      // Leaving the planista (2026-11-12) / dyspozytor (T3, 2026-11-13) role
      // leaves that roster's team(s), same UPDATE.
      ...membershipDropFlags(teamsLeft),
      // docs/36 §3.1 p. 11 — a real e-mail of a przewoźnik clears his
      // carrier's `email` mark, same UPDATE as the address.
      ...(carrierPendingFields !== undefined ? { carrierPendingFields } : {}),
    };
    try {
      // docs/35 decision 31 — switching the account off drops its Web Push
      // subscriptions in the same write.
      const updated =
        dto.active === false
          ? await this.repo.updateAndDropPushSubscriptions(id, data)
          : await this.repo.update(id, data);
      if (teamsLeft) this._recordTeamsLeft(updated, teamsLeft);
      return this.toDtoResolved(updated);
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw uniqueViolationToConflict(err, 'Konflikt unikalności');
      }
      throw err;
    }
  }

  /**
   * A directory-managed account has its `role`, `active` and — unless an admin
   * granted the role by hand — `lider` re-synced on every sign-in and every
   * reconcile run, so accepting an edit here would be a lie: the value would
   * be reverted within minutes and nobody would know why. Refuse instead, and
   * name the two ways out — hand the account back to local management, or
   * grant the role through `roleOverride`, which the reconcile respects
   * (docs/24 §4, docs/28 §2).
   *
   * Deliberately allowed on a managed account: `managedBy` itself (that IS the
   * way out), `roleOverride`, `lider` next to a `roleOverride` (stored, or set
   * in this body — the sync then keeps the stored flag), the cosmetic
   * `name` / `email` fields, which the next sync overwrites, `liderId` —
   * MAGSpace has no hierarchy, the directory never touches it, so only an
   * admin sets it (docs/29 U9) — and `extraPermissions` / `deniedPermissions`
   * (docs/25 §3 B6): the directory never sets them either, it only prunes the
   * entries a role / leader change it applies no longer admits.
   *
   * `roleOverride` is the value this UPDATE will write (`undefined` = keep).
   */
  private _assertDirectoryOwnedFields(
    existing: UserRow,
    dto: UpdateUserDto,
    roleOverride: UserRow['roleOverride'] | undefined,
  ): void {
    if (existing.managedBy !== 'magspace' || dto.managedBy === 'local') return;
    const finalOverride = roleOverride !== undefined ? roleOverride : existing.roleOverride;
    const blocked: string[] = [];
    if (dto.role !== undefined && dto.role !== existing.role) blocked.push('role');
    if (dto.active !== undefined && dto.active !== existing.active) blocked.push('active');
    if (dto.lider !== undefined && dto.lider !== existing.lider && finalOverride === null) {
      blocked.push('lider');
    }
    if (blocked.length === 0) return;
    throw new UnprocessableEntityException({
      message:
        'Rola, aktywność i flaga lidera tego użytkownika są zarządzane w MAGSpace. ' +
        'Ustaw „rolę przyznaną ręcznie” albo przełącz konto na zarządzanie lokalne.',
      extensions: { code: USER_MANAGED_BY_MAGSPACE, fields: blocked },
    });
  }

  /**
   * `lider ⇒ role ∈ LIDER_ROLES`, judged on the MERGED row (PATCH is partial),
   * for two pairs (docs/28 §7 R2):
   *  - the `role` this UPDATE leaves in the row — else the CHECK
   *    `user_lider_requires_lider_role` turns the request into a 500;
   *  - the `roleOverride` it leaves (when set) — the next sync copies it into
   *    `role` next to the stored flag, and would hit the same CHECK there,
   *    failing a sign-in or the reconcile.
   *
   * Consequence (docs/28 variant A): `{ roleOverride: 'planista', lider: true }`
   * on a `magspace` weryfikator is refused — `role` is not rewritten here (the
   * override applies at the next sign-in, docs/24), so the stored pair would be
   * weryfikator + lider. Grant leadership after that sign-in, or through
   * «Nadaj dostęp», which writes `role`, `roleOverride` and `lider` together.
   */
  private _assertLiderPairs(
    existing: UserRow,
    dto: UpdateUserDto,
    roleOverride: UserRow['roleOverride'] | undefined,
  ): void {
    const lider = dto.lider ?? existing.lider;
    if (!lider) return;
    assertLiderPair(dto.role ?? existing.role, lider, 'role');
    const finalOverride = roleOverride !== undefined ? roleOverride : existing.roleOverride;
    if (finalOverride !== null) assertLiderPair(finalOverride, lider, 'roleOverride');
  }

  /**
   * Decision Q5 (2026-10-27, bug fix): a carrier account keeps its role. It is
   * bound to its Carrier row (fleet, wnioski, ownership guards key on
   * `Carrier.userId`), so turning it into an employee here would leave a
   * carrier company whose login suddenly acts as staff. Until B6 only the
   * opposite direction ("to przewoznik", just above) was refused, and the
   * admin form sent `role: 'pracownik'` for carriers, silently converting them
   * on save. `UpdateUserSchema.role` cannot carry `przewoznik`, so ANY role in
   * the body of a przewoznik row differs from the stored one.
   */
  /**
   * The `email` mark of a przewoźnik lives on his carrier row (docs/36 §3.1
   * p. 10), but an admin may change the address here too. A real address —
   * not a `…@myfloat.invalid` placeholder, which this schema does not refuse
   * — clears the mark like `PATCH /carriers/:id` does (`clearedPendingKeys`,
   * only the `email` key is judged). Answers the carrier's new
   * `pendingFields`, or `undefined` when nothing changes (not a przewoźnik, no
   * `email` in the body, no carrier, no mark, a placeholder).
   */
  private async _carrierPendingAfterEmail(
    existing: UserRow,
    dto: UpdateUserDto,
  ): Promise<string[] | undefined> {
    // Role-keyed on purpose: only a przewoźnik owns a carrier row (not a
    // permission check).
    if (existing.role !== 'przewoznik' || dto.email === undefined) return undefined;
    const current = await this.repo.findOwnCarrierPendingFields(existing.id);
    if (current === null) return undefined;
    return pendingFieldsAfterSave('carrier', current, { email: dto.email });
  }

  private _assertCarrierRoleKept(existing: UserRow, dto: UpdateUserDto): void {
    if (existing.role !== 'przewoznik' || dto.role === undefined) return;
    throw new UnprocessableEntityException({
      message: USER_CARRIER_ROLE_LOCKED_MESSAGE,
      extensions: { code: USER_CARRIER_ROLE_LOCKED },
    });
  }

  /**
   * docs/39 §4.8 — a carrier's login closes only with its carrier («Archiwizuj»,
   * `POST /carriers/:id/archive`), never here: once the archive replaced the
   * «Aktywny» checkbox, a live carrier never has `active = false`. Refused
   * (422 `USER_CARRIER_ARCHIVE_ONLY`, `extensions.fields`) on a `przewoznik`
   * row: `active` turned from `true` to `false` (re-sending the stored value
   * — the user form sends `active` on every save — passes), and
   * `managedBy: 'magspace'` (the directory reconcile would deactivate an
   * account MAGSpace does not know). Role-keyed on purpose — the account
   * TYPE, not a permission.
   */
  private _assertCarrierAccountNotSwitchedOff(existing: UserRow, dto: UpdateUserDto): void {
    if (existing.role !== 'przewoznik') return;
    const fields: string[] = [];
    if (dto.active === false && existing.active) fields.push('active');
    if (dto.managedBy === 'magspace' && existing.managedBy !== 'magspace') fields.push('managedBy');
    if (fields.length === 0) return;
    throw carrierArchiveOnly(fields);
  }

  /**
   * The override columns this PATCH writes (docs/25 §3 B6), judged on the
   * MERGED row — the final `role` (`dto.role ?? stored`) and `lider`:
   *  - a list in the body must fit it, else 422 (`assertOverridesFit`:
   *    `USER_PERMISSION_NOT_GRANTABLE` / `USER_PERMISSION_NOT_REVOCABLE` /
   *    `USER_ADMIN_CANNOT_BE_DENIED`), and is written in catalog order;
   *  - a stored list NOT in the body is pruned when `(role, lider)` changes
   *    (`overridePruneFor`), otherwise left alone.
   * Judged against `role`, not `roleOverride`: `role` is what the permissions
   * are computed from today; a pending override reaches `role` at the next
   * sign-in, and that sync prunes again.
   * Recorded by the `updateUser` row — `UserDtoFull` carries both lists, so
   * a prune shows up in its before → after.
   */
  private _resolveOverrides(
    existing: UserRow,
    dto: UpdateUserDto,
  ): Partial<{ extraPermissions: Permission[]; deniedPermissions: Permission[] }> {
    const next = { role: dto.role ?? existing.role, lider: dto.lider ?? existing.lider };
    assertOverridesFit(next, { extra: dto.extraPermissions, denied: dto.deniedPermissions });
    const sent = {
      ...(dto.extraPermissions !== undefined
        ? { extraPermissions: storedOverrideList(dto.extraPermissions) }
        : {}),
      ...(dto.deniedPermissions !== undefined
        ? { deniedPermissions: storedOverrideList(dto.deniedPermissions) }
        : {}),
    };
    const prune = overridePruneFor({ ...existing, ...sent }, next);
    if (!prune) return sent;
    this.logger.log({
      msg: 'permission overrides pruned by a role / leader change',
      userId: existing.id,
      role: next.role,
      lider: next.lider,
      removed: prune.removed,
    });
    return { ...sent, ...prune.data };
  }

  /**
   * The `liderId` this PATCH writes (docs/29 U9), judged on the MERGED row —
   * `undefined` = leave the column alone:
   *  - an explicit new leader → validated (`_assertLiderTarget`) and written;
   *  - the stored value re-sent while still a planista → no-op, NOT
   *    re-validated: the link may be stale on purpose (its target lost the
   *    flag, U10) and re-saving the form must not fail on it;
   *  - `null` → cleared;
   *  - omitted, but the effective role (`roleOverride ?? role`) stops being
   *    `planista` → cleared, so no non-planista keeps a leader link.
   * Only the account's OWN link is touched: a leader who loses his `lider`
   * flag or his planista role keeps his subordinates linked (U10) — the
   * decision rule checks the flag at decision time instead.
   */
  private async _resolveLiderId(
    existing: UserRow,
    dto: UpdateUserDto,
    roleOverride: UserRow['roleOverride'] | undefined,
  ): Promise<string | null | undefined> {
    const finalOverride = roleOverride !== undefined ? roleOverride : existing.roleOverride;
    const role = effectiveRole(dto.role ?? existing.role, finalOverride);
    if (dto.liderId === null) return existing.liderId === null ? undefined : null;
    if (dto.liderId !== undefined) {
      if (dto.liderId === existing.liderId && role === 'planista') return undefined;
      await this._assertLiderTarget(dto.liderId, existing.id, role);
      return dto.liderId;
    }
    if (role !== 'planista' && existing.liderId !== null) return null;
    return undefined;
  }

  /**
   * The team memberships this PATCH takes the account out of, or `null`
   * (`role-change-team-memberships.ts`): the planista team (2026-11-12) and /
   * or every dispatcher team (T3, 2026-11-13). Judged on the effective role
   * (`roleOverride ?? role`) of the MERGED row — the rule that clears
   * `liderId`: when it stops being `planista` / `dyspozytor`, that roster's
   * `team_members` rows go in the same UPDATE. `active` plays no part —
   * deactivation keeps the membership.
   */
  private async _teamsToLeave(
    existing: UserRow,
    dto: UpdateUserDto,
    roleOverride: UserRow['roleOverride'] | undefined,
  ): Promise<TeamsLeft | null> {
    const finalOverride = roleOverride !== undefined ? roleOverride : existing.roleOverride;
    const role = effectiveRole(dto.role ?? existing.role, finalOverride);
    return teamsLeftOnRoleChange(this.repo, existing, role);
  }

  /**
   * Records the removal on the request's own `updateUser` audit row (same
   * place as an admin-side override prune — `UserDtoFull` carries no team):
   * `metadata.plannerTeamLeft` and / or `metadata.dispatcherTeamsLeft`.
   */
  private _recordTeamsLeft(user: UserRow, left: TeamsLeft): void {
    AuditContext.setMetadata(teamsLeftMetadata(left));
    this.logger.log({
      msg: 'user left his team(s) with the role',
      userId: user.id,
      plannerTeamId: left.plannerTeam?.id ?? null,
      dispatcherTeamIds: left.dispatcherTeams.map((t) => t.id),
      role: user.role,
      roleOverride: user.roleOverride,
    });
  }

  /**
   * U9 — a leader link is legal only on an (effective) `planista`, and only
   * to ANOTHER active planista who carries `lider = true`. 422
   * `USER_LIDER_ID_INVALID` with `extensions.reason` otherwise — checked
   * here, not by the database (a cross-row rule, like `TeamMember.kind`).
   */
  private async _assertLiderTarget(
    liderId: string,
    selfId: string | null,
    role: UserRow['role'],
  ): Promise<void> {
    const refuse = (reason: LiderIdRefusal): never => {
      throw new UnprocessableEntityException({
        message: USER_LIDER_ID_INVALID_MESSAGE,
        extensions: { code: USER_LIDER_ID_INVALID, reason },
      });
    };
    if (role !== 'planista') refuse('role_not_planista');
    if (liderId === selfId) refuse('self');
    const target = await this.repo.findById(liderId);
    if (!target) return refuse('not_found');
    if (target.role !== 'planista') refuse('not_planista');
    if (!target.active) refuse('inactive');
    if (!target.lider) refuse('not_lider');
  }

  async deactivate(id: string): Promise<UserDtoFull> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new NotFoundException('Użytkownik nie znaleziony');
    // docs/39 §4.8 — a carrier's login closes only through the carrier archive.
    if (existing.role === 'przewoznik') throw carrierArchiveOnly();
    if (!existing.active) {
      throw new ConflictException('Użytkownik jest już nieaktywny');
    }
    // docs/35 decision 31 — the Web Push subscriptions go in the same write.
    const updated = await this.repo.updateAndDropPushSubscriptions(id, { active: false });
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountDeactivated(updated.email, {
          name: updated.name || updated.login,
          loginName: updated.login,
        }),
      'deactivated',
    );
    return this.toDtoResolved(updated);
  }

  async reactivate(id: string): Promise<UserDtoFull> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new NotFoundException('Użytkownik nie znaleziony');
    if (existing.active) {
      throw new ConflictException('Użytkownik jest już aktywny');
    }
    const updated = await this.repo.update(id, { active: true });
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountReactivated(updated.email, {
          name: updated.name || updated.login,
          loginName: updated.login,
          loginUrl: this.loginUrl(),
        }),
      'reactivated',
    );
    return this.toDtoResolved(updated);
  }

  /**
   * Admin reset-password. Body is a discriminated union:
   *  - `{ mode: 'generate' }`         → API generates the password.
   *  - `{ mode: 'custom', password }` → admin supplies it (PasswordSchema).
   *
   * Either way: set `mustChangePassword=true` (force is always on), stamp
   * `passwordChangedAt`, persist the hash, REVOKE every refresh token of the
   * target user (a reset must kill the victim's old sessions), and return the
   * effective plaintext once as `temporaryPassword`.
   */
  async resetPassword(
    id: string,
    mode: ResetPasswordModeDto,
  ): Promise<UserWithTemporaryPasswordDto> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new NotFoundException('Użytkownik nie znaleziony');
    const plain =
      mode.mode === 'custom' ? mode.password : generateRandomPassword();
    const passwordHash = await this.passwords.hash(plain);
    const updated = await this.repo.update(id, {
      passwordHash,
      mustChangePassword: true,
      passwordChangedAt: new Date(),
    });
    // A reset invalidates the victim's existing sessions.
    const revoked = await this.refreshTokens.revokeAllForUser(id);
    this.logger.log({
      msg: 'admin password reset issued; sessions revoked',
      userId: id,
      login: updated.login,
      mode: mode.mode,
      revokedSessions: revoked,
    });
    // Same template as the carrier reset — one `account-password-reset` for
    // both audiences (decision 2026-07-30). Sent for `custom` mode too: the
    // user's old password stopped working either way.
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountPasswordReset(updated.email, {
          name: updated.name || updated.login,
          loginName: updated.login,
          temporaryPassword: plain,
          loginUrl: this.loginUrl(),
        }),
      'password reset',
    );
    return { ...(await this.toDtoResolved(updated)), temporaryPassword: plain };
  }

  async softDelete(id: string): Promise<void> {
    const existing = await this.repo.findById(id);
    if (!existing) throw new NotFoundException('Użytkownik nie znaleziony');
    // docs/39 §4.8 — deleting a carrier's account here would orphan its
    // carrier; the carrier archive (or «Usuń trwale») handles both.
    if (existing.role === 'przewoznik') throw carrierArchiveOnly();
    // Also deletes the user's Web Push subscriptions, same transaction (docs/35 decision 31).
    await this.repo.softDelete(id);
  }

  // ── DTO mapping ──────────────────────────────────────────

  /**
   * `toDto` with the leader mini looked up (one extra read when `liderId` is
   * set). Every single-row response of this service goes through here.
   */
  async toDtoResolved(row: UserRow): Promise<UserDtoFull> {
    if (!row.liderId) return this.toDto(row, null);
    const liders = await this.repo.findLiderMinis([row.liderId]);
    return this.toDto(row, liders.get(row.liderId) ?? null);
  }

  /**
   * Synchronous mapping. `liderUser` is the resolved leader mini — callers
   * that did not resolve it (a batch, or a fresh account that cannot have a
   * leader yet) pass `null`; `liderId` is always the stored value.
   */
  toDto(row: UserRow, liderUser: UserLiderMiniRow | null = null): UserDtoFull {
    return {
      id: row.id,
      login: row.login,
      email: row.email,
      name: row.name,
      role: row.role,
      active: row.active,
      liderId: row.liderId ?? null,
      liderUser: liderUser
        ? {
            id: liderUser.id,
            login: liderUser.login,
            name: liderUser.name,
            active: liderUser.active,
            lider: liderUser.lider,
          }
        : null,
      mustChangePassword: row.mustChangePassword,
      lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
      managedBy: row.managedBy,
      authProvider: row.authProvider,
      roleOverride: row.roleOverride,
      lider: row.lider,
      directorySyncedAt: row.directorySyncedAt
        ? row.directorySyncedAt.toISOString()
        : null,
      // docs/25 B6 — what is stored, minus ids that left the catalog.
      extraPermissions: storedOverrideList(row.extraPermissions),
      deniedPermissions: storedOverrideList(row.deniedPermissions),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ── Auth-slice helpers (used by AuthService) ─────────────

  findByLogin(login: string): Promise<UserRow | null> {
    return this.repo.findByLogin(login);
  }

  findById(id: string): Promise<UserRow | null> {
    return this.repo.findById(id);
  }

  /** `UserDto.carrierId` — the user's live Carrier row (docs/25 B6, Q2). */
  findOwnCarrierId(userId: string): Promise<string | null> {
    return this.repo.findOwnCarrierId(userId);
  }

  /**
   * The teams of the user's dispatcher roster memberships, by name (T3) —
   * `AuthUser.teamIds` and `UserDto.teams` of a dyspozytor.
   */
  findDispatcherTeams(userId: string): Promise<UserTeamRefRow[]> {
    return this.repo.findDispatcherTeams(userId);
  }

  /** Google SSO: first link matches on e-mail (docs/24 decision #10). */
  findByEmail(email: string): Promise<UserRow | null> {
    return this.repo.findByEmail(email);
  }

  /** Google SSO: every subsequent sign-in matches on the stable `sub`. */
  findByGoogleSub(googleSub: string): Promise<UserRow | null> {
    return this.repo.findByGoogleSub(googleSub);
  }

  incrementFailedAttempts(id: string): Promise<number> {
    return this.repo.incrementFailedAttempts(id);
  }

  resetFailedAttempts(id: string): Promise<void> {
    return this.repo.resetFailedAttempts(id);
  }

  lockUntil(id: string, until: Date): Promise<void> {
    return this.repo.lockUntil(id, until);
  }

  updateLastLogin(id: string, at: Date): Promise<void> {
    return this.repo.updateLastLogin(id, at);
  }

  /**
   * Persist a password change initiated by the auth slice (self-service reset
   * confirm / forced change). Sets the new hash, stamps `passwordChangedAt`,
   * and applies the `mustChangePassword` flag. Token revocation is the
   * caller's responsibility (AuthService owns refresh-token lifecycle).
   */
  async applyPasswordChange(
    id: string,
    passwordHash: string,
    opts: { mustChangePassword: boolean },
  ): Promise<void> {
    await this.repo.update(id, {
      passwordHash,
      passwordChangedAt: new Date(),
      mustChangePassword: opts.mustChangePassword,
    });
  }
}

/**
 * 422 `USER_CARRIER_ARCHIVE_ONLY` (docs/39 §4.8) — the Users module does not
 * switch a carrier account off; `fields` names the refused PATCH keys (absent
 * on `POST /users/:id/deactivate` and `DELETE /users/:id`).
 */
function carrierArchiveOnly(fields?: readonly string[]): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message: USER_CARRIER_ARCHIVE_ONLY_MESSAGE,
    extensions: {
      code: USER_CARRIER_ARCHIVE_ONLY,
      ...(fields ? { fields: [...fields] } : {}),
    },
  });
}
