import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import { guaranteeDaysOf } from '@magguarantee/shared';

import { runGuardedCron } from '../../common/ops-alert/guarded-cron';
import { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import { describeError, maskEmail } from '../../common/ops-alert/redact';
import type { Env } from '../../config/env.schema';
import { KmCalcService } from '../km-calc/km-calc.service';
import { KontrolaConfigService } from '../kontrola-config/kontrola-config.service';
import { MailService } from '../mail/mail.service';
import type { LowKmPlanistaDigestProps } from '../mail/templates/low-km-planista-digest';
import {
  LowKmAlertRepository,
  type LowKmCandidateRow,
  type PlanistaMailbox,
} from './low-km-alert.repository';
import {
  groupByPlanista,
  isoWeeksOfDates,
  lowKmWindow,
  selectLowKmDays,
  type LowKmWindow,
  type PlanistaDigestGroup,
} from './low-km-alert.rules';

/**
 * Cron: 13:00 Europe/Warsaw — after the weryfikator has filled yesterday's
 * board, well clear of the 07:00–07:30 crons (docs/31 §3 п. 12).
 */
const LOW_KM_ALERT_CRON = '0 13 * * *';
const LOW_KM_ALERT_TIMEZONE = 'Europe/Warsaw';
export const LOW_KM_ALERT_JOB_NAME = 'low-km-alert';

/** The digest's CTA — the planista's km board (where «Wyjaśnij» lives). */
export const PLANISTA_KM_BOARD_PATH = '/planista/moje-pojazdy';

/** Role a recipient must hold (the CTA route is the planista panel). */
const PLANISTA_ROLE = 'planista';

/** Why a planista with days gets no mail (logged, never thrown). */
type SkipReason = 'deleted_or_missing' | 'inactive' | 'not_planista' | 'implausible_email';

/** The deliverability verdict of one planista. */
type Recipient =
  | { ok: true; mailbox: PlanistaMailbox }
  | { ok: false; reason: SkipReason; mailbox: PlanistaMailbox | undefined };

interface FanOutStats {
  mailsSent: number;
  skippedNoEmail: number;
  batchesFailed: number;
}

/**
 * Daily «dni poniżej progu» digest to planiści (docs/31 §3 п. 10–12, §5.4;
 * docs/16 «Low-km alert»).
 *
 * At 13:00 it takes the last 7 Warsaw days ending yesterday, finds every
 * `vehicle_daily_km` row the km board shows as «poniżej progu» WITHOUT an
 * explanation (`drove`, `km < km_low_threshold`, a guarantee day — the board's
 * own inputs and shared functions, see `low-km-alert.rules.ts`), groups them
 * by the vehicle's CURRENT planista and mails each planista ONE digest. A
 * vehicle without a planista, or a planista without a deliverable mailbox, is
 * skipped with a WARN; nothing is blocked (§3 п. 11). No lider CC.
 *
 * STATELESS: no stored dedup — a day is mailed every day until someone
 * explains it (by design). The once-a-day guarantee is the schedule plus the
 * run's advisory lock (`LowKmAlertRepository.withRunLock`): two runs never
 * overlap. Runs on the ROOT prisma client; no `AuditLog` rows.
 *
 * TODO(scale): the lock stops OVERLAPPING runs only. With N replicas a tick
 * that fires after another replica's run has finished would mail again —
 * before scaling out, key a Redis SET NX on the Warsaw date (like the
 * siblings' TODOs).
 */
@Injectable()
export class LowKmAlertService {
  private readonly logger = new Logger(LowKmAlertService.name);

  constructor(
    private readonly repo: LowKmAlertRepository,
    private readonly kmCalc: KmCalcService,
    private readonly kontrolaConfig: KontrolaConfigService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
    private readonly alerts: OpsAlertService,
  ) {}

  /** Cron entry point — body guarded by `runGuardedCron` (never rejects). */
  @Cron(LOW_KM_ALERT_CRON, { name: LOW_KM_ALERT_JOB_NAME, timeZone: LOW_KM_ALERT_TIMEZONE })
  async runDaily(now: Date = new Date()): Promise<void> {
    await runGuardedCron(
      { job: LOW_KM_ALERT_JOB_NAME, logger: this.logger, alerts: this.alerts },
      () => this._runDaily(now),
    );
  }

  private async _runDaily(now: Date): Promise<void> {
    if (!this.config.get('LOW_KM_ALERT_ENABLED', { infer: true })) {
      this.logger.log({ msg: 'low km alert disabled, skipping' });
      return;
    }
    const ran = await this.repo.withRunLock(() => this._run(now));
    if (!ran) {
      this.logger.warn({ msg: 'low km alert: another run holds the lock, skipping', job: LOW_KM_ALERT_JOB_NAME });
    }
  }

  private async _run(now: Date): Promise<void> {
    const startedAt = Date.now();
    const window = lowKmWindow(now);
    const { days, threshold } = await this._selectDays(window);
    const { groups, vehiclesWithoutPlanista } = groupByPlanista(days);
    if (vehiclesWithoutPlanista.length > 0) {
      this.logger.warn({
        msg: 'low km alert: vehicles without a planista — their days are not mailed',
        vehicleIds: vehiclesWithoutPlanista,
      });
    }
    const stats = await this._fanOut(groups, threshold);

    this.logger.log({
      msg: 'low km alert run complete',
      windowFrom: window.dates[0],
      windowTo: window.dates[window.dates.length - 1],
      threshold,
      planisci: groups.length,
      rows: days.length,
      mailsSent: stats.mailsSent,
      skippedNoPlanista: vehiclesWithoutPlanista.length,
      skippedNoEmail: stats.skippedNoEmail,
      batchesFailed: stats.batchesFailed,
      durationMs: Date.now() - startedAt,
    });
    if (stats.batchesFailed > 0) {
      // No stamps to restore — tomorrow's run mails the same days again —
      // but today's digests for these planiści did not go out.
      await this.alerts.send({
        key: `cron-partial:${LOW_KM_ALERT_JOB_NAME}`,
        severity: 'warning',
        title: 'Low-km alert finished with undispatched digests',
        fields: { job: LOW_KM_ALERT_JOB_NAME, planisci: groups.length, batchesFailed: stats.batchesFailed },
      });
    }
  }

  /**
   * The window's unexplained low-km days. The threshold and the week limits
   * come from the same providers the km board reads (`KontrolaConfigService`,
   * `KmCalcService.resolveWeekLimits`); the decision is the shared
   * `isLowKmDay` (`selectLowKmDays`).
   */
  private async _selectDays(
    window: LowKmWindow,
  ): Promise<{ days: LowKmCandidateRow[]; threshold: number }> {
    const [{ kmLowThreshold: threshold }, { limits, fallback }] = await Promise.all([
      this.kontrolaConfig.getThresholds(),
      this.kmCalc.resolveWeekLimits(isoWeeksOfDates(window.dates)),
    ]);
    const guaranteeDays = guaranteeDaysOf(window.dates, limits, fallback);
    const candidates = await this.repo.findCandidateDays(window, threshold);
    return { days: selectLowKmDays(candidates, guaranteeDays, threshold), threshold };
  }

  /**
   * One digest per deliverable planista. Each enqueue is isolated: a failure
   * is an ERROR line and the run goes on with the next planista.
   */
  private async _fanOut(groups: PlanistaDigestGroup[], threshold: number): Promise<FanOutStats> {
    const stats: FanOutStats = { mailsSent: 0, skippedNoEmail: 0, batchesFailed: 0 };
    if (groups.length === 0) return stats;

    const mailboxes = await this.repo.findPlanistaMailboxes(groups.map((g) => g.plannerId));
    const boardUrl = this._appUrl(PLANISTA_KM_BOARD_PATH);

    for (const group of groups) {
      const recipient = toRecipient(mailboxes.get(group.plannerId));
      if (!recipient.ok) {
        stats.skippedNoEmail += 1;
        this.logger.warn({
          msg: 'low km alert: planista has no deliverable mailbox — digest skipped',
          reason: recipient.reason,
          plannerId: group.plannerId,
          toMasked: recipient.mailbox ? maskEmail(recipient.mailbox.email) : null,
          days: group.days,
        });
        continue;
      }
      const { mailbox } = recipient;
      if (await this._enqueue(mailbox, this._props(mailbox, group, threshold, boardUrl), group)) {
        stats.mailsSent += 1;
      } else {
        stats.batchesFailed += 1;
      }
    }
    return stats;
  }

  /** Enqueues one digest; `false` (after an ERROR line) when it could not be dispatched. */
  private async _enqueue(
    mailbox: PlanistaMailbox,
    props: LowKmPlanistaDigestProps,
    group: PlanistaDigestGroup,
  ): Promise<boolean> {
    try {
      await this.mail.enqueueLowKmPlanistaDigest(mailbox.email, props);
      return true;
    } catch (err) {
      this.logger.error({
        msg: 'low km alert: digest could not be dispatched — retried by the next run',
        plannerId: group.plannerId,
        toMasked: maskEmail(mailbox.email),
        vehicles: group.vehicles.length,
        days: group.days,
        ...describeError(err),
      });
      return false;
    }
  }

  private _props(
    mailbox: PlanistaMailbox,
    group: PlanistaDigestGroup,
    threshold: number,
    boardUrl: string,
  ): LowKmPlanistaDigestProps {
    return { planistaName: mailbox.name, thresholdKm: threshold, vehicles: group.vehicles, boardUrl };
  }

  private _appUrl(path: string): string {
    const appUrl = this.config.get('APP_URL', { infer: true });
    return `${appUrl.replace(/\/$/u, '')}${path}`;
  }
}

/**
 * A planista can be mailed when present (not soft-deleted), active, role
 * planista and with a plausible address — the checks of the other digests.
 */
function toRecipient(mailbox: PlanistaMailbox | undefined): Recipient {
  if (!mailbox) return { ok: false, reason: 'deleted_or_missing', mailbox };
  if (!mailbox.active) return { ok: false, reason: 'inactive', mailbox };
  if (mailbox.role !== PLANISTA_ROLE) return { ok: false, reason: 'not_planista', mailbox };
  if (!isPlausibleEmail(mailbox.email)) return { ok: false, reason: 'implausible_email', mailbox };
  return { ok: true, mailbox };
}

/** Cheap shape check of a stored mailbox (same as the other digests). */
function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email);
}
