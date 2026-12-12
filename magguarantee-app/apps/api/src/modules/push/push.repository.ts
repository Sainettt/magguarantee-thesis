import { Injectable } from '@nestjs/common';

import type { Role } from '@magguarantee/shared';

import type { PermissionSubject } from '../../common/authz/effective-permissions';
import { PrismaService } from '../prisma/prisma.service';
import { PUSH_MAX_SUBSCRIPTIONS_PER_USER } from './push.constants';
import type { PushDelegationView } from './push-message';

/** A subscription as the API returns it — never the endpoint, never the keys. */
export interface PushSubscriptionRow {
  id: string;
  locale: string;
  createdAt: Date;
  lastSeenAt: Date;
  lastSuccessAt: Date | null;
}

/** What one delivery needs. Read right before sending; never put into a job. */
export interface PushDeliveryRow {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** A subscription of a possible recipient, with what decides their effective rights. */
export interface PushRecipientRow {
  id: string;
  locale: string;
  user: PermissionSubject;
}

/** The fan-out's fresh read of a wyjazd. */
export interface PushDelegationRow extends PushDelegationView {
  status: string;
}

export interface UpsertPushSubscriptionInput {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  locale: string;
  userAgent: string | null;
  now: Date;
}

const SUBSCRIPTION_SELECT = {
  id: true,
  locale: true,
  createdAt: true,
  lastSeenAt: true,
  lastSuccessAt: true,
} as const;

/** `{ count }` of a `deleteMany` that went through the soft-delete extension's override (typed `unknown` there). */
function deletedCount(res: unknown): number {
  if (res && typeof res === 'object' && 'count' in res) {
    const count = (res as { count: unknown }).count;
    if (typeof count === 'number') return count;
  }
  return 0;
}

/**
 * Every `push_subscriptions` access, plus the two narrow reads the fan-out
 * needs (the wyjazd, the recipients). Own repository on purpose: PushModule
 * must not import DelegationsModule (that one imports PushModule — a cycle).
 *
 * Root client throughout: no push route is `@Audit` (decision 36), and the
 * worker runs outside any request. The one multi-statement write opens its own
 * transaction.
 *
 * The eviction goes through the owner relation (`user.update` + nested
 * `deleteMany`). It was written that way while the soft-delete extension ran a
 * non-soft model's delete outside the interactive transaction (fixed
 * 2026-11-12, docs/12 §Soft-delete); a delegate `tx.pushSubscription
 * .deleteMany` is just as transactional now. A relation-only update does not
 * touch `User.updatedAt`.
 */
@Injectable()
export class PushRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── subscriptions (routes) ─────────────────────────────

  /**
   * Upsert by `endpoint` — the row belongs to the browser, its owner becomes
   * the caller (decision 17) — then the cap (decision 37): beyond
   * {@link PUSH_MAX_SUBSCRIPTIONS_PER_USER} rows of this user, the least
   * recently re-bound ones go. One transaction.
   */
  async upsertForUser(
    input: UpsertPushSubscriptionInput,
  ): Promise<{ row: PushSubscriptionRow; evicted: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const fields = {
        userId: input.userId,
        p256dh: input.p256dh,
        auth: input.auth,
        locale: input.locale,
        userAgent: input.userAgent,
        lastSeenAt: input.now,
      };
      const row = await tx.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        create: { endpoint: input.endpoint, ...fields },
        update: fields,
        select: SUBSCRIPTION_SELECT,
      });
      // Keep the newest (cap − 1) others; the row just bound is always kept.
      const overflow = await tx.pushSubscription.findMany({
        where: { userId: input.userId, id: { not: row.id } },
        orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        skip: PUSH_MAX_SUBSCRIPTIONS_PER_USER - 1,
        select: { id: true },
      });
      if (overflow.length > 0) {
        await tx.user.update({
          where: { id: input.userId },
          data: { pushSubscriptions: { deleteMany: { id: { in: overflow.map((r) => r.id) } } } },
          select: { id: true },
        });
      }
      return { row, evicted: overflow.length };
    });
  }

  /** Deletes the caller's row for `endpoint`; someone else's or a missing one is left alone. Returns the count. */
  async deleteOwn(userId: string, endpoint: string): Promise<number> {
    const res: unknown = await this.prisma.client.pushSubscription.deleteMany({
      where: { endpoint, userId },
    });
    return deletedCount(res);
  }

  /** Every subscription of one user (the test push). */
  async listForUser(userId: string): Promise<Array<{ id: string; locale: string }>> {
    return this.prisma.client.pushSubscription.findMany({
      where: { userId },
      select: { id: true, locale: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ── delivery (worker) ──────────────────────────────────

  async findForDelivery(id: string): Promise<PushDeliveryRow | null> {
    return this.prisma.client.pushSubscription.findUnique({
      where: { id },
      select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
    });
  }

  /** Physical delete of one row (gone at the push service). Missing row → 0, no error. */
  async deleteById(id: string): Promise<number> {
    const res: unknown = await this.prisma.client.pushSubscription.deleteMany({ where: { id } });
    return deletedCount(res);
  }

  /** Stamps `lastSuccessAt`. `updateMany`: the row may have been deleted meanwhile (sign-out). */
  async markDelivered(id: string, at: Date): Promise<void> {
    await this.prisma.client.pushSubscription.updateMany({
      where: { id },
      data: { lastSuccessAt: at },
    });
  }

  // ── fan-out reads ──────────────────────────────────────

  /**
   * Subscriptions of active, not deleted users of `roles` (decision 32). The
   * `deletedAt: null` is explicit: the soft-delete extension filters only the
   * top-level model, never a relation filter. The effective `push.subscribe`
   * is decided by the caller from the returned user fields.
   */
  async findRecipients(roles: readonly Role[]): Promise<PushRecipientRow[]> {
    return this.prisma.client.pushSubscription.findMany({
      where: { user: { role: { in: [...roles] }, active: true, deletedAt: null } },
      select: {
        id: true,
        locale: true,
        user: {
          select: { id: true, role: true, lider: true, extraPermissions: true, deniedPermissions: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * The wyjazd as the push shows it. `findFirst` on a soft-delete model: a
   * deleted wyjazd reads as `null`.
   */
  async findDelegation(id: string): Promise<PushDelegationRow | null> {
    const row = await this.prisma.client.delegation.findFirst({
      where: { id },
      select: {
        id: true,
        status: true,
        departureAt: true,
        vehicle: { select: { plateNumber: true, sideNumber: true } },
        carrier: { select: { user: { select: { name: true, login: true } } } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      departureAt: row.departureAt,
      vehicle: row.vehicle ?? null,
      carrier: row.carrier ? { name: row.carrier.user.name, login: row.carrier.user.login } : null,
    };
  }
}
