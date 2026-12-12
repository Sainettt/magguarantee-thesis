import { Injectable } from '@nestjs/common';

import type { Prisma } from '@magguarantee/database';

import { PrismaService } from '../prisma/prisma.service';
import { INCLUDE_SOFT_DELETED } from '../prisma/soft-delete.extension';

/**
 * Row shape returned by the user repository.
 *
 * `email` is NOT NULL post-phase3_blocks. `passwordHash` is NULLABLE — the
 * NOT NULL added by phase3_blocks was dropped again by
 * `20260507195536_phase3_blocks_audit_revert`, and Google-provisioned users
 * (docs/24) genuinely have no hash until they set one through the ordinary
 * "Zapomniałem hasła" flow. `PasswordService.compareConstantTime` already
 * treats a null hash as "no password login", so nothing downstream has to
 * branch on it — but the type must not claim otherwise, because these rows are
 * cast (`row as UserRow`), never parsed.
 */
export type UserRow = {
  id: string;
  login: string;
  email: string;
  passwordHash: string | null;
  role:
    | 'admin'
    | 'pracownik'
    | 'opiekun'
    | 'planista'
    | 'dyspozytor'
    | 'przewoznik'
    | 'eksport'
    | 'weryfikator';
  name: string | null;
  active: boolean;
  /**
   * The planista's leader (docs/29 R8, U9) — replaced the free-text
   * `liderEmail` (column dropped 2026-11-17). Meaningful only on planista
   * rows; set by an admin.
   */
  liderId: string | null;
  // A dispatcher's teams are his `team_members` rows — `findDispatcherTeams`
  // (the single-team `users.teamId` of Phase 11 – T2 was dropped 2026-11-17).
  // Forced change-password gate + last-change stamp (migration
  // 20260616120000_user_password_lifecycle).
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  failedAttempts: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  // ── Google SSO (docs/24) ───────────────────────────
  authProvider: 'local' | 'google';
  googleSub: string | null;
  /**
   * Leader flag over `role` (docs/28). Never true outside `LIDER_ROLES` — CHECK
   * `user_lider_requires_lider_role`. Set by an admin. Not `liderId` (whose leader this user has).
   */
  lider: boolean;
  /**
   * Per-user permission overrides (docs/25 §3 B6), exactly as stored: text[]
   * with no DB check against the catalog, so a value may be unknown or no
   * longer fit the role — `common/authz/effective-permissions.ts` filters both
   * lists on every read. Written by an admin (`PATCH /users/:id`),
   * pruned on a role change (`permission-overrides.ts`).
   */
  extraPermissions: string[];
  deniedPermissions: string[];
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

/**
 * The columns `UsersRepository.update` writes. `email` cannot be nulled — the
 * column is NOT NULL post-phase3_blocks. Omit = "do not touch".
 */
export type UserUpdateData = Partial<{
  email: string;
  name: string | null;
  role: UserRow['role'];
  /** docs/29 U9 — validated by `UsersService`. */
  liderId: string | null;
  active: boolean;
  passwordHash: string;
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  authProvider: UserRow['authProvider'];
  googleSub: string | null;
  /**
   * Write it in the SAME update as `role` whenever both change — the CHECK
   * `user_lider_requires_lider_role` sees only the final pair.
   */
  lider: boolean;
  /**
   * docs/25 §3 B6 — validated (admin) or pruned (`pruneOverrides`) by the
   * caller against the FINAL `(role, lider)` of this same update.
   */
  extraPermissions: string[];
  deniedPermissions: string[];
  /**
   * NOT a column: deletes the user's `planista` row in `team_members` in the
   * SAME update (a nested relation write — atomic with the role change). Set
   * by the callers that take an account out of the planista role
   * (`role-change-team-memberships.ts`, 2026-11-12); never set on deactivation
   * or soft-delete, which keep the membership.
   */
  dropPlannerTeamMembership: true;
  /**
   * NOT a column: deletes EVERY `dyspozytor` row of the user in
   * `team_members` (all his dispatcher teams) in the SAME update — the T3
   * twin of `dropPlannerTeamMembership` (2026-11-13), set by the same callers
   * when the account leaves the dyspozytor role.
   */
  dropDispatcherTeamMemberships: true;
  /**
   * NOT a column: the new `Carrier.pendingFields` of the user's carrier
   * (przewoźnik only), written in the SAME update as `email` (a nested
   * relation write — atomic with it). Set by `UsersService.update` when a real
   * e-mail clears the carrier's `email` mark (docs/36 §3.1 p. 11).
   */
  carrierPendingFields: string[];
}>;

/** A team the user is a member of — `{ id, name }`. */
export interface UserTeamRefRow {
  id: string;
  name: string;
}

/** The team a planista is in (`team_members`, kind=planista). */
export type UserPlannerTeamRow = UserTeamRefRow;

export interface UserListFilters {
  role?: UserRow['role'];
  active?: boolean;
  /** `true` → leaders only, `false` → non-leaders only, omitted → both. */
  lider?: boolean;
  /** Only the planisci whose leader is this user (docs/29). */
  liderId?: string;
  cursor?: string;
  limit: number;
}

/** The leader a planista points at, with his current flags (docs/29 U10). */
export interface UserLiderMiniRow {
  id: string;
  login: string;
  name: string | null;
  /** `false` for a deactivated OR soft-deleted leader. */
  active: boolean;
  lider: boolean;
}

/**
 * Read/write surface for the User table. Repositories own all Prisma access
 * per api-agent guidelines — services and controllers must not call
 * `prisma.user.*` directly.
 */
@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Auth-flow lookups (used by AuthService) ──────────────

  async findByLogin(login: string): Promise<UserRow | null> {
    const row = await this.prisma.user.findFirst({
      where: { login },
    });
    return (row as UserRow | null) ?? null;
  }

  async findById(id: string): Promise<UserRow | null> {
    const row = await this.prisma.user.findFirst({
      where: { id },
    });
    return (row as UserRow | null) ?? null;
  }

  /** Including soft-deleted — admin-only flow (restore, audit). */
  async findByIdIncludingDeleted(id: string): Promise<UserRow | null> {
    const row = await this.prisma.user.findFirst({
      where: { id },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserFindFirstArgs);
    return (row as UserRow | null) ?? null;
  }

  async findByEmail(email: string): Promise<UserRow | null> {
    const row = await this.prisma.user.findFirst({ where: { email } });
    return (row as UserRow | null) ?? null;
  }

  /**
   * Google SSO match key (docs/24 decision #10). The FIRST sign-in matches on
   * e-mail and stores the `sub`; every later one comes through here, because a
   * Workspace e-mail can be renamed and `sub` cannot.
   */
  async findByGoogleSub(googleSub: string): Promise<UserRow | null> {
    const row = await this.prisma.user.findFirst({ where: { googleSub } });
    return (row as UserRow | null) ?? null;
  }

  /**
   * `UserDto.carrierId` (docs/25 §3 B6, decision Q2): the live Carrier row
   * owned by this user, or null. One lookup on the UNIQUE `Carrier.userId`
   * index — the same predicate `CarrierOwnershipGuard` uses, so the id the web
   * gets is exactly the one the guard will accept.
   *
   * A separate query on purpose, called only for a `przewoznik` and only where
   * a `UserDto` is built (`/auth/me`, the auth responses). Nesting
   * `carrierProfile` into `findById` would cost every request of every user a
   * second round-trip: Prisma 5 without the `relationJoins` preview resolves a
   * relation select with its own SELECT, and `findById` backs
   * `JwtAccessStrategy`.
   */
  async findOwnCarrierId(userId: string): Promise<string | null> {
    const row = await this.prisma.client.carrier.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /**
   * `Carrier.pendingFields` of the live carrier owned by this user, or `null`
   * when he has none — read before an e-mail change of a przewoźnik, whose
   * `email` mark lives on the carrier row (docs/36 §3.1 p. 11).
   */
  async findOwnCarrierPendingFields(userId: string): Promise<string[] | null> {
    const row = await this.prisma.tx.carrier.findFirst({
      where: { userId, deletedAt: null },
      select: { pendingFields: true },
    });
    return row ? row.pendingFields : null;
  }

  async incrementFailedAttempts(id: string): Promise<number> {
    const updated = await this.prisma.user.update({
      where: { id },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });
    return updated.failedAttempts;
  }

  async resetFailedAttempts(id: string): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { failedAttempts: 0, lockedUntil: null },
    });
  }

  async lockUntil(id: string, until: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { lockedUntil: until },
    });
  }

  async updateLastLogin(id: string, at: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { lastLoginAt: at },
    });
  }

  // ── Admin CRUD (Wave 3) ──────────────────────────────────

  async list(filters: UserListFilters): Promise<UserRow[]> {
    const where: Record<string, unknown> = {};
    if (filters.role) where.role = filters.role;
    if (typeof filters.active === 'boolean') where.active = filters.active;
    if (typeof filters.lider === 'boolean') where.lider = filters.lider;
    if (filters.liderId) where.liderId = filters.liderId;
    const rows = await this.prisma.user.findMany({
      where,
      take: filters.limit + 1,
      orderBy: { createdAt: 'desc' },
      ...(filters.cursor
        ? { skip: 1, cursor: { id: filters.cursor } }
        : {}),
    });
    return rows as unknown as UserRow[];
  }

  async create(data: {
    login: string;
    email: string;
    name: string | null;
    role: UserRow['role'];
    passwordHash: string;
    /** The planista's leader; the caller has validated it (docs/29 U9). */
    liderId?: string | null;
    active?: boolean;
    /** Leader flag; the caller has validated it against `role`. Default `false`. */
    lider?: boolean;
    mustChangePassword?: boolean;
    passwordChangedAt?: Date | null;
  }): Promise<UserRow> {
    const row = await this.prisma.user.create({
      data: {
        login: data.login,
        email: data.email,
        name: data.name,
        role: data.role,
        passwordHash: data.passwordHash,
        liderId: data.liderId ?? null,
        active: data.active ?? true,
        lider: data.lider ?? false,
        mustChangePassword: data.mustChangePassword ?? false,
        passwordChangedAt: data.passwordChangedAt ?? null,
      },
    });
    return row as unknown as UserRow;
  }

  /**
   * `email` cannot be nulled — the column is NOT NULL post-phase3_blocks. The
   * Partial<> typing reflects that: omit means "do not touch", `undefined` is
   * fine, but the value type is non-nullable. `passwordHash` IS nullable in the
   * database, but no caller has a reason to clear one, so it stays non-nullable
   * here as well.
   */
  async update(id: string, data: UserUpdateData): Promise<UserRow> {
    const row = await this.prisma.user.update({
      where: { id },
      data: toPrismaUserUpdate(data),
    });
    return row as unknown as UserRow;
  }

  /**
   * {@link update} that also deletes every Web Push subscription of the user,
   * atomically (docs/35 decision 31) — for the writes that switch an account
   * off (`active: false`): an inactive user never keeps a browser credential.
   *
   * One `UPDATE` with a nested relation `deleteMany`: Prisma runs the two in
   * one transaction, no `$transaction` needed.
   */
  async updateAndDropPushSubscriptions(id: string, data: UserUpdateData): Promise<UserRow> {
    const row = await this.prisma.user.update({
      where: { id },
      data: { ...toPrismaUserUpdate(data), pushSubscriptions: { deleteMany: {} } },
    });
    return row as unknown as UserRow;
  }

  /**
   * The team whose planiści roster the user is in (`team_members`,
   * kind=planista — at most one, partial unique), or null (2026-11-12). Read
   * before a role change takes the account out of the planista role, so the
   * caller can record which team it left.
   */
  async findPlannerTeam(userId: string): Promise<UserPlannerTeamRow | null> {
    const row = await this.prisma.client.teamMember.findFirst({
      where: { userId, kind: 'planista' },
      select: { team: { select: { id: true, name: true } } },
    });
    return row ? { id: row.team.id, name: row.team.name } : null;
  }

  /**
   * The teams whose DISPATCHER roster the user is in (`team_members`,
   * kind=dyspozytor — several since T3, 2026-11-13), active or not, sorted by
   * name; `[]` when none. ONE query (`teams` filtered by an EXISTS on the
   * membership). Backs the dyspozytor scope (`JwtAccessStrategy` →
   * `AuthUser.teamIds`), `UserDto.teams` and the role-change removal. The
   * user's own `active` / `deletedAt` are not checked — the caller decides.
   */
  async findDispatcherTeams(userId: string): Promise<UserTeamRefRow[]> {
    return this.prisma.client.team.findMany({
      where: { members: { some: { userId, kind: 'dyspozytor' } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  /**
   * Soft-deletes the user and deletes their Web Push subscriptions in ONE
   * transaction (docs/35 decision 31 — the `ON DELETE CASCADE` of stage 4 only
   * fires on a physical delete, and users are never physically deleted).
   * The subscriptions go through the owner relation (nested `deleteMany`, see
   * {@link updateAndDropPushSubscriptions}); `tx.user.delete` keeps the
   * soft-delete rewrite (→ `update { deletedAt: now() }` on this same `tx`).
   */
  async softDelete(id: string): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: { pushSubscriptions: { deleteMany: {} } },
        select: { id: true },
      });
      // The soft-delete extension rewrites delete → update(deletedAt=now()).
      await tx.user.delete({ where: { id } });
    });
  }

  // ── Lookups ──────────────────────────────────────────────

  async listByRole(role: UserRow['role']): Promise<UserRow[]> {
    const rows = await this.prisma.user.findMany({
      where: { role, active: true },
      orderBy: { name: 'asc' },
    });
    return rows as unknown as UserRow[];
  }

  /**
   * Active planisci carrying the `lider` flag — the «Przełożony (lider)»
   * picker of the admin user form (docs/29 U9). Sorted like `listByRole`.
   */
  async listActiveLiderPlanisci(): Promise<UserRow[]> {
    const rows = await this.prisma.user.findMany({
      where: { role: 'planista', active: true, lider: true },
      orderBy: { name: 'asc' },
    });
    return rows as unknown as UserRow[];
  }

  /**
   * Leader minis for a batch of `liderId`s (the `liderUser` of `UserDto`).
   * Soft-deleted leaders are INCLUDED — a planista's link may still point at
   * one (a soft delete does not fire the FK's SET NULL) — and reported as
   * `active: false`, so the admin form can show the link as stale (U10).
   */
  async findLiderMinis(ids: readonly string[]): Promise<Map<string, UserLiderMiniRow>> {
    const out = new Map<string, UserLiderMiniRow>();
    if (ids.length === 0) return out;
    const rows = (await this.prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, login: true, name: true, active: true, lider: true, deletedAt: true },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserFindManyArgs)) as unknown as Array<
      Omit<UserLiderMiniRow, 'active'> & { active: boolean; deletedAt: Date | null }
    >;
    for (const r of rows) {
      out.set(r.id, {
        id: r.id,
        login: r.login,
        name: r.name,
        active: r.active && r.deletedAt === null,
        lider: r.lider,
      });
    }
    return out;
  }

  /**
   * Admin users-autocomplete (Phase 4.5). Free-text substring match across
   * `login` and `name`; soft-deleted rows are excluded by the soft-delete
   * extension. Includes inactive users so the admin can filter audit rows
   * tied to deactivated accounts.
   *
   * `q` is treated as case-insensitive (Postgres `ILIKE` via Prisma's
   * `mode: 'insensitive'`). The cap is enforced by the service.
   */
  async searchAdmin(filters: {
    q?: string;
    limit: number;
  }): Promise<UserRow[]> {
    const where: Record<string, unknown> = {};
    if (filters.q) {
      const q = filters.q;
      where.OR = [
        { login: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.user.findMany({
      where,
      orderBy: [{ active: 'desc' }, { login: 'asc' }],
      take: filters.limit,
    });
    return rows as unknown as UserRow[];
  }
}

/**
 * `UserUpdateData` → Prisma `data`: the columns as they are, plus the nested
 * delete of the memberships of the rosters the account leaves —
 * `dropPlannerTeamMembership` (kind=planista) and / or
 * `dropDispatcherTeamMemberships` (kind=dyspozytor, every team) — plus the
 * nested update of the carrier's `pendingFields` (`carrierPendingFields`).
 */
function toPrismaUserUpdate(data: UserUpdateData): Prisma.UserUncheckedUpdateInput {
  const {
    dropPlannerTeamMembership,
    dropDispatcherTeamMemberships,
    carrierPendingFields,
    ...columns
  } = data;
  const kinds: Array<'planista' | 'dyspozytor'> = [
    ...(dropPlannerTeamMembership ? (['planista'] as const) : []),
    ...(dropDispatcherTeamMemberships ? (['dyspozytor'] as const) : []),
  ];
  const [only] = kinds;
  return {
    ...columns,
    ...(kinds.length > 0
      ? {
          teamMemberships: {
            deleteMany: kinds.length === 1 && only ? { kind: only } : { kind: { in: kinds } },
          },
        }
      : {}),
    ...(carrierPendingFields !== undefined
      ? { carrierProfile: { update: { pendingFields: carrierPendingFields } } }
      : {}),
  };
}
