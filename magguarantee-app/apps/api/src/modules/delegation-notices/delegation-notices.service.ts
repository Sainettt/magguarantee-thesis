import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { describeError, maskEmail } from '../../common/ops-alert/redact';
import type { Env } from '../../config/env.schema';
import { MailService } from '../mail/mail.service';
import type { DelegationMailTrip } from '../mail/templates/_delegation-trip';
import type { DelegationAutoCancelledProps } from '../mail/templates/delegation-auto-cancelled';
import type { DelegationRestoredProps } from '../mail/templates/delegation-restored';
import { DelegationNoticesRepository } from './delegation-notices.repository';
import {
  formatNoticeDay,
  formatNoticeDeparture,
  groupNoticeRecipients,
  noticeListPath,
  noticeUserIds,
  type NoticeGroup,
  type NoticeRecipients,
  type NoticeTripRef,
} from './delegation-notices.rules';

/** One wyjazd of a notice — the recipient ids plus what the mail prints. */
export interface DelegationNoticeTrip extends NoticeTripRef {
  plateNumber: string;
  sideNumber: string | null;
  /** Carrier display name (internal copy). */
  carrierName: string;
  /** `Delegation.departureAt` — true UTC. */
  departureAt: Date;
  departureCountry: string;
  departurePostalCode: string;
  driverName: string | null;
}

/** A restored wyjazd — the trip plus the two stamps and its new planista. */
export interface RestoredDelegationNotice extends DelegationNoticeTrip {
  cancelledAt: Date | null;
  restoredAt: Date;
  /** Display name of `Delegation.plannerId` after the restore, `null` = none. */
  plannerName: string | null;
}

/** Outcome of one fan-out — for the caller's summary line. */
export interface NoticeFanOutStats {
  mailsSent: number;
  mailsFailed: number;
  /** Recipients skipped (no planista, missing / inactive / bad address). */
  recipientsSkipped: number;
}

/**
 * The docs/33 wyjazd notices (docs/22 §7.4): the auto-cancel digest of the
 * `delegation-stale-cancel` cron (§4.1) and the «Przywróć» notice (§4.2). Both
 * go to the carrier (login mailbox), its opiekun and the wyjazd's planista —
 * ONE mail per person per call, listing that person's wyjazdy
 * (`groupNoticeRecipients`). Every enqueue is isolated: a failure is an ERROR
 * line (masked address) and the next recipient is still mailed; a skipped
 * recipient is a WARN line with the reason. Nothing here throws on a single
 * recipient; only a failed mailbox read propagates (the caller decides).
 */
@Injectable()
export class DelegationNoticesService {
  private readonly logger = new Logger(DelegationNoticesService.name);

  constructor(
    private readonly repo: DelegationNoticesRepository,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** One digest per recipient of the wyjazdy cancelled by one cron run. */
  async sendAutoCancelled(
    trips: readonly DelegationNoticeTrip[],
    run: { cancelledAt: Date; graceWorkingDays: number },
  ): Promise<NoticeFanOutStats> {
    if (trips.length === 0) return { mailsSent: 0, mailsFailed: 0, recipientsSkipped: 0 };
    const recipients = await this._resolve(trips, 'auto-cancelled');
    const cancelledOn = formatNoticeDay(run.cancelledAt);
    return this._deliver(recipients, 'auto-cancelled', (group, listUrl) => {
      const props: DelegationAutoCancelledProps = {
        audience: group.audience,
        recipientName: group.mailbox.name,
        graceWorkingDays: run.graceWorkingDays,
        cancelledOn,
        trips: group.trips.map(toMailTrip),
        listUrl,
      };
      return this.mail.enqueueDelegationAutoCancelled(group.mailbox.email, props);
    });
  }

  /** The «Przywróć» notice — carrier, opiekun, planista of the restored wyjazd. */
  async sendRestored(
    trip: RestoredDelegationNotice,
    restoredById: string,
  ): Promise<NoticeFanOutStats> {
    const recipients = await this._resolve([trip], 'restored');
    return this._deliver(recipients, 'restored', (group, listUrl) => {
      const props: DelegationRestoredProps = {
        audience: group.audience,
        recipientName: group.mailbox.name,
        trip: toMailTrip(trip),
        cancelledOn: trip.cancelledAt ? formatNoticeDay(trip.cancelledAt) : null,
        restoredOn: formatNoticeDay(trip.restoredAt),
        plannerName: trip.plannerName,
        listUrl,
      };
      return this.mail.enqueueDelegationRestored(group.mailbox.email, props, {
        triggeredById: restoredById,
        target: { type: 'Delegation', key: trip.delegationId },
      });
    });
  }

  /**
   * Loads the carriers (login mailbox + opiekun), then the opiekun / planista
   * mailboxes; groups by recipient and logs every skip.
   */
  private async _resolve<T extends DelegationNoticeTrip>(
    trips: readonly T[],
    notice: string,
  ): Promise<NoticeRecipients<T>> {
    const carriers = await this.repo.findCarriers(trips.map((t) => t.carrierId));
    const users = await this.repo.findUserMailboxes(noticeUserIds(trips, carriers));
    const recipients = groupNoticeRecipients(trips, carriers, users);
    for (const s of recipients.skips) {
      this.logger.warn({
        msg: 'delegation notice: recipient skipped',
        notice,
        kind: s.kind,
        recipientId: s.recipientId,
        reason: s.reason,
        delegationIds: s.delegationIds,
      });
    }
    return recipients;
  }

  /** Enqueues one mail per group; each enqueue isolated. */
  private async _deliver<T extends DelegationNoticeTrip>(
    recipients: NoticeRecipients<T>,
    notice: string,
    enqueue: (group: NoticeGroup<T>, listUrl: string | null) => Promise<void>,
  ): Promise<NoticeFanOutStats> {
    const stats: NoticeFanOutStats = {
      mailsSent: 0,
      mailsFailed: 0,
      recipientsSkipped: recipients.skips.length,
    };
    for (const group of recipients.groups) {
      const path = noticeListPath(group.audience, group.mailbox.role);
      try {
        await enqueue(group, path === null ? null : this._appUrl(path));
        stats.mailsSent += 1;
      } catch (err) {
        stats.mailsFailed += 1;
        this.logger.error({
          msg: 'delegation notice: mail could not be dispatched',
          notice,
          audience: group.audience,
          userId: group.mailbox.userId,
          toMasked: maskEmail(group.mailbox.email),
          delegationIds: group.trips.map((t) => t.delegationId),
          ...describeError(err),
        });
      }
    }
    return stats;
  }

  private _appUrl(path: string): string {
    const appUrl = this.config.get('APP_URL', { infer: true });
    return `${appUrl.replace(/\/$/u, '')}${path}`;
  }
}

/** The pre-formatted wyjazd block of both templates. */
function toMailTrip(trip: DelegationNoticeTrip): DelegationMailTrip {
  return {
    plateNumber: trip.plateNumber,
    sideNumber: trip.sideNumber,
    departure: formatNoticeDeparture(trip.departureAt, trip.departureCountry, trip.departurePostalCode),
    driverName: trip.driverName,
    carrierName: trip.carrierName,
  };
}
