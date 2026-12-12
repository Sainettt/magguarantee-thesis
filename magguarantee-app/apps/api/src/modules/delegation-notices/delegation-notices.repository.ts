import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import type { NoticeCarrier, NoticeMailbox } from './delegation-notices.rules';

/**
 * Mailbox reads of the docs/33 wyjazd notices. Runs on the ROOT client
 * (`this.prisma.client`): the notices are sent after the cancel / restore and
 * only read user data that the triggering transaction does not touch.
 * Deliverability (active, role, address) is decided by the rules, so every
 * skipped recipient can be logged with its reason; a soft-deleted user or
 * carrier is simply absent from the map.
 */
@Injectable()
export class DelegationNoticesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The given carriers, keyed by `Carrier.id`: the login mailbox
   * (`Carrier.user`; `null` when that user is soft-deleted) and the opiekun.
   * A soft-deleted carrier (the extension filters the top-level read) is left
   * out.
   */
  async findCarriers(carrierIds: readonly string[]): Promise<Map<string, NoticeCarrier>> {
    if (carrierIds.length === 0) return new Map();
    const rows = await this.prisma.client.carrier.findMany({
      where: { id: { in: [...new Set(carrierIds)] }, deletedAt: null },
      select: {
        id: true,
        opiekunId: true,
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            login: true,
            role: true,
            active: true,
            deletedAt: true,
          },
        },
      },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        {
          opiekunId: r.opiekunId,
          mailbox:
            r.user.deletedAt !== null
              ? null
              : {
                  userId: r.user.id,
                  email: r.user.email,
                  name: r.user.name ?? r.user.login,
                  role: r.user.role,
                  active: r.user.active,
                },
        },
      ]),
    );
  }

  /** Personal mailboxes of the given users (not soft-deleted), keyed by `User.id`. */
  async findUserMailboxes(userIds: readonly string[]): Promise<Map<string, NoticeMailbox>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.client.user.findMany({
      where: { id: { in: [...new Set(userIds)] }, deletedAt: null },
      select: { id: true, email: true, name: true, login: true, role: true, active: true },
    });
    return new Map(
      rows.map((u) => [
        u.id,
        { userId: u.id, email: u.email, name: u.name ?? u.login, role: u.role, active: u.active },
      ]),
    );
  }
}
