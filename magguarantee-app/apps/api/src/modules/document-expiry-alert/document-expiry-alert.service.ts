import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { z } from 'zod';

import {
  AlertDocTypeSchema,
  AlertSeveritySchema,
  DOCUMENT_ALERT_SEVERITY_ORDER,
  DOCUMENT_ALERT_THRESHOLDS,
  DocumentKindSchema,
  classifyDocumentAlert,
  daysToExpiry,
  effectiveDocument,
  formatVehicleLabel,
  isDatedDocumentCategory,
  startOfBusinessTodayUtc,
  type DocumentAlertSeverity,
  type DocumentKind,
} from '@magguarantee/shared';

import { effectivePermissions } from '../../common/authz/effective-permissions';
import { runGuardedCron } from '../../common/ops-alert/guarded-cron';
import { OpsAlertService } from '../../common/ops-alert/ops-alert.service';
import { describeError, maskEmail } from '../../common/ops-alert/redact';
import type { Env } from '../../config/env.schema';
import { CARRIER_DOCUMENTS_PATH } from '../document-verification/document-verification.constants';
import { LIVE_EVENT_BUS } from '../live/live.constants';
import type { LiveEventBus } from '../live/live-event-bus';
import type { MailCompensation } from '../mail/email-send.job';
import { MailCompensationRegistry } from '../mail/mail-compensation.registry';
import { MailService, type DocumentExpiryMail } from '../mail/mail.service';
import { documentTypeLabel, plDateFromIso } from '../mail/templates/_document-labels';
import type { DocumentExpiryFileFields } from '../mail/templates/_document-expiry';
import type { DocumentExpiryCarrierDigestProps } from '../mail/templates/document-expiry-carrier-digest';
import type { DocumentExpiryOpiekunDigestProps } from '../mail/templates/document-expiry-opiekun-digest';
import {
  DocumentExpiryAlertRepository,
  type CarrierMailbox,
  type ExpiryCarrierRef,
  type ExpiryFileRow,
  type ExpiryNotice,
  type OpiekunMailbox,
} from './document-expiry-alert.repository';

/** Cron: 07:30 Europe/Warsaw — staggered after the vehicle-removal alert (07:20). */
const DOCUMENT_EXPIRY_CRON = '30 7 * * *';
const DOCUMENT_EXPIRY_TIMEZONE = 'Europe/Warsaw';
const DOCUMENT_EXPIRY_JOB_NAME = 'document-expiry-alert';

/** `MailCompensation.kind` restoring the expiry-notice stamps of an undelivered batch. */
export const NOTICE_RELEASE_KIND = 'document-expiry-alert.release-stamps';

/** The opiekun digest's CTA target (docs/22 §7 row `document-expiry-opiekun-digest`). */
const EMPLOYEE_ALERTS_PATH = '/employee/alerts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Tie-break order of the document kinds inside a digest (the «Dokumenty» tab order). */
const KIND_ORDER: Readonly<Record<DocumentKind, number>> = {
  carrier: 0,
  vehicle: 1,
  trailer: 2,
  driver: 3,
};

/** A file whose notice is due today. */
interface DueFile {
  file: ExpiryFileRow;
  /** Signed Warsaw calendar days to the expiry. */
  days: number;
  stage: DocumentAlertSeverity;
}

/** One carrier's due files, most urgent first. */
interface CarrierDue {
  carrier: ExpiryCarrierRef;
  files: DueFile[];
}

/** A deliverable carrier mailbox and its CTA decision. */
interface CarrierRecipient {
  email: string;
  documentsUrl: string | null;
}

/**
 * The mails that share ONE stamp claim: an opiekun digest + the carrier digests
 * of that opiekun's carriers, or a lone carrier digest.
 */
interface DigestBatch {
  opiekunId: string | null;
  carrierIds: string[];
  mails: DocumentExpiryMail[];
  files: DueFile[];
  carrierMails: number;
  opiekunMails: number;
}

interface FanOutStats {
  carriersMailed: number;
  opiekunowieMailed: number;
  skippedNoRecipient: number;
  batchesFailed: number;
}

const IsoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/**
 * Compensation payload, validated when it comes back from Redis: every
 * claimed file with its stamp BEFORE the claim (`previous`) and the claimed
 * stamp (`claimed`), dates as ISO days.
 */
const NoticeReleasePayloadSchema = z.object({
  files: z.array(
    z.object({
      kind: DocumentKindSchema,
      id: z.string().min(1),
      previous: z.object({
        stage: AlertSeveritySchema.nullable(),
        for: IsoDaySchema.nullable(),
      }),
      claimed: z.object({ stage: AlertSeveritySchema, for: IsoDaySchema }),
    }),
  ),
});

/** One claimed stamp (an element of the compensation payload). */
type NoticeClaim = z.infer<typeof NoticeReleasePayloadSchema>['files'][number];

/**
 * The due rule (docs/30 §3 row 9). A file in the window is due when it was
 * never mailed for its CURRENT date (`expiryNoticeFor` ≠ `expiresAt` — never
 * notified, or the date changed and the count restarts), or when today's stage
 * is deeper than the deepest stage already mailed. Same stage + same date →
 * nothing. A file first seen at a deep stage gets only that stage: its stamp
 * jumps straight there, so the shallower ones never fire afterwards.
 */
export function isExpiryNoticeDue(
  notice: ExpiryNotice,
  expiresAt: Date,
  stage: DocumentAlertSeverity,
): boolean {
  if (notice.for === null || notice.for.getTime() !== expiresAt.getTime()) return true;
  if (notice.stage === null) return true;
  return DOCUMENT_ALERT_SEVERITY_ORDER[stage] < DOCUMENT_ALERT_SEVERITY_ORDER[notice.stage];
}

/**
 * Daily document-expiry digests (docs/30 §3 rows 7, 9, 12, decisions C, D;
 * docs/16 «Document-expiry alert»).
 *
 * Every morning it takes the files `GET /alerts` would show (the shared
 * predicates, unscoped), keeps the EFFECTIVE file per (entity, category)
 * within `DOCUMENT_ALERT_THRESHOLDS.upcoming` days, and mails the ones whose
 * notice is due ({@link isExpiryNoticeDue}): ONE digest per carrier (its login
 * mailbox) and ONE per opiekun (all his carriers' due files, grouped). Stamps
 * follow the watchdog's CLAIM → ENQUEUE → RELEASE-ON-FAILURE scheme, per batch
 * (see `_claimAndEnqueue`).
 *
 * STATEFUL like the watchdog: the dedup state lives on the attachment rows
 * (`expiryNoticeStage` / `expiryNoticeFor`). Idempotent — a second run the same
 * day mails nothing. Runs on the ROOT prisma client; no `AuditLog` rows.
 *
 * TODO(scale): the cron runs in-process (like the other crons); N replicas
 * would each fire it. Before scaling out gate the body behind a Redis lock
 * keyed on the Warsaw date.
 *
 * Live updates (docs/35 §2, decision 8): a run that kept stamps (at least one
 * batch dispatched) publishes `carrier` once. NB: no screen shows the notice
 * stamps today — `GET /alerts` and the documents overview compute expiry from
 * the dates at read time — so the event is precautionary.
 */
@Injectable()
export class DocumentExpiryAlertService implements OnModuleInit {
  private readonly logger = new Logger(DocumentExpiryAlertService.name);

  constructor(
    private readonly repo: DocumentExpiryAlertRepository,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
    private readonly compensations: MailCompensationRegistry,
    private readonly alerts: OpsAlertService,
    @Inject(LIVE_EVENT_BUS) private readonly live: LiveEventBus,
  ) {}

  /** Registers the stamp-release handler with the email processor. */
  onModuleInit(): void {
    this.compensations.register(NOTICE_RELEASE_KIND, (payload) =>
      this._releaseFromPayload(payload),
    );
  }

  /** Cron entry point — body guarded by `runGuardedCron` (never rejects). */
  @Cron(DOCUMENT_EXPIRY_CRON, {
    name: DOCUMENT_EXPIRY_JOB_NAME,
    timeZone: DOCUMENT_EXPIRY_TIMEZONE,
  })
  async runDaily(now: Date = new Date()): Promise<void> {
    await runGuardedCron(
      { job: DOCUMENT_EXPIRY_JOB_NAME, logger: this.logger, alerts: this.alerts },
      () => this._runDaily(now),
    );
  }

  private async _runDaily(now: Date): Promise<void> {
    if (!this.config.get('DOCUMENT_EXPIRY_ALERT_ENABLED', { infer: true })) {
      this.logger.log({ msg: 'document expiry alert disabled, skipping' });
      return;
    }
    const startedAt = Date.now();
    // Same window as `GET /alerts`: Warsaw today (UTC-midnight anchor) + N days.
    const cutoff = new Date(
      startOfBusinessTodayUtc(now).getTime() +
        DOCUMENT_ALERT_THRESHOLDS.upcoming * MS_PER_DAY,
    );
    const candidates = effectiveCandidates(await this.repo.findDatedFiles(cutoff), cutoff);
    const due = candidates.flatMap((file) => dueFile(file, now));
    const stats = await this._fanOut(due);
    // A dispatched batch kept its stamps; a failed one restored them.
    if (stats.carriersMailed + stats.opiekunowieMailed > 0) this.live.publish({ topics: ['carrier'] });

    this.logger.log({
      msg: 'document expiry alert run complete',
      candidates: candidates.length,
      due: due.length,
      carriersMailed: stats.carriersMailed,
      opiekunowieMailed: stats.opiekunowieMailed,
      skippedNoRecipient: stats.skippedNoRecipient,
      batchesFailed: stats.batchesFailed,
      durationMs: Date.now() - startedAt,
    });
    if (stats.batchesFailed > 0) {
      // Like the watchdog's partial-failure alert: the stamps were restored, so
      // the files retry tomorrow, but today's notices did not go out.
      await this.alerts.send({
        key: `cron-partial:${DOCUMENT_EXPIRY_JOB_NAME}`,
        severity: 'warning',
        title: 'Document expiry alert finished with undispatched batches',
        fields: {
          job: DOCUMENT_EXPIRY_JOB_NAME,
          due: due.length,
          batchesFailed: stats.batchesFailed,
        },
      });
    }
  }

  /** Resolves the recipients, builds the batches and dispatches each one. */
  private async _fanOut(due: DueFile[]): Promise<FanOutStats> {
    const stats: FanOutStats = {
      carriersMailed: 0,
      opiekunowieMailed: 0,
      skippedNoRecipient: 0,
      batchesFailed: 0,
    };
    if (due.length === 0) return stats;

    const carriers = groupByCarrier(due);
    const mailboxes = await this.repo.findCarrierMailboxes(carriers.map((c) => c.carrier.id));
    const opiekunowie = await this.repo.findOpiekunMailboxes([
      ...new Set(carriers.map((c) => c.carrier.opiekunId)),
    ]);

    for (const batch of this._buildBatches(carriers, mailboxes, opiekunowie, stats)) {
      if (await this._claimAndEnqueue(batch)) {
        stats.carriersMailed += batch.carrierMails;
        stats.opiekunowieMailed += batch.opiekunMails;
      } else {
        stats.batchesFailed += 1;
      }
    }
    return stats;
  }

  /**
   * Batches: one per opiekun (his digest + the digests of his carriers that
   * have a mailbox) and one per carrier whose opiekun is not deliverable (its
   * own digest alone). A carrier with neither recipient is skipped WITHOUT a
   * stamp, so the next run retries it.
   */
  private _buildBatches(
    carriers: CarrierDue[],
    mailboxes: Map<string, CarrierMailbox>,
    opiekunowie: Map<string, OpiekunMailbox>,
    stats: FanOutStats,
  ): DigestBatch[] {
    const byOpiekun = new Map<
      string,
      { mailbox: OpiekunMailbox; members: { due: CarrierDue; recipient: CarrierRecipient | null }[] }
    >();
    const batches: DigestBatch[] = [];

    for (const c of carriers) {
      const mailbox = mailboxes.get(c.carrier.id) ?? null;
      const recipient = this._carrierRecipient(mailbox);
      const opiekun = deliverableOpiekun(opiekunowie.get(c.carrier.opiekunId));

      if (!recipient && !opiekun) {
        stats.skippedNoRecipient += 1;
        this._warnSkip('no deliverable recipient — files not stamped, retried next run', c, mailbox, opiekunowie);
        continue;
      }
      if (!recipient) {
        this._warnSkip('carrier has no deliverable mailbox — opiekun digest only', c, mailbox, opiekunowie);
      }
      if (!opiekun) {
        this._warnSkip('opiekun has no deliverable mailbox — carrier digest only', c, mailbox, opiekunowie);
        if (recipient) batches.push(this._carrierBatch(c, recipient));
        continue;
      }
      const group = byOpiekun.get(c.carrier.opiekunId) ?? { mailbox: opiekun, members: [] };
      group.members.push({ due: c, recipient });
      byOpiekun.set(c.carrier.opiekunId, group);
    }

    for (const [opiekunId, group] of byOpiekun) {
      batches.push(this._opiekunBatch(opiekunId, group.mailbox, group.members));
    }
    return batches;
  }

  /** A lone carrier digest (its opiekun is not deliverable). */
  private _carrierBatch(c: CarrierDue, recipient: CarrierRecipient): DigestBatch {
    return {
      opiekunId: null,
      carrierIds: [c.carrier.id],
      mails: [this._carrierMail(c, recipient)],
      files: c.files,
      carrierMails: 1,
      opiekunMails: 0,
    };
  }

  /** The opiekun digest + the digests of his carriers that have a mailbox. */
  private _opiekunBatch(
    opiekunId: string,
    mailbox: OpiekunMailbox,
    members: { due: CarrierDue; recipient: CarrierRecipient | null }[],
  ): DigestBatch {
    const carriers = members.map((m) => m.due);
    const mails: DocumentExpiryMail[] = [
      {
        template: 'document-expiry-opiekun-digest',
        email: mailbox.email,
        props: this._opiekunProps(mailbox, carriers),
      },
    ];
    for (const m of members) {
      if (m.recipient) mails.push(this._carrierMail(m.due, m.recipient));
    }
    return {
      opiekunId,
      carrierIds: carriers.map((c) => c.carrier.id),
      mails,
      files: carriers.flatMap((c) => c.files),
      carrierMails: mails.length - 1,
      opiekunMails: 1,
    };
  }

  private _carrierMail(c: CarrierDue, recipient: CarrierRecipient): DocumentExpiryMail {
    return {
      template: 'document-expiry-carrier-digest',
      email: recipient.email,
      props: this._carrierProps(c, recipient.documentsUrl),
    };
  }

  private _carrierProps(
    c: CarrierDue,
    documentsUrl: string | null,
  ): DocumentExpiryCarrierDigestProps {
    return {
      carrierName: c.carrier.name,
      // The effective file is the only one of its document → one row each.
      documents: c.files.map((d) => ({
        heading: documentLabel(d.file),
        files: [{ fileName: d.file.fileName, ...fileFields(d) }],
      })),
      documentsUrl,
    };
  }

  private _opiekunProps(
    mailbox: OpiekunMailbox,
    carriers: CarrierDue[],
  ): DocumentExpiryOpiekunDigestProps {
    return {
      opiekunName: mailbox.name,
      carriers: carriers.map((c) => ({
        carrierName: c.carrier.name,
        rows: c.files.map((d) => ({ document: documentLabel(d.file), ...fileFields(d) })),
      })),
      alertsUrl: this._appUrl(EMPLOYEE_ALERTS_PATH),
    };
  }

  /**
   * The carrier's login mailbox, when plausible, with its CTA decision: «Otwórz
   * dokumenty» only when the EFFECTIVE permissions (role + lider + per-user
   * overrides — the computation of `PermissionsGuard`) include
   * `carrier_documents.read`.
   */
  private _carrierRecipient(mailbox: CarrierMailbox | null): CarrierRecipient | null {
    if (!mailbox || !isPlausibleEmail(mailbox.email)) return null;
    const canRead = effectivePermissions({
      id: mailbox.userId,
      role: mailbox.role,
      lider: mailbox.lider,
      extraPermissions: mailbox.extraPermissions,
      deniedPermissions: mailbox.deniedPermissions,
    }).has('carrier_documents.read');
    return {
      email: mailbox.email,
      documentsUrl: canRead ? this._appUrl(CARRIER_DOCUMENTS_PATH) : null,
    };
  }

  // ── Stamp claim / release ────────────────────────────────

  /**
   * CLAIM → ENQUEUE → RELEASE ON FAILURE (the watchdog's scheme, per batch):
   *
   *  1. claim: write `expiryNoticeStage = stage`, `expiryNoticeFor = expiresAt`
   *     on every file of the batch BEFORE enqueueing, so a second run can never
   *     double-send while the mails are in the queue;
   *  2. enqueue the batch's mails together (`enqueueDocumentExpiryBatch`) with
   *     ONE compensation naming every claimed file with its previous and its
   *     claimed values; the batch mechanism runs it only once EVERY mail of the
   *     batch failed permanently (one delivered copy keeps the stamps);
   *  3. release: if the claim or the enqueue throws, the stamps are restored
   *     right here; a permanent queue failure restores them through
   *     `_releaseFromPayload`. Restores are compare-and-restore on the claimed
   *     values, so a stamp a later run wrote is never erased.
   *
   * Returns whether the batch was enqueued.
   */
  private async _claimAndEnqueue(batch: DigestBatch): Promise<boolean> {
    const claims = batch.files.map(toClaim);
    const compensation: MailCompensation = {
      kind: NOTICE_RELEASE_KIND,
      payload: { files: claims },
    };
    try {
      for (const c of claims) {
        await this.repo.stampNotice(c.kind, c.id, {
          stage: c.claimed.stage,
          for: dayFromIso(c.claimed.for),
        });
      }
      // The count is deliberately ignored: `0` without a throw means every
      // recipient was an import placeholder (docs/36 §3.1 p. 13, dropped by
      // MailService) — nobody to mail, not a failure, so the stamps stay.
      await this.mail.enqueueDocumentExpiryBatch(batch.mails, { compensation });
      return true;
    } catch (err) {
      this.logger.warn({
        msg: 'document expiry alert: batch could not be dispatched — stamps restored',
        opiekunId: batch.opiekunId,
        carrierIds: batch.carrierIds,
        mails: batch.mails.length,
        files: claims.length,
        ...describeError(err),
      });
      await this._restoreClaims(claims);
      return false;
    }
  }

  /** Best-effort compare-and-restore of every claimed stamp. Never throws. */
  private async _restoreClaims(claims: readonly NoticeClaim[]): Promise<number> {
    let restored = 0;
    for (const c of claims) {
      try {
        const changed = await this.repo.restoreNoticeIfUnchanged(
          c.kind,
          c.id,
          { stage: c.claimed.stage, for: dayFromIso(c.claimed.for) },
          {
            stage: c.previous.stage,
            for: c.previous.for === null ? null : dayFromIso(c.previous.for),
          },
        );
        if (changed) restored += 1;
      } catch (err) {
        this.logger.error({
          msg: 'document expiry alert: could not restore an expiry-notice stamp — the file stays silent until its next stage',
          kind: c.kind,
          attachmentId: c.id,
          ...describeError(err),
        });
      }
    }
    return restored;
  }

  /** Compensation handler: every mail of a batch failed permanently. */
  private async _releaseFromPayload(payload: unknown): Promise<void> {
    const parsed = NoticeReleasePayloadSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.error({
        msg: 'document expiry alert: malformed stamp-release payload, nothing restored',
      });
      return;
    }
    const restored = await this._restoreClaims(parsed.data.files);
    this.logger.warn({
      msg: 'document expiry alert: digests failed permanently — stamps restored for the next run',
      attachmentIds: parsed.data.files.map((f) => f.id),
      restored,
    });
  }

  // ── helpers ──────────────────────────────────────────────

  /** One skip / degradation line per carrier, with masked addresses and ids. */
  private _warnSkip(
    reason: string,
    c: CarrierDue,
    mailbox: CarrierMailbox | null,
    opiekunowie: Map<string, OpiekunMailbox>,
  ): void {
    const opiekun = opiekunowie.get(c.carrier.opiekunId);
    this.logger.warn({
      msg: `document expiry alert: ${reason}`,
      carrierId: c.carrier.id,
      opiekunId: c.carrier.opiekunId,
      carrierToMasked: mailbox ? maskEmail(mailbox.email) : null,
      opiekunToMasked: opiekun ? maskEmail(opiekun.email) : null,
      attachmentIds: c.files.map((d) => d.file.attachmentId),
    });
  }

  private _appUrl(path: string): string {
    const appUrl = this.config.get('APP_URL', { infer: true });
    return `${appUrl.replace(/\/$/u, '')}${path}`;
  }
}

// ── pure helpers ───────────────────────────────────────────

/**
 * The EFFECTIVE file per (kind, entity, category) — the shared
 * `effectiveDocument` (approved, live, latest date) — kept only when ITS date
 * is within the window: an old expired OCP next to a newer valid one is silent
 * (docs/30 §3 row 4). Same rule filter and docType gate as `GET /alerts`: a
 * category with rule `none` (CEIDG / KRS; umowa GPS / porozumienie since
 * 2026-11-12) never mails, even if an old row still holds a date.
 */
function effectiveCandidates(rows: ExpiryFileRow[], cutoff: Date): ExpiryFileRow[] {
  const groups = new Map<string, ExpiryFileRow[]>();
  for (const row of rows) {
    if (!isDatedDocumentCategory(row.kind, row.category)) continue;
    const key = `${row.kind}:${row.entityId}:${row.category}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const out: ExpiryFileRow[] = [];
  for (const group of groups.values()) {
    const eff = effectiveDocument(group);
    if (!eff || eff.expiresAt.getTime() > cutoff.getTime()) continue;
    if (!AlertDocTypeSchema.safeParse(`${eff.kind}.${eff.category}`).success) continue;
    out.push(eff);
  }
  return out;
}

/** `[due]` when the file's notice is due today, else `[]`. */
function dueFile(file: ExpiryFileRow, now: Date): DueFile[] {
  const days = daysToExpiry(file.expiresAt, now);
  const stage = classifyDocumentAlert(days);
  if (stage === null) return [];
  return isExpiryNoticeDue(file.notice, file.expiresAt, stage) ? [{ file, days, stage }] : [];
}

/** Most urgent first, then the tab order of the kinds, then the label. */
function compareDue(a: DueFile, b: DueFile): number {
  if (a.days !== b.days) return a.days - b.days;
  if (a.file.kind !== b.file.kind) return KIND_ORDER[a.file.kind] - KIND_ORDER[b.file.kind];
  const byLabel = documentSortKey(a.file).localeCompare(documentSortKey(b.file), 'pl');
  return byLabel !== 0 ? byLabel : a.file.attachmentId.localeCompare(b.file.attachmentId);
}

/** Due files per carrier, each sorted; carriers by their most urgent file, then name. */
function groupByCarrier(due: DueFile[]): CarrierDue[] {
  const byCarrier = new Map<string, CarrierDue>();
  for (const d of due) {
    const bucket = byCarrier.get(d.file.carrier.id) ?? { carrier: d.file.carrier, files: [] };
    bucket.files.push(d);
    byCarrier.set(d.file.carrier.id, bucket);
  }
  const carriers = [...byCarrier.values()];
  for (const c of carriers) c.files.sort(compareDue);
  return carriers.sort((a, b) => {
    const urgency = (a.files[0]?.days ?? 0) - (b.files[0]?.days ?? 0);
    return urgency !== 0 ? urgency : a.carrier.name.localeCompare(b.carrier.name, 'pl');
  });
}

/**
 * The mail label of a document: «Certyfikat XL · WX 2222A» — a trailer by
 * plate, a driver by name, a tractor by `formatVehicleLabel` («Umowa GPS · WX
 * 11113 · 117», plate first since 2026-11-19; the plate alone without a side
 * number; docs/32, docs/22 §7.2); a company document: the type only. (No tractor document is dated since 2026-11-12 — the vehicle branch
 * stays for the rule-driven pipeline.)
 */
function documentLabel(file: ExpiryFileRow): string {
  const type = documentTypeLabel(file.kind, file.category);
  if (file.kind === 'carrier') return type;
  const entity =
    file.kind === 'vehicle'
      ? formatVehicleLabel({ plateNumber: file.entityLabel, sideNumber: file.entitySideNumber })
      : file.entityLabel;
  return `${type} · ${entity}`;
}

/**
 * The tie-break sort key — type + plate / name, WITHOUT the side number, so the
 * row order did not move when the label gained it (docs/32 R5: sort orders
 * unchanged).
 */
function documentSortKey(file: ExpiryFileRow): string {
  const type = documentTypeLabel(file.kind, file.category);
  return file.kind === 'carrier' ? type : `${type} · ${file.entityLabel}`;
}

function fileFields(d: DueFile): DocumentExpiryFileFields {
  return { expiresAt: plDateFromIso(isoDay(d.file.expiresAt)), daysToExpiry: d.days };
}

function toClaim(d: DueFile): NoticeClaim {
  return {
    kind: d.file.kind,
    id: d.file.attachmentId,
    previous: {
      stage: d.file.notice.stage,
      for: d.file.notice.for === null ? null : isoDay(d.file.notice.for),
    },
    claimed: { stage: d.stage, for: isoDay(d.file.expiresAt) },
  };
}

/** The opiekun mailbox when it is plausible (active + not deleted is the query's). */
function deliverableOpiekun(mailbox: OpiekunMailbox | undefined): OpiekunMailbox | null {
  return mailbox && isPlausibleEmail(mailbox.email) ? mailbox : null;
}

/** Cheap shape check of a stored mailbox (same as the claim and rejection mails). */
function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email);
}

/** `YYYY-MM-DD` of a `@db.Date` value (UTC midnight). */
function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` → the `@db.Date` encoding (UTC midnight). */
function dayFromIso(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}
