import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import { isStaleZgloszony } from '@magguarantee/shared';

import { runGuardedCron } from '../../common/ops-alert/guarded-cron';
import { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import { describeError } from '../../common/ops-alert/redact';
import type { Env } from '../../config/env.schema';
import { AuditWriter } from '../audit/audit.service';
import { LIVE_EVENT_BUS } from '../live/live.constants';
import type { LiveEventBus } from '../live/live-event-bus';
import {
  DelegationNoticesService,
  type DelegationNoticeTrip,
  type NoticeFanOutStats,
} from '../delegation-notices/delegation-notices.service';
import {
  DELEGATION_TIME_RULES_KEYS,
  parseDelegationTimeRulesConfig,
} from '../delegations/delegation-time-config';
import {
  DelegationStaleCancelRepository,
  type StaleCandidateRow,
} from './delegation-stale-cancel.repository';

/**
 * Cron: 06:55 Europe/Warsaw — BEFORE the guarantee watchdog (07:10), so the
 * watchdog sees this morning's cancels in the same morning (docs/33 §4.1).
 */
const STALE_CANCEL_CRON = '55 6 * * *';
const STALE_CANCEL_TIMEZONE = 'Europe/Warsaw';
export const STALE_CANCEL_JOB_NAME = 'delegation-stale-cancel';

/** Audit action of one auto-cancel — `system.` prefix (actor `system`). */
export const AUDIT_ACTION_CANCEL_STALE = 'system.cancelStaleDelegation';

/** The stale candidates of a run, split by what the cancel did. */
interface CancelOutcome {
  cancelled: StaleCandidateRow[];
  /** The conditional update matched nothing — a person or a run was first. */
  raced: number;
  /** The cancel transaction threw (logged per wyjazd). */
  failed: number;
}

const NO_MAIL: NoticeFanOutStats = { mailsSent: 0, mailsFailed: 0, recipientsSkipped: 0 };

/**
 * Daily auto-cancel of hanging `zgloszony` wyjazdy (docs/33 §4.1, decisions
 * 1, 2, 4, 13, 18, 19, 23).
 *
 * A wyjazd that is still `zgloszony` when business today is AFTER its planned
 * Warsaw day + `delegation_stale_grace_working_days` Polish working days
 * (AppConfig, default 1 — Friday → cancelled Tuesday morning; shared
 * `isStaleZgloszony`) becomes `anulowany` with `cancelReason = auto_stale`,
 * `cancelledById = NULL` (the system). `gotowy` is never touched (decision 2);
 * a restored wyjazd (`restoredAt`) never again (decision 13).
 *
 * Per wyjazd, ONE transaction: a conditional `updateMany` (still `zgloszony`,
 * never restored, not deleted) + the `system.cancelStaleDelegation` audit row.
 * Matching nothing means a carrier / admin / eksport changed it meanwhile — a
 * silent skip; a thrown error is logged and the run goes on (isolation). The
 * manual cancel has no other side effect (no Chat, no claim recalc — a
 * `zgloszony` wyjazd has no wniosek), so neither has this one.
 *
 * Then ONE mail per recipient listing that recipient's cancelled wyjazdy —
 * carrier login mailbox, the carrier's opiekun, the wyjazd's planista
 * (`DelegationNoticesService.sendAutoCancelled`; missing / inactive → skip).
 * The admin is not mailed (decision 26 — the `?cancelReason=auto_stale`
 * filter is his view).
 *
 * The guarantee watchdog needs no hook: its 07:10 run sees the vehicle without
 * an active wyjazd and reopens the episode itself (`_ensureEpisode` copies
 * the sent-flags of a same-anchor episode).
 *
 * No run lock: overlapping runs cannot double-cancel (conditional update) and
 * each mails only the wyjazdy IT cancelled, so nothing is sent twice.
 * Kill-switch `DELEGATION_STALE_CANCEL_ENABLED` (default ON).
 *
 * Live updates (docs/35 decision 8): a run that cancelled at least one wyjazd
 * publishes `delegation` once, after the cancel transactions committed.
 */
@Injectable()
export class DelegationStaleCancelService {
  private readonly logger = new Logger(DelegationStaleCancelService.name);

  constructor(
    private readonly repo: DelegationStaleCancelRepository,
    private readonly audit: AuditWriter,
    private readonly notices: DelegationNoticesService,
    private readonly config: ConfigService<Env, true>,
    private readonly alerts: OpsAlertService,
    @Inject(LIVE_EVENT_BUS) private readonly live: LiveEventBus,
  ) {}

  /** Cron entry point — body guarded by `runGuardedCron` (never rejects). */
  @Cron(STALE_CANCEL_CRON, { name: STALE_CANCEL_JOB_NAME, timeZone: STALE_CANCEL_TIMEZONE })
  async runDaily(now: Date = new Date()): Promise<void> {
    await runGuardedCron(
      { job: STALE_CANCEL_JOB_NAME, logger: this.logger, alerts: this.alerts },
      () => this._runDaily(now),
    );
  }

  private async _runDaily(now: Date): Promise<void> {
    if (!this.config.get('DELEGATION_STALE_CANCEL_ENABLED', { infer: true })) {
      this.logger.log({ msg: 'delegation stale cancel disabled, skipping' });
      return;
    }
    const startedAt = Date.now();
    const graceWorkingDays = await this._graceWorkingDays();
    const candidates = await this.repo.findCandidates(now);
    const stale = candidates.filter((c) => isStaleZgloszony(c.departureAt, now, graceWorkingDays));
    const outcome = await this._cancelAll(stale, now, graceWorkingDays);
    // Every cancel committed in its own transaction above — boards may re-read.
    if (outcome.cancelled.length > 0) this.live.publish({ topics: ['delegation'] });
    const mail = await this._notify(outcome.cancelled, now, graceWorkingDays);

    this.logger.log({
      msg: 'delegation stale cancel run complete',
      graceWorkingDays,
      candidates: candidates.length,
      stale: stale.length,
      cancelled: outcome.cancelled.length,
      raced: outcome.raced,
      failed: outcome.failed,
      mailsSent: mail.mailsSent,
      mailsFailed: mail.mailsFailed,
      recipientsSkipped: mail.recipientsSkipped,
      durationMs: Date.now() - startedAt,
    });
    if (outcome.failed > 0 || mail.mailsFailed > 0) {
      await this.alerts.send({
        key: `cron-partial:${STALE_CANCEL_JOB_NAME}`,
        severity: 'warning',
        title: 'Delegation stale cancel finished with errors',
        fields: {
          job: STALE_CANCEL_JOB_NAME,
          cancelled: outcome.cancelled.length,
          failed: outcome.failed,
          mailsFailed: mail.mailsFailed,
        },
      });
    }
  }

  /**
   * AppConfig `delegation_stale_grace_working_days` with the shared default
   * for a missing or unusable row (the reader of `DelegationsService`); an
   * unusable value is a WARN, never a crash of the run.
   */
  private async _graceWorkingDays(): Promise<number> {
    const values = await this.repo.findAppConfigValues(DELEGATION_TIME_RULES_KEYS);
    const { config, invalidKeys } = parseDelegationTimeRulesConfig(values);
    if (invalidKeys.length > 0) {
      this.logger.warn({
        msg: 'delegation time-rules AppConfig value is not a non-negative integer — default used',
        keys: invalidKeys,
      });
    }
    return config.staleGraceWorkingDays;
  }

  /** Cancels each stale wyjazd in its own transaction; failures isolated. */
  private async _cancelAll(
    stale: readonly StaleCandidateRow[],
    now: Date,
    graceWorkingDays: number,
  ): Promise<CancelOutcome> {
    const outcome: CancelOutcome = { cancelled: [], raced: 0, failed: 0 };
    for (const row of stale) {
      try {
        if (await this._cancelOne(row, now, graceWorkingDays)) outcome.cancelled.push(row);
        else outcome.raced += 1;
      } catch (err) {
        outcome.failed += 1;
        this.logger.error({
          msg: 'delegation stale cancel: wyjazd could not be cancelled, continuing with the rest',
          delegationId: row.id,
          vehicleId: row.vehicleId,
          ...describeError(err),
        });
      }
    }
    return outcome;
  }

  /**
   * The conditional cancel + its audit row, in one transaction. `false` —
   * the wyjazd changed meanwhile (nothing written, no audit row).
   */
  private async _cancelOne(
    row: StaleCandidateRow,
    now: Date,
    graceWorkingDays: number,
  ): Promise<boolean> {
    return this.repo.inTransaction(async () => {
      if (!(await this.repo.cancelIfStillZgloszony(row.id, now))) return false;
      await this.audit.log({
        action: AUDIT_ACTION_CANCEL_STALE,
        targetType: 'Delegation',
        targetKey: row.id,
        before: { status: 'zgloszony' },
        after: { status: 'anulowany', cancelReason: 'auto_stale', cancelledAt: now.toISOString() },
        metadata: {
          vehicleId: row.vehicleId,
          carrierId: row.carrierId,
          departureAt: row.departureAt.toISOString(),
          graceWorkingDays,
        },
        actor: 'system',
      });
      return true;
    });
  }

  /**
   * The digests of this run's cancels. A failed recipient read (the only
   * thing that throws out of the notices service) is an ERROR + counted, not
   * a crash — the cancels are already committed.
   */
  private async _notify(
    cancelled: readonly StaleCandidateRow[],
    now: Date,
    graceWorkingDays: number,
  ): Promise<NoticeFanOutStats> {
    if (cancelled.length === 0) return NO_MAIL;
    try {
      return await this.notices.sendAutoCancelled(cancelled.map(toNoticeTrip), {
        cancelledAt: now,
        graceWorkingDays,
      });
    } catch (err) {
      this.logger.error({
        msg: 'delegation stale cancel: notices could not be prepared — wyjazdy stay cancelled, no mail',
        delegationIds: cancelled.map((c) => c.id),
        ...describeError(err),
      });
      return { ...NO_MAIL, mailsFailed: 1 };
    }
  }
}

function toNoticeTrip(row: StaleCandidateRow): DelegationNoticeTrip {
  return {
    delegationId: row.id,
    carrierId: row.carrierId,
    plannerId: row.plannerId,
    plateNumber: row.plateNumber,
    sideNumber: row.sideNumber,
    carrierName: row.carrierName,
    departureAt: row.departureAt,
    departureCountry: row.departureCountry,
    departurePostalCode: row.departurePostalCode,
    driverName: row.driverNameSnapshot,
  };
}
