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
  // ── SSO / MAGSpace (docs/24) ───────────────────────────
  authProvider: 'local' | 'google';
  /**
   * `magspace` rows have their `role`/`active` owned by the employee directory;
   * `local` rows — every admin among them — are managed here and never touched
   * by the reconcile.
   */
  managedBy: 'local' | 'magspace';
  googleSub: string | null;
  /** MAGSpace `Employee.id` — a cuid, not a uuid. */
  magspaceEmployeeId: string | null;
  directorySyncedAt: Date | null;
  /**
   * Role granted by hand; when set the reconcile leaves the role alone.
   *
   * Narrowed to the assignable roles, which is not wishful typing: the
   * `user_role_override_not_privileged` CHECK constraint rejects `admin` and
   * `przewoznik` at the database level, so a row can never carry one.
   */
  roleOverride: Exclude<UserRow['role'], 'admin' | 'przewoznik'> | null;
  /**
   * Leader flag over `role` (docs/28). Never true outside `LIDER_ROLES` — CHECK
   * `user_lider_requires_lider_role`. Owned like `role`: synced from the
   * stanowisko mapping on `magspace` rows without `roleOverride`, set by an
   * admin otherwise. Not `liderId` (whose leader this user has).
   */
  lider: boolean;
  /**
   * Per-user permission overrides (docs/25 §3 B6), exactly as stored: text[]
   * with no DB check against the catalog, so a value may be unknown or no
   * longer fit the role — `common/authz/effective-permissions.ts` filters both
   * lists on every read. Written by an admin (`PATCH /users/:id`); the
   * directory only ever prunes them (`permission-overrides.ts`).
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
  /** docs/29 U9 — validated by `UsersService`; the directory never writes it. */
  liderId: string | null;
  active: boolean;
  passwordHash: string;
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  authProvider: UserRow['authProvider'];
  managedBy: UserRow['managedBy'];
  googleSub: string | null;
  magspaceEmployeeId: string | null;
  directorySyncedAt: Date | null;
  roleOverride: UserRow['roleOverride'];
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
   * Login-collision probe for the directory's login allocator. Counts
   * soft-deleted rows too: `login` is UNIQUE at the database level and that
   * index does not care about `deletedAt`, so a slug held by a deleted user is
   * genuinely unavailable.
   */
  async existsLogin(login: string): Promise<boolean> {
    const row = await this.prisma.user.findFirst({
      where: { login },
      select: { id: true },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserFindFirstArgs);
    return row !== null;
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

  // ── Directory-driven provisioning (docs/24) ──────────────

  /**
   * Creates an account from the employee directory on first Google sign-in.
   *
   * Separate from `create()` on purpose: that one exists for the admin form and
   * insists on a `passwordHash`, while a JIT-provisioned employee has none —
   * they authenticate through Google and may never set a password at all. It
   * also must NOT set `mustChangePassword`, which would bounce a perfectly
   * authenticated user into a change-password screen for a password that does
   * not exist.
   */
  async createFromDirectory(data: {
    login: string;
    email: string;
    name: string | null;
    role: UserRow['role'];
    magspaceEmployeeId: string;
    directorySyncedAt: Date;
    /**
     * Set on the JIT path (the person just proved their Google identity).
     * Omitted when an admin grants access ahead of the first sign-in — that
     * sign-in links it, matching on e-mail (docs/24 decision #10).
     */
    googleSub?: string | null;
    /**
     * Defaults to `google`, the JIT path. An admin grant passes `local`:
     * `google` means "has signed in with Google at least once", which is not
     * yet true; the first sign-in flips it (`DirectoryService.provisionOrSync`).
     */
    authProvider?: UserRow['authProvider'];
    /** Admin grant only — the role chosen by hand. Null on the JIT path. */
    roleOverride?: UserRow['roleOverride'];
    /**
     * Leader flag (docs/28): the stanowisko mapping's on the JIT path, the
     * admin's choice on a grant. Required so neither path can forget it.
     */
    lider: boolean;
  }): Promise<UserRow> {
    const row = await this.prisma.user.create({
      data: {
        login: data.login,
        email: data.email,
        name: data.name,
        role: data.role,
        lider: data.lider,
        passwordHash: null,
        active: true,
        authProvider: data.authProvider ?? 'google',
        managedBy: 'magspace',
        googleSub: data.googleSub ?? null,
        magspaceEmployeeId: data.magspaceEmployeeId,
        directorySyncedAt: data.directorySyncedAt,
        roleOverride: data.roleOverride ?? null,
      },
    });
    return row as unknown as UserRow;
  }

  /**
   * Every row holding this e-mail, soft-deleted ones included, compared
   * case-insensitively. Used by the admin grant (`POST /sso/access-grants`):
   * `email` is UNIQUE regardless of `deletedAt`, so a deleted holder blocks a
   * new account just as surely as a live one, and a mixed-case legacy row
   * must not end up with a lower-case twin.
   *
   * Returns the live row when there is one, otherwise the first deleted one.
   */
  async findByEmailIncludingDeleted(email: string): Promise<UserRow | null> {
    const rows = (await this.prisma.user.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      orderBy: { createdAt: 'asc' },
      [INCLUDE_SOFT_DELETED]: true,
    } as unknown as Prisma.UserFindManyArgs)) as unknown as UserRow[];
    return rows.find((r) => r.deletedAt === null) ?? rows[0] ?? null;
  }

  /**
   * Active, non-deleted accounts for a batch of addresses, matched
   * case-insensitively — the "has this refused person been let in since?"
   * probe behind `GET /sso/access-denials`. Soft-deleted rows are excluded by
   * the extension. The caller bounds the batch (one screen's worth).
   */
  async findActiveByEmails(emails: readonly string[]): Promise<UserRow[]> {
    if (emails.length === 0) return [];
    const rows = await this.prisma.user.findMany({
      where: {
        active: true,
        OR: emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })),
      },
    });
    return rows as unknown as UserRow[];
  }

  /**
   * Everyone the directory owns — the reconcile's working set. Soft-deleted
   * rows are excluded by the extension, which is right: a deleted account has
   * no access to revoke.
   */
  async listManagedByDirectory(): Promise<UserRow[]> {
    const rows = await this.prisma.user.findMany({
      where: { managedBy: 'magspace' },
      orderBy: { login: 'asc' },
    });
    return rows as unknown as UserRow[];
  }

  /**
   * Locally-managed staff accounts, for the reconcile's advisory report: a
   * `local` admin who has been terminated in MAGSpace is worth telling the
   * other admins about, but the job must never disable them by itself.
   */
  async listLocalStaff(): Promise<UserRow[]> {
    const rows = await this.prisma.user.findMany({
      where: { managedBy: 'local', active: true, role: { not: 'przewoznik' } },
      orderBy: { login: 'asc' },
    });
    return rows as unknown as UserRow[];
  }

  /**
   * `email` cannot be nulled — the column is NOT NULL post-phase3_blocks. The
   * Partial<> typing reflects that: omit means "do not touch", `undefined` is
   * fine, but the value type is non-nullable. `passwordHash` IS nullable in the
   * database, but no caller has a reason to clear one, so it stays non-nullable
   * here as well.
   *
   * The directory columns are writable through the same method — the reconcile
   * and the JIT provisioning both go through `UsersService`, which decides what
   * a `managedBy = magspace` row is allowed to change (docs/24 §A2).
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
