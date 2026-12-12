import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import {
  bucketForAnchor,
  startOfBusinessDayUtc,
  startOfBusinessTodayUtc,
} from '@magguarantee/shared';

import { runGuardedCron } from '../../common/ops-alert/guarded-cron';
import { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import { describeError, maskEmail } from '../../common/ops-alert/redact';
import type { Env } from '../../config/env.schema';
import { MailService } from '../mail/mail.service';
import type { VerificationDigestRow } from '../mail/templates/verification-digest';
import {
  VerificationSlaRepository,
  type SlaDigestCandidateRow,
} from './verification-sla.repository';

/** Cron expression: every day at 07:00 Europe/Warsaw (docs/21 §5). */
const DIGEST_CRON = '0 7 * * *';
const DIGEST_TIMEZONE = 'Europe/Warsaw';
const DIGEST_JOB_NAME = 'verification-sla-digest';

/**
 * Daily verification-SLA digest — the system's first scheduled job
 * (docs/21-pracownik-verification-sla.md §5).
 *
 * Once a day it scans every claim on the SLA clock — `NA_WERYFIKACJI` and,
 * since the 2026-10-22 decision, `REKLAMACJA` (`SLA_CLOCK_STATUSES`, docs/21
 * §1) — buckets each via the shared `bucketForAnchor` Polish-working-day
 * helper, and — if any are overdue or due-soon — sends ONE digest email to
 * every ACTIVE pracownik. Reklamacja rows share the same lists and carry a
 * per-row marker (`status` on each row).
 *
 * STATELESS by design: no "already notified" flag, no DB write. An empty
 * at-risk set sends nothing (no "all clear" mail).
 *
 * TODO(scale): this assumes a SINGLE API instance. On horizontal scale,
 * `@Cron` fires once PER instance, so N replicas would send N digests. Before
 * scaling out, gate the body behind a Redis lock (`RedisService` already
 * exists — SET NX with a short TTL keyed on the Warsaw date). Not implemented
 * now per the spec.
 */
@Injectable()
export class VerificationSlaService {
  private readonly logger = new Logger(VerificationSlaService.name);

  constructor(
    private readonly repo: VerificationSlaRepository,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
    private readonly alerts: OpsAlertService,
  ) {}

  /**
   * Cron entry point. The body runs inside `runGuardedCron`: an exception
   * becomes one structured ERROR line (job, duration, error) + an ops alert
   * instead of an unstructured `@nestjs/schedule` log, and never rejects.
   */
  @Cron(DIGEST_CRON, {
    name: DIGEST_JOB_NAME,
    timeZone: DIGEST_TIMEZONE,
  })
  async runDailyDigest(now: Date = new Date()): Promise<void> {
    await runGuardedCron(
      { job: DIGEST_JOB_NAME, logger: this.logger, alerts: this.alerts },
      () => this._runDailyDigest(now),
    );
  }

  private async _runDailyDigest(now: Date): Promise<void> {
    const candidates = await this.repo.findOnSlaClock();
    const { overdue, dueSoon } = this._bucket(candidates, now);

    if (overdue.length === 0 && dueSoon.length === 0) {
      // Empty → send nothing (no "all clear" mail). Stateless, no DB write.
      this.logger.log({ msg: 'verification digest: nothing at risk, skipping' });
      return;
    }

    const recipients = await this.repo.findActivePracownikRecipients();
    if (recipients.length === 0) {
      this.logger.warn({
        msg: 'verification digest: at-risk claims but no active pracownik',
        overdueCount: overdue.length,
        dueSoonCount: dueSoon.length,
      });
      return;
    }

    await this._dispatch(recipients, overdue, dueSoon);
  }

  /**
   * Buckets candidates into overdue / dueSoon digest rows via the shared
   * Polish-working-day helper; `onTrack` is dropped. Each bucket is sorted by
   * `workingDaysLeft` ascending (most urgent / most overdue first) so the
   * email lists the most pressing claims at the top. `status` is carried so the
   * template can mark reklamacja rows.
   *
   * The engine sees Europe/Warsaw calendar days, not raw instants (docs/21 §1,
   * "по датам, Europe/Warsaw"; UWAGI #32): `now` is reduced once per call
   * (`startOfBusinessTodayUtc`), each `anchorDate` per row
   * (`startOfBusinessDayUtc` — it is a true instant, not a wall-clock label).
   */
  private _bucket(
    candidates: SlaDigestCandidateRow[],
    now: Date,
  ): { overdue: VerificationDigestRow[]; dueSoon: VerificationDigestRow[] } {
    const overdue: VerificationDigestRow[] = [];
    const dueSoon: VerificationDigestRow[] = [];

    // UWAGI #32. The engine (polish-calendar) counts in PROCESS-LOCAL
    // calendar dates (`getFullYear/getMonth/getDate`), while `anchorDate`
    // (`statusChangedAt ?? createdAt`) and `now` are TRUE UTC instants. Fed
    // raw in the UTC api container, a claim entering the clock at 00:00–00:59
    // CET / 00:00–01:59 CEST (23:xx Z the day before) was anchored to the
    // previous Warsaw day, so its deadline came out one working day early, and
    // a run just after Warsaw midnight counted "today" as yesterday. Both are
    // reduced to their Warsaw day encoded as UTC midnight: that reads back as
    // the same calendar day under local getters in UTC and in any zone east of
    // it (Warsaw included); a value already at UTC midnight maps to itself, so
    // in the UTC container such inputs behave exactly as before. Only `bucket`
    // and `workingDaysLeft` are read — the engine's local-midnight `deadline`
    // is not — so no output re-encoding is needed (unlike UWAGI #31).
    const today = startOfBusinessTodayUtc(now);

    for (const c of candidates) {
      const { bucket, workingDaysLeft } = bucketForAnchor(
        startOfBusinessDayUtc(c.anchorDate),
        today,
      );
      if (bucket === 'onTrack') continue;
      const row: VerificationDigestRow = {
        nrZgl: c.nrZgl,
        status: c.status,
        carrierName: c.carrierName ?? '—',
        vehiclePlate: c.vehiclePlate ?? '—',
        vehicleSideNumber: c.vehicleSideNumber,
        workingDaysLeft,
      };
      (bucket === 'overdue' ? overdue : dueSoon).push(row);
    }

    const byUrgency = (
      a: VerificationDigestRow,
      b: VerificationDigestRow,
    ): number => a.workingDaysLeft - b.workingDaysLeft;
    overdue.sort(byUrgency);
    dueSoon.sort(byUrgency);
    return { overdue, dueSoon };
  }

  /**
   * Enqueues one digest per recipient. `Promise.allSettled` so a single
   * failing enqueue never blocks the rest. Each rejection is logged with its
   * reason and the MASKED recipient (2026-08-14 logging audit, item 11);
   * delivery failures after the enqueue are the email processor's to report.
   * Nothing is rethrown: the cron tick should not crash on a partial dispatch.
   */
  private async _dispatch(
    recipients: { email: string }[],
    overdue: VerificationDigestRow[],
    dueSoon: VerificationDigestRow[],
  ): Promise<void> {
    const deeplink = this._buildDeeplink();
    const results = await Promise.allSettled(
      recipients.map((r) =>
        this.mail.enqueueVerificationDigest(r.email, {
          overdue,
          dueSoon,
          deeplink,
        }),
      ),
    );

    results.forEach((result, i) => {
      if (result.status !== 'rejected') return;
      this.logger.warn({
        msg: 'verification digest: enqueue rejected for recipient',
        toMasked: maskEmail(recipients[i]?.email ?? ''),
        ...describeError(result.reason),
      });
    });
    const failed = results.filter((r) => r.status === 'rejected').length;
    this.logger.log({
      msg: 'verification digest dispatched',
      recipients: recipients.length,
      sent: recipients.length - failed,
      failed,
      overdueCount: overdue.length,
      dueSoonCount: dueSoon.length,
    });
  }

  /** Deep-links to the pracownik dashboard against `APP_URL`. */
  private _buildDeeplink(): string {
    const appUrl = this.config.get('APP_URL', { infer: true });
    return `${appUrl.replace(/\/$/u, '')}/employee/dashboard`;
  }
}
