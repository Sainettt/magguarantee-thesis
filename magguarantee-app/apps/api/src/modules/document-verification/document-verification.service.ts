import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  DOCUMENT_NOT_PENDING,
  DOCUMENT_NOT_PENDING_MESSAGE,
  type DocumentKind,
  type DocumentVerificationCount,
  type DocumentVerificationFilters,
  type DocumentVerificationItem,
  type DocumentVerificationList,
} from '@magguarantee/shared';

import { toIsoDate } from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import { effectivePermissions } from '../../common/authz/effective-permissions';
import { maskEmail } from '../../common/ops-alert/redact';
import { auditCertXlMarkedValid } from '../../common/utils/trailer-cert-xl';
import type { Env } from '../../config/env.schema';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { MailService } from '../mail/mail.service';
import { PendingMarksService } from '../pending-marks/pending-marks.service';
import { StorageService, type StorageObject } from '../storage/storage.service';
import {
  CARRIER_DOCUMENTS_PATH,
  DEFAULT_APP_URL,
  DOCUMENT_ATTACHMENT_MODEL,
} from './document-verification.constants';
import {
  compareQueueOrder,
  rejectedMailProps,
  toVerificationItem,
} from './document-verification.mapper';
import {
  DocumentVerificationRepository,
  type DocumentDecision,
  type DocumentVerificationRow,
} from './document-verification.repository';

/** What the download route streams. */
export interface VerificationDownload {
  object: StorageObject;
  fileName: string;
  mimeType: string;
  category: string;
  carrierId: string;
}

/**
 * The document verification queue — docs/30 §3 rows 3, 11, 14 (decision A),
 * docs/14 §19.4, docs/13 «Document verification».
 *
 * // scope: all carriers — the queue is global by decision (docs/30 §3 row
 * // 11): there is NO role branch and no ownership guard. Only holders of
 * // `carrier_documents.verify` reach it (pracownik + admin by role, never
 * // granted per user — `GRANTABLE_EXTRA`), and they see every carrier's
 * // pending files. Do not add an opiekun / carrier branch here without a new
 * // decision.
 *
 * Approve / reject change the status with a CONDITIONAL update (only while
 * `pending`), inside the ambient `@Audit` transaction: a file already decided
 * (or decided concurrently) answers 409 `DOCUMENT_NOT_PENDING`. A rejection
 * then enqueues `document-rejected-carrier` to the carrier's login mailbox —
 * fire-and-forget, exactly like the other request-path notification mails:
 * every DB read happens before the handler returns, only the queue push runs
 * after, and its failure is logged, never thrown (the decision stands).
 *
 * An approval can close a «Do uzupełnienia» file mark of the file's vehicle /
 * trailer / driver (docs/37 §4.6 — umowa GPS, certyfikat XL, świadectwo ADR):
 * after the status change the record's non-field marks are re-checked against
 * its state, in the same transaction (`PendingMarksService.dropStale`). A
 * rejection cannot close one (a rejected file never counts).
 *
 * An approved certyfikat XL also turns its trailer «Jest, nieważny» into
 * «Jest, ważny» (owner decision 2026-11-23 (e); only while `certXl` is true —
 * `certXl` itself never changes), in the same transaction, noted on the audit
 * row as `metadata.certXlMarkedValid`.
 */
@Injectable()
export class DocumentVerificationService {
  private readonly logger = new Logger(DocumentVerificationService.name);

  constructor(
    private readonly repo: DocumentVerificationRepository,
    private readonly storage: StorageService,
    // docs/37 §4.6 — an approved fleet file can drop its record's file mark.
    private readonly pendingMarks: PendingMarksService,
    // Optional so unit tests can construct the service without a mail stub —
    // the convention of `UsersService` / `CarriersService`.
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly config?: ConfigService<Env, true>,
  ) {}

  /** Every pending file matching the filters, oldest first. No pagination. */
  async list(filters: DocumentVerificationFilters): Promise<DocumentVerificationList> {
    const rows = await this.repo.listPending(filters);
    const now = new Date();
    const items = [...rows].sort(compareQueueOrder).map((r) => toVerificationItem(r, now));
    return { items, total: items.length };
  }

  /** Every pending file of every carrier — the nav pill (no filters). */
  async count(): Promise<DocumentVerificationCount> {
    return { pending: await this.repo.countPending() };
  }

  /**
   * The bytes of a visible file of ANY status — «Otwórz» keeps working right
   * after another verifier decided the file (the stale decision is what gets
   * the 409). Always by the row's opaque `storageKey`.
   */
  async download(kind: DocumentKind, attachmentId: string): Promise<VerificationDownload> {
    const row = await this._loadVisible(kind, attachmentId);
    const object = await this.storage.getObject(row.storageKey);
    return {
      object,
      fileName: row.fileName,
      mimeType: row.mimeType,
      category: row.category,
      carrierId: row.carrier.id,
    };
  }

  /** `pending` → `approved`. No mail (decision A — the tab shows the status). */
  async approve(
    user: AuthUser,
    kind: DocumentKind,
    attachmentId: string,
  ): Promise<DocumentVerificationItem> {
    const row = await this._loadPending(kind, attachmentId);
    this._auditDecision(row, {});
    await this._decide(kind, attachmentId, {
      status: 'approved',
      reviewedById: user.sub,
      reviewedAt: new Date(),
      rejectReason: null,
    });
    await this._markCertXlValid(row);
    if (row.entity.kind !== 'company') {
      await this.pendingMarks.dropStale(row.entity.kind, row.entity.id);
    }
    const updated = await this._loadVisible(kind, attachmentId);
    return toVerificationItem(updated);
  }

  /** `pending` → `rejected` with the (already trimmed) reason, then the mail. */
  async reject(
    user: AuthUser,
    kind: DocumentKind,
    attachmentId: string,
    reason: string,
  ): Promise<DocumentVerificationItem> {
    const row = await this._loadPending(kind, attachmentId);
    this._auditDecision(row, { reason });
    await this._decide(kind, attachmentId, {
      status: 'rejected',
      reviewedById: user.sub,
      reviewedAt: new Date(),
      rejectReason: reason,
    });
    const updated = await this._loadVisible(kind, attachmentId);
    await this._notifyRejected(user, updated, reason);
    return toVerificationItem(updated);
  }

  // ── internals ────────────────────────────────────────────

  private async _loadVisible(
    kind: DocumentKind,
    attachmentId: string,
  ): Promise<DocumentVerificationRow> {
    const row = await this.repo.findVisible(kind, attachmentId);
    if (!row) throw new NotFoundException('Załącznik nie znaleziony');
    return row;
  }

  /** 404 unless visible; 409 unless still `pending` (docs/30 §3 row 14). */
  private async _loadPending(
    kind: DocumentKind,
    attachmentId: string,
  ): Promise<DocumentVerificationRow> {
    const row = await this._loadVisible(kind, attachmentId);
    if (row.status !== 'pending') throw notPending(row.status);
    return row;
  }

  /**
   * Owner decision 2026-11-23 (e): an approved NEW certyfikat XL makes its
   * trailer «Jest, ważny» (a trailer on «Brak» or already «ważny» is left
   * alone by the repository's conditional update).
   */
  private async _markCertXlValid(row: DocumentVerificationRow): Promise<void> {
    if (row.kind !== 'trailer' || row.category !== 'cert_xl') return;
    if (await this.repo.markTrailerCertXlValid(row.entity.id)) {
      auditCertXlMarkedValid(row.entity.id);
    }
  }

  /** The conditional update — 0 rows ⇒ someone decided first ⇒ 409. */
  private async _decide(
    kind: DocumentKind,
    attachmentId: string,
    decision: DocumentDecision,
  ): Promise<void> {
    const changed = await this.repo.decide(kind, attachmentId, decision);
    if (changed === 0) throw notPending(null);
  }

  /**
   * Audit row of approve / reject: the target model of `:kind`, the
   * lifecycle fields before the decision, `{ kind, carrierId, category }`
   * (+ `reason` on reject) as metadata.
   */
  private _auditDecision(row: DocumentVerificationRow, extra: { reason?: string }): void {
    AuditContext.setTargetType(DOCUMENT_ATTACHMENT_MODEL[row.kind]);
    AuditContext.setBefore({
      attachmentId: row.id,
      status: row.status,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      rejectReason: row.rejectReason,
      expiresAt: row.expiresAt ? toIsoDate(row.expiresAt) : null,
    });
    AuditContext.setMetadata({
      kind: row.kind,
      carrierId: row.carrier.id,
      category: row.category,
      ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    });
  }

  /**
   * Enqueues `document-rejected-carrier` to the carrier's login mailbox
   * (decision 2026-07-30). The CTA «Prześlij poprawiony dokument» only when
   * the carrier's EFFECTIVE permissions (role + lider + per-user overrides —
   * the same computation as `PermissionsGuard`) include
   * `carrier_documents.add`; otherwise the opiekun note. No mailbox → warn,
   * skip; the rejection stands.
   */
  private async _notifyRejected(
    user: AuthUser,
    row: DocumentVerificationRow,
    reason: string,
  ): Promise<void> {
    if (!this.mail) return;
    const recipient = await this.repo.carrierRecipient(row.carrier.id);
    if (!recipient || !isPlausibleEmail(recipient.email)) {
      this.logger.warn({
        msg: 'document rejected: carrier has no mailbox, mail skipped',
        attachmentId: row.id,
        kind: row.kind,
        carrierId: row.carrier.id,
      });
      return;
    }
    const canUpload = effectivePermissions({
      id: recipient.userId,
      role: recipient.role,
      lider: recipient.lider,
      extraPermissions: recipient.extraPermissions,
      deniedPermissions: recipient.deniedPermissions,
    }).has('carrier_documents.add');
    const props = rejectedMailProps(row, reason, canUpload ? this._carrierDocumentsUrl() : null);
    void this.mail
      .enqueueDocumentRejectedCarrier(recipient.email, props, {
        triggeredById: user.sub,
        target: { type: DOCUMENT_ATTACHMENT_MODEL[row.kind], key: row.id },
      })
      .catch((err: unknown) => {
        this.logger.warn({
          msg: 'document rejected email enqueue failed',
          attachmentId: row.id,
          kind: row.kind,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    this.logger.log({
      msg: 'document rejected: carrier notified',
      attachmentId: row.id,
      kind: row.kind,
      cta: canUpload,
      toMasked: maskEmail(recipient.email),
    });
  }

  private _carrierDocumentsUrl(): string {
    const appUrl = this.config?.get('APP_URL', { infer: true }) ?? DEFAULT_APP_URL;
    return `${appUrl.replace(/\/$/, '')}${CARRIER_DOCUMENTS_PATH}`;
  }
}

/** 409 `DOCUMENT_NOT_PENDING`; `status` = what the row is now, when known. */
function notPending(status: string | null): ConflictException {
  return new ConflictException({
    code: DOCUMENT_NOT_PENDING,
    message: DOCUMENT_NOT_PENDING_MESSAGE,
    extensions: { code: DOCUMENT_NOT_PENDING, ...(status ? { status } : {}) },
  });
}

/** Cheap shape check of a stored login mailbox (same as the claim mails). */
function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
