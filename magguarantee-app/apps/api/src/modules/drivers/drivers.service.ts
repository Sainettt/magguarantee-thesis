import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  blocksDeparture,
  documentStatusForUploader,
  fillModeCreate,
  type CreateDriverDto,
  type CreateDriverFillModeDto,
  type FillModeCreateValues,
  type DocumentStatus,
  type DriverAttachmentCategory,
  type DriverAttachmentDto,
  type DriverDto,
  type DriverFilters,
  type UpdateDriverDto,
} from '@magguarantee/shared';

import {
  assertMayRemoveAttachments,
  assertUploadAllowed,
  documentLifecycleToDto,
  parseExpiresAt,
  resolveSlotExpiry,
  storageKeyExtension,
  type UploadedFile,
} from '../../common/attachments';
import { AuditContext } from '../../common/audit';
import {
  isPrismaForeignKeyViolation,
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import { buildLoginSlug } from '../../common/utils/login-slug';
import {
  auditPendingMarksSynced,
  auditStaleMarksDropped,
  hidePendingFromCarrier,
  pendingFieldsAfterSave,
  pendingFieldsAfterState,
  pendingFieldsAfterSync,
} from '../../common/utils/pending-fields';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarriersRepository } from '../carriers/carriers.repository';
import { StorageService, type StorageObject } from '../storage/storage.service';
import { type CategorizedUpload } from './attachment-validation';
import { ATTACHMENT_FILE_FIELDS } from './driver-attachments.constants';
import {
  DriverAttachmentsRepository,
  type DriverAttachmentRow,
} from './driver-attachments.repository';
import {
  DriversRepository,
  type DriverRow,
  type DriverRowAttachment,
} from './drivers.repository';

const MAX_SLUG_SUFFIX = 50;

/**
 * Machine code for the hard-delete reference-guard 409. Published in
 * docs/13-api-design.md#drivers — do NOT rename.
 */
const DRIVER_HAS_REFERENCES_CODE = 'DRIVER_HAS_REFERENCES';

/**
 * A driver create with every NOT NULL column filled — the strict DTO as is, or
 * a data-fill mode DTO after its placeholders (`fillModeCreate`: `''`,
 * `OTHER`, `[]`; `licenseExpiry` `null`). The strict `CreateDriverDto` is
 * assignable to it.
 */
type DriverCreateValues = FillModeCreateValues<'driver', CreateDriverFillModeDto>;

/** How a create validates — strict, or the data-fill mode (docs/37 §4.4–4.5). */
interface DriverCreateMode {
  /** `adr` without its file becomes the mark `adrCertificateFile` instead of a 422. */
  fillMode: boolean;
  /** The marks to store with the row (`[]` in strict mode). */
  pendingFields: string[];
}

const STRICT_CREATE: DriverCreateMode = { fillMode: false, pendingFields: [] };

/**
 * Drivers CRUD service per docs/13-api-design.md#drivers.
 *
 * Invariants enforced here:
 *   - `loginSlug` is generated from `firstName.lastName` (Polish-aware
 *     transliteration in `buildLoginSlug`).
 *   - Collisions append `-2`, `-3`, … up to MAX_SLUG_SUFFIX before giving up.
 *
 * Required-attachment rule (świadectwo ADR) — service-layer, because the file
 * arrives as a separate multipart part and cannot be expressed in the body
 * Zod schema (mirrors the cabotage rule formerly on the vehicle):
 *   - `adr=true` ⇒ ≥1 `adr` attachment.
 * On create the rule is checked BEFORE any DB/storage write. On update it must
 * hold over (existing live attachments + newly uploaded − removed).
 *
 * Role scoping mirrors Vehicles: opiekun → must own carrier; przewoznik →
 * defaults to their own carrier when `carrierId` omitted.
 */
@Injectable()
export class DriversService {
  private readonly logger = new Logger(DriversService.name);

  constructor(
    private readonly drivers: DriversRepository,
    private readonly carriers: CarriersRepository,
    private readonly attachments: DriverAttachmentsRepository,
    private readonly storage: StorageService,
  ) {}

  async list(
    user: AuthUser,
    filters: DriverFilters,
  ): Promise<{ items: DriverDto[]; nextCursor: string | null }> {
    const effective = await this._scopeFilters(user, filters);
    const rows = await this.drivers.list(effective);
    const hasNext = rows.length > effective.limit;
    const page = hasNext ? rows.slice(0, effective.limit) : rows;
    return {
      // docs/36 decision 11 — a przewoźnik never sees the «Do uzupełnienia» marks.
      items: page.map((r) => hidePendingFromCarrier(this.toDto(r), user)),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** `viewer` decides only what is shown (decision 11); the row scope is the route's guards. */
  async getById(viewer: AuthUser, id: string): Promise<DriverDto> {
    const row = await this.drivers.findById(id);
    if (!row) throw new NotFoundException('Kierowca nie znaleziony');
    return hidePendingFromCarrier(this.toDto(row), viewer);
  }

  /**
   * Creates a driver plus its ADR-certificate attachment(s).
   *
   * Order: carrier-access check (service-layer, multipart guards can't read
   * the body) → required-attachment rule → create Driver → upload each file
   * to MinIO → insert `DriverAttachment` rows. On any post-create failure the
   * uploaded objects and the driver row are rolled back so the request is
   * all-or-nothing.
   */
  async create(
    user: AuthUser,
    dto: CreateDriverDto,
    uploads: CategorizedUpload[],
  ): Promise<DriverDto> {
    return this._create(user, dto, uploads, STRICT_CREATE);
  }

  /**
   * `POST /drivers` while «Tryb uzupełniania danych» is active (docs/37
   * §4.3–4.5). Empty `phone` / `idDocumentNumber` / `nationality` /
   * `languages` / `licenseExpiry` get their placeholders (`''`, `OTHER`,
   * `[]`, `NULL`) and marks; `adr` without the świadectwo ADR file part gets
   * the mark `adrCertificateFile` instead of a 422 (shared `fillModeCreate`).
   * `carrierId` as in strict (required from staff), ADR classes stay required.
   */
  async createInFillMode(
    user: AuthUser,
    dto: CreateDriverFillModeDto,
    uploads: CategorizedUpload[],
  ): Promise<DriverDto> {
    const { values, pendingFields } = fillModeCreate('driver', dto, {
      fileCategories: uploads.map((u) => u.category),
    });
    AuditContext.setMetadata({ dataFillMode: true });
    return this._create(user, values, uploads, { fillMode: true, pendingFields });
  }

  /** The common create of both modes (see `create` for the order of steps). */
  private async _create(
    user: AuthUser,
    dto: DriverCreateValues,
    uploads: CategorizedUpload[],
    mode: DriverCreateMode,
  ): Promise<DriverDto> {
    const carrierId = await this._resolveCarrierId(user, dto.carrierId);
    await this._assertCarrierAccessibleForWrite(user, carrierId);

    // Required-attachment rule — checked BEFORE any write so a missing ADR
    // scan fails clean with 422 (no orphan rows / slug burned). Not in the
    // data-fill mode: there it is the mark `adrCertificateFile`.
    if (!mode.fillMode) this._assertRequiredAttachmentsOnCreate(dto, uploads);
    const planned = this._planUploads(dto, uploads);

    const slug = await this._allocateLoginSlug(dto.firstName, dto.lastName);

    let row: DriverRow;
    try {
      row = await this.drivers.create({
        carrierId,
        loginSlug: slug,
        firstName: dto.firstName,
        lastName: dto.lastName,
        phone: dto.phone,
        phone2: dto.phone2 ?? null,
        // Optional per phase3_blocks_audit_revert.
        email: dto.email ?? null,
        idDocumentNumber: dto.idDocumentNumber,
        licenseExpiry: dto.licenseExpiry ? new Date(dto.licenseExpiry) : null,
        notes: dto.notes ?? null,
        active: dto.active,
        adr: dto.adr,
        nationality: dto.nationality,
        languages: dto.languages,
        adrClasses: dto.adrClasses ?? [],
        pendingFields: mode.pendingFields,
      });
    } catch (err) {
      throw uniqueViolationToConflict(
        err,
        'Kierowca o takim slug już istnieje',
      );
    }

    const persisted = await this._attachUploadsWithRollback(
      row,
      planned,
      this._provenanceOf(user),
      // On create, a failed attachment step must also remove the driver row so
      // the request is all-or-nothing (no half-built driver left behind).
      { rollbackDriver: true },
    );

    // Onboarding state is derived on read from the live child-count snapshot
    // (see `CarriersService.toDto`) — creating a driver no longer mutates
    // any carrier-level flag.
    return hidePendingFromCarrier(this.toDto(persisted), user);
  }

  /**
   * Updates a driver. Supports adding new attachments (file parts) and
   * removing existing ones (`removeAttachmentIds`). The required-attachment
   * rule must hold over the post-update set: existing live attachments minus
   * removed plus newly uploaded.
   *
   * Removing needs `carrier_documents.delete` on top of the route's
   * `fleet.write` — admin and the carrier's opiekun (customer decision
   * 2026-11-12, reverting 2026-11-04; the check itself dates from docs/30 §6
   * «Доработка (2026-11-04)»): a non-empty `removeAttachmentIds` without it
   * is 403 `ATTACHMENT_REMOVE_FORBIDDEN` before anything is read or written
   * (`assertMayRemoveAttachments`, a `can()` capability check — the scope
   * is the route's `@OpiekunOwns`; fails closed without `actor`). New file
   * parts alone are not affected.
   */
  async update(
    id: string,
    dto: UpdateDriverDto,
    uploads: CategorizedUpload[],
    actor?: AuthUser,
  ): Promise<DriverDto> {
    // `removeAttachmentIds` deletes documents: `carrier_documents.delete`
    // (admin and the carrier's opiekun — customer decision 2026-11-12,
    // reverting 2026-11-04). Checked FIRST — before any lookup, storage
    // put or DB write — so a refused request changes nothing (403
    // `ATTACHMENT_REMOVE_FORBIDDEN`).
    assertMayRemoveAttachments(dto.removeAttachmentIds, actor);
    const existing = await this.drivers.findById(id);
    if (!existing) throw new NotFoundException('Kierowca nie znaleziony');
    AuditContext.setBefore(this.toDto(existing));

    const removeIds = dto.removeAttachmentIds ?? [];
    const toRemove = await this._resolveRemovals(id, removeIds);

    // Required-attachment rule over the post-update attachment set.
    this._assertRequiredAttachmentsOnUpdate(
      existing,
      dto,
      uploads,
      new Set(toRemove.map((a) => a.id)),
    );
    // Cross-field rules over the post-update effective state.
    this._assertCrossFieldOnUpdate(existing, dto);
    const planned = this._planUploads(dto, uploads);

    // docs/36 §3.1 p. 11 — the marks this save clears (from the parsed DTO,
    // multipart already coerced) ride the same UPDATE as the scalars.
    const pendingFields = pendingFieldsAfterSave('driver', existing.pendingFields, dto);
    const patch = {
      ...this._buildUpdatePatch(dto),
      ...(pendingFields !== undefined ? { pendingFields } : {}),
    };

    try {
      await this.drivers.update(id, patch);
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw uniqueViolationToConflict(err, 'Konflikt unikalności');
      }
      throw err;
    }

    // Apply attachment removals (soft-delete only — the MinIO object stays,
    // decision 2026-11-04) and new uploads.
    for (const a of toRemove) {
      await this.attachments.softDelete(a.id);
    }
    // The uploader is recorded on PATCH too (it was lost before 2026-10-29).
    await this._attachUploadsWithRollback(
      existing,
      planned,
      this._provenanceOf(actor),
    );

    // docs/37 §4.6 — the non-field marks re-checked on the state AFTER the
    // whole save (`adr`, files added / removed).
    const fresh = await this.drivers.findById(id);
    const finalRow = fresh ? await this._dropStaleMarks(fresh) : existing;
    return hidePendingFromCarrier(this.toDto(finalRow), actor);
  }

  async deactivate(id: string): Promise<DriverDto> {
    const existing = await this.drivers.findById(id);
    if (!existing) throw new NotFoundException('Kierowca nie znaleziony');
    if (!existing.active) {
      throw new ConflictException('Kierowca jest już nieaktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.drivers.setActive(id, false);
    return this.toDto(row);
  }

  async reactivate(id: string): Promise<DriverDto> {
    const existing = await this.drivers.findById(id);
    if (!existing) throw new NotFoundException('Kierowca nie znaleziony');
    if (existing.active) {
      throw new ConflictException('Kierowca jest już aktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.drivers.setActive(id, true);
    return this.toDto(row);
  }

  async softDelete(id: string): Promise<void> {
    const existing = await this.drivers.findById(id);
    if (!existing) throw new NotFoundException('Kierowca nie znaleziony');
    AuditContext.setBefore(this.toDto(existing));
    await this.drivers.softDelete(id);
  }

  /**
   * Hard-deletes a driver row. Phase 4.4 admin-only flow — `reason` is
   * required (Zod-validated upstream) and lands in
   * `audit_log.metadata.reason` via `AuditContext.setMetadata`.
   *
   * `driver_attachments` is `ON DELETE CASCADE`, so those rows go with the
   * driver; the MinIO objects stay (decision 2026-11-04), orphaned — findable
   * only by the key prefix `drivers/<id>/`. But `delegations.driverId` is
   * `ON DELETE RESTRICT` (since migration 20260518113943): a physical delete
   * of a referenced driver would fail late with P2003 → 500. We refuse
   * deterministically with a 409 (`DRIVER_HAS_REFERENCES`) — a pre-flight
   * `countReferencingRows` guard (incl. soft-deleted delegations) plus a
   * TOCTOU P2003 catch.
   */
  async hardDelete(id: string, reason: string): Promise<void> {
    const existing = await this.drivers.findById(id);
    if (!existing) throw new NotFoundException('Kierowca nie znaleziony');

    const references = await this.drivers.countReferencingRows(id);
    if (references > 0) {
      throw this._referencesConflict();
    }

    AuditContext.setBefore(this.toDto(existing));
    AuditContext.setMetadata({ reason });
    try {
      await this.drivers.hardDelete(id);
    } catch (err) {
      if (isPrismaForeignKeyViolation(err)) {
        throw this._referencesConflict();
      }
      throw err;
    }
  }

  /**
   * Builds the 409 for a hard-delete blocked by referencing rows — 409
   * `ConflictException` (mirroring `TeamsService`/`TrailerTypesService`) with
   * the machine code lifted into the RFC-7807 `extensions` bag (the envelope
   * `ClaimAttachmentsService` uses) so the web reads `body.extensions.code`.
   * The code (`DRIVER_HAS_REFERENCES`) is published in
   * docs/13-api-design.md#drivers.
   */
  private _referencesConflict(): ConflictException {
    return new ConflictException({
      code: DRIVER_HAS_REFERENCES_CODE,
      message:
        'Nie można trwale usunąć kierowcy — istnieją powiązane rekordy ' +
        '(wyjazdy). Trwałe usunięcie jest możliwe tylko dla pustych rekordów.',
      extensions: { code: DRIVER_HAS_REFERENCES_CODE },
    });
  }

  // ── Attachments ──────────────────────────────────────────

  /** Lists the non-deleted attachments of a driver as public DTOs. */
  async listAttachments(driverId: string): Promise<DriverAttachmentDto[]> {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw new NotFoundException('Kierowca nie znaleziony');
    const rows = await this.attachments.listByDriver(driverId);
    return rows.map((r) => attachmentRowToDto(r));
  }

  /**
   * Returns the byte stream + metadata for an attachment so the controller
   * can proxy it to the HTTP response. MinIO is not publicly reachable —
   * downloads always go through the API.
   */
  async downloadAttachment(
    driverId: string,
    attachmentId: string,
  ): Promise<{
    object: StorageObject;
    fileName: string;
    mimeType: string;
    category: DriverAttachmentCategory;
  }> {
    const att = await this._loadAttachmentOf(driverId, attachmentId);
    const object = await this.storage.getObject(att.storageKey);
    return {
      object,
      fileName: att.fileName,
      mimeType: att.mimeType,
      // For the controller's download log line (ids + category, no filename).
      category: att.category,
    };
  }

  /**
   * Soft-deletes an attachment row. The MinIO object stays under the row's
   * `storageKey` (decision 2026-11-04 — user deletes never remove objects), so
   * ops can restore the file by clearing `deletedAt`.
   *
   * The route does NOT refuse the last approved świadectwo ADR of a driver
   * whose `adr` stays on (only a PATCH does); instead the driver gets the
   * «Do uzupełnienia» mark `adrCertificateFile` (docs/37 §5.2 decision 13,
   * `metadata.pendingMarksAdded`) — his new wyjazdy are blocked until an
   * approved świadectwo is back (decision 7).
   */
  async deleteAttachment(
    driverId: string,
    attachmentId: string,
  ): Promise<void> {
    const att = await this._loadAttachmentOf(driverId, attachmentId);
    await this.attachments.softDelete(att.id);
    // docs/37 §5.2 decision 13 — the path that can OPEN the
    // `adrCertificateFile` condition: sync (add + drop), not drop-only.
    const after = await this.drivers.findById(driverId);
    if (after) await this._syncMarks(after);
  }

  /**
   * Staff change the expiry of an existing świadectwo ADR file (docs/30 §3
   * rows 2, 13; docs/14 B.5a) — `PATCH /drivers/:id/attachments/:attachmentId`.
   * The category requires a date (`null` → 422 `DOCUMENT_EXPIRY_REQUIRED`).
   */
  async updateAttachmentExpiry(
    driverId: string,
    attachmentId: string,
    expiresAt: string | null,
  ): Promise<DriverAttachmentDto> {
    const att = await this._loadAttachmentOf(driverId, attachmentId);
    const parsed = parseExpiresAt('driver', att.category, expiresAt);
    AuditContext.setBefore(attachmentRowToDto(att));
    const row = await this.attachments.updateExpiry(att.id, parsed);
    return attachmentRowToDto(row);
  }

  /**
   * Stores ONE file for an existing driver: validate it (MIME / size) → put
   * the bytes to MinIO → insert the row; the object is removed again when the
   * insert fails. The caller decides category, expiry (`parseExpiresAt`),
   * status and uploader — reused by the carrier-scoped upload of the
   * «Dokumenty» tab (docs/30 §3 row 10, stage 4).
   */
  async attachFile(
    driverId: string,
    category: DriverAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance & { expiresAt: Date | null },
  ): Promise<DriverAttachmentDto> {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw new NotFoundException('Kierowca nie znaleziony');
    assertUploadAllowed(file);
    const row = await this._putAndInsert(driverId, category, file, meta);
    // docs/37 §4.6 — a staff upload is approved at once and can close the
    // `adrCertificateFile` mark; a carrier's (pending) one cannot.
    const after = await this.drivers.findById(driverId);
    if (after) await this._dropStaleMarks(after);
    return attachmentRowToDto(row);
  }

  /**
   * Drops the driver's non-field marks that no longer hold on `row` — the
   * state AFTER a change (docs/37 §4.6, shared `stalePendingKeys`): the
   * `adrCertificateFile` mark once `adr` is off or an approved, live
   * świadectwo ADR exists. Only removes; writes (and notes it on the audit
   * row) only when something changed. Answers the row to answer with.
   */
  private async _dropStaleMarks(row: DriverRow): Promise<DriverRow> {
    const next = pendingFieldsAfterState('driver', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.drivers.update(row.id, { pendingFields: next });
    auditStaleMarksDropped('driver', row.id, next);
    return updated;
  }

  /**
   * {@link _dropStaleMarks} plus the adding half (docs/37 §5.2 decision 13,
   * shared `syncPendingStateKeys`): `adrCertificateFile` is added when `adr`
   * is on and no approved, live świadectwo ADR is left. Only the attachment
   * DELETE uses it. Writes (and notes `pendingMarksAdded` / `staleMarksDropped`
   * on the audit row) only when something changed.
   */
  private async _syncMarks(row: DriverRow): Promise<DriverRow> {
    const next = pendingFieldsAfterSync('driver', row.pendingFields, row);
    if (next === undefined) return row;
    const updated = await this.drivers.update(row.id, { pendingFields: next });
    auditPendingMarksSynced('driver', row.id, row.pendingFields, next);
    return updated;
  }

  // ── Internals: persistence ───────────────────────────────

  private _buildUpdatePatch(dto: UpdateDriverDto): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    const passthrough: (keyof UpdateDriverDto)[] = [
      'firstName',
      'lastName',
      'phone',
      'phone2',
      'email',
      'idDocumentNumber',
      'notes',
      'active',
      'adr',
      'nationality',
      'languages',
      'adrClasses',
    ];
    for (const k of passthrough) {
      if (dto[k] !== undefined) patch[k] = dto[k];
    }
    // `licenseExpiry` is a nullable column (phase3_blocks_audit_revert) that
    // PATCH cannot clear: the Zod schema refuses null and drops an empty value,
    // so this branch only sets a new date. An imported driver may hold `NULL`
    // here with the `licenseExpiry` mark (docs/36 decision 15) — no rule on
    // PATCH demands the date, and a date clears the mark
    // (`pendingFieldsAfterSave` in `update`).
    if (dto.licenseExpiry !== undefined) {
      patch.licenseExpiry = new Date(dto.licenseExpiry);
    }
    return patch;
  }

  /**
   * Post-patch cross-field rules (service is authoritative — Zod can't see a
   * partial PATCH): `adr=true ⇒ adrClasses ≥1` and `languages ≥1` over the
   * effective (patched-or-existing) state. Throws a single 422 on violation.
   *
   * `languages ≥1` is skipped while `languages` is still «Do uzupełnienia»
   * (the import placeholder `[]`, docs/36 §3.1 p. 10) and the PATCH does not
   * send it: a partial save must not trip over a field nobody knows yet
   * (decision 9). A PATCH that sends `languages` always satisfies the rule
   * (the schema refuses an empty list) and clears the mark.
   *
   * `licenseExpiry` (required on create, nullable in the DB) has no post-patch
   * rule at all, so an imported driver whose `licenseExpiry` is `NULL` and
   * marked (docs/36 decision 15) saves partially without it — deliberately
   * not added here.
   */
  private _assertCrossFieldOnUpdate(
    existing: DriverRow,
    dto: UpdateDriverDto,
  ): void {
    const nextAdr = dto.adr !== undefined ? dto.adr : existing.adr;
    const nextAdrClasses =
      dto.adrClasses !== undefined ? dto.adrClasses : existing.adrClasses;
    const nextLanguages =
      dto.languages !== undefined ? dto.languages : existing.languages;
    const languagesPending =
      dto.languages === undefined && existing.pendingFields.includes('languages');
    const violations: string[] = [];
    if (nextAdr && nextAdrClasses.length < 1) {
      violations.push('adrClasses wymaga min. 1 klasy gdy adr=true');
    }
    if (nextLanguages.length < 1 && !languagesPending) {
      violations.push('languages wymaga min. 1 języka');
    }
    if (violations.length > 0) {
      throw new UnprocessableEntityException({ violations });
    }
  }

  /**
   * Who stores the files of this request and with which status (docs/30 §3
   * row 3): staff → `approved`, a przewoznik → `pending`. `actor` is optional
   * only for positional unit-test calls (→ approved, no uploader).
   */
  private _provenanceOf(actor: AuthUser | undefined): UploadProvenance {
    return {
      status: documentStatusForUploader(actor?.role ?? 'admin'),
      uploadedById: actor?.sub ?? null,
    };
  }

  /**
   * Attaches the expiry of each new file: the `adrExpiresAt` text part is
   * required when the `adr` field carries files and refused when it does not
   * (`resolveSlotExpiry`, docs/30 §3 row 1). Runs before any write.
   */
  private _planUploads(
    dto: { adrExpiresAt?: string },
    uploads: CategorizedUpload[],
  ): PlannedUpload[] {
    const expiries = new Map<DriverAttachmentCategory, Date | null>();
    for (const { category, expiresAtField } of ATTACHMENT_FILE_FIELDS) {
      expiries.set(
        category,
        resolveSlotExpiry({
          kind: 'driver',
          category,
          field: expiresAtField,
          raw: dto[expiresAtField],
          hasFile: uploads.some((u) => u.category === category),
        }),
      );
    }
    return uploads.map((u) => ({ ...u, expiresAt: expiries.get(u.category) ?? null }));
  }

  /**
   * Stores each planned file (`_putAndInsert`). If anything fails, every
   * row / object stored in this call is removed; when `opts.rollbackDriver` is
   * set (the CREATE path) the driver row is removed too — so a failed create
   * never leaves a half-built driver.
   */
  private async _attachUploadsWithRollback(
    driver: DriverRow,
    uploads: PlannedUpload[],
    meta: UploadProvenance,
    opts: { rollbackDriver?: boolean } = {},
  ): Promise<DriverRow> {
    if (uploads.length === 0) {
      const fresh = await this.drivers.findById(driver.id);
      return fresh ?? driver;
    }

    const inserted: DriverAttachmentRow[] = [];
    try {
      for (const up of uploads) {
        inserted.push(
          await this._putAndInsert(driver.id, up.category, up.file, {
            ...meta,
            expiresAt: up.expiresAt,
          }),
        );
      }
    } catch (err) {
      await this._rollbackUploads(inserted);
      if (opts.rollbackDriver) {
        try {
          await this.drivers.hardDelete(driver.id);
        } catch (e) {
          this.logger.error({
            msg: 'rollback: failed to remove driver row',
            driverId: driver.id,
            err: errorForLog(e),
          });
        }
      }
      throw err;
    }

    const fresh = await this.drivers.findById(driver.id);
    return fresh ?? driver;
  }

  /**
   * Put one file to MinIO → insert its `DriverAttachment` row. A failed insert
   * removes the just-uploaded object (no orphan blob) and rethrows.
   */
  private async _putAndInsert(
    driverId: string,
    category: DriverAttachmentCategory,
    file: UploadedFile,
    meta: UploadProvenance & { expiresAt: Date | null },
  ): Promise<DriverAttachmentRow> {
    const key = this._buildStorageKey(driverId, category, file.mimetype);
    await this.storage.put(key, file.buffer, file.mimetype);
    try {
      return await this.attachments.create({
        driverId,
        category,
        storageKey: key,
        fileName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        uploadedById: meta.uploadedById,
        expiresAt: meta.expiresAt,
        status: meta.status,
      });
    } catch (err) {
      await this._discardOrphanObject(key);
      throw err;
    }
  }

  /** Best-effort cleanup of the rows (and their objects) of a failed batch. */
  private async _rollbackUploads(rows: DriverAttachmentRow[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.attachments.hardDelete(row.id);
      } catch (e) {
        this.logger.error({
          msg: 'rollback: failed to remove driver attachment row',
          attachmentId: row.id,
          err: errorForLog(e),
        });
      }
      await this._discardOrphanObject(row.storageKey);
    }
  }

  /**
   * Best-effort removal of the object of a FAILED upload (its row was never
   * written or was rolled back) — logs but never throws (idempotent). Never
   * called for a user delete: those keep the object (decision 2026-11-04).
   */
  private async _discardOrphanObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (e) {
      this.logger.error({
        msg: 'failed to remove driver attachment storage object',
        key,
        err: errorForLog(e),
      });
    }
  }

  private _buildStorageKey(
    driverId: string,
    category: DriverAttachmentCategory,
    mimetype: string,
  ): string {
    const ext = storageKeyExtension(mimetype);
    return `drivers/${driverId}/${category}/${randomUUID()}.${ext}`;
  }

  /**
   * Resolves the `removeAttachmentIds` list to live attachment rows. Each id
   * must point at a non-deleted attachment of THIS driver — otherwise 404.
   */
  private async _resolveRemovals(
    driverId: string,
    ids: string[],
  ): Promise<DriverAttachmentRow[]> {
    const rows: DriverAttachmentRow[] = [];
    for (const id of ids) {
      const row = await this.attachments.findById(id);
      if (!row || row.driverId !== driverId) {
        throw new NotFoundException(
          `Załącznik ${id} nie należy do tego kierowcy`,
        );
      }
      rows.push(row);
    }
    return rows;
  }

  private async _loadAttachmentOf(
    driverId: string,
    attachmentId: string,
  ): Promise<DriverAttachmentRow> {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw new NotFoundException('Kierowca nie znaleziony');
    const att = await this.attachments.findById(attachmentId);
    if (!att || att.driverId !== driverId) {
      throw new NotFoundException('Załącznik nie znaleziony');
    }
    return att;
  }

  // ── Internals: required-attachment rule ──────────────────

  /**
   * Create-time rule: when `adr=true` there must be ≥1 uploaded `adr` file.
   * Throws 422 with a Polish message on violation.
   */
  private _assertRequiredAttachmentsOnCreate(
    dto: Pick<DriverCreateValues, 'adr'>,
    uploads: CategorizedUpload[],
  ): void {
    if (!dto.adr) return;
    if (!this._categoriesPresent(uploads).has('adr')) {
      throw new UnprocessableEntityException({
        violations: [ADR_ATTACHMENT_REQUIRED_MESSAGE],
      });
    }
  }

  /**
   * Update-time rule: the post-update attachment set (existing live − removed
   * + newly uploaded) must include an `adr` file when `adr` is true AFTER the
   * patch — unless the driver carries the `adrCertificateFile` mark (docs/37
   * §4.7: a data-fill mode driver must stay saveable; the mark goes once an
   * approved świadectwo exists or `adr` is off).
   */
  private _assertRequiredAttachmentsOnUpdate(
    existing: DriverRow,
    dto: UpdateDriverDto,
    uploads: CategorizedUpload[],
    removedIds: Set<string>,
  ): void {
    const nextAdr = dto.adr !== undefined ? dto.adr : existing.adr;
    if (!nextAdr) return;
    if (existing.pendingFields.includes('adrCertificateFile')) return;

    // Only approved, live files count (docs/30 §3 row 3).
    const survivingExisting = existing.attachments.filter(
      (a) => a.status === 'approved' && !removedIds.has(a.id),
    );
    const present = new Set<DriverAttachmentCategory>([
      ...survivingExisting.map((a) => a.category),
      ...this._categoriesPresent(uploads),
    ]);
    if (!present.has('adr')) {
      throw new UnprocessableEntityException({
        violations: [ADR_ATTACHMENT_REQUIRED_MESSAGE],
      });
    }
  }

  /** Set of attachment categories present among the uploaded files. */
  private _categoriesPresent(
    uploads: CategorizedUpload[],
  ): Set<DriverAttachmentCategory> {
    return new Set(uploads.map((u) => u.category));
  }

  // ── Internals: scoping / role checks ─────────────────────

  private async _allocateLoginSlug(
    firstName: string,
    lastName: string,
  ): Promise<string> {
    const base = buildLoginSlug(firstName, lastName);
    if (!(await this.drivers.existsLoginSlug(base))) return base;
    for (let i = 2; i <= MAX_SLUG_SUFFIX; i += 1) {
      const candidate = `${base}-${i}`;
      if (!(await this.drivers.existsLoginSlug(candidate))) return candidate;
    }
    throw new ConflictException(
      `Nie udało się wygenerować unikalnego slug-a dla "${firstName} ${lastName}"`,
    );
  }

  private async _resolveCarrierId(
    user: AuthUser,
    requested: string | undefined,
  ): Promise<string> {
    if (requested) return requested;
    // scope: a carrier defaults to its own carrier (Carrier.userId = user.sub);
    // staff must name one. Access to it is `_assertCarrierAccessibleForWrite`
    // (docs/25 §0).
    if (user.role === 'przewoznik') {
      const carrierId = await this.carriers.findIdByUserId(user.sub);
      if (!carrierId) {
        throw new UnprocessableEntityException(
          'Brak profilu przewoźnika dla bieżącego użytkownika',
        );
      }
      return carrierId;
    }
    throw new UnprocessableEntityException('Pole `carrierId` jest wymagane');
  }

  private async _assertCarrierAccessibleForWrite(
    user: AuthUser,
    carrierId: string,
  ): Promise<void> {
    // scope: writes only under a carrier the caller manages — admin any,
    // opiekun Carrier.opiekunId, przewoznik Carrier.userId; else 403 (docs/25 §0).
    if (user.role === 'admin') return;
    const carrier = await this.carriers.findById(carrierId);
    if (!carrier) throw new NotFoundException('Przewoźnik nie znaleziony');
    if (user.role === 'opiekun') {
      if (carrier.opiekunId !== user.sub) {
        throw new ForbiddenException('Nie masz uprawnień do tego przewoźnika');
      }
      return;
    }
    if (user.role === 'przewoznik') {
      if (carrier.userId !== user.sub) {
        throw new ForbiddenException('Nie masz uprawnień do tego przewoźnika');
      }
      return;
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  private async _scopeFilters(
    user: AuthUser,
    filters: DriverFilters,
  ): Promise<DriverFilters & { carrierIds?: string[] }> {
    // scope: which drivers a list returns — admin all, opiekun via
    // Carrier.opiekunId, przewoznik Carrier.userId; else 403 (docs/25 §0).
    if (user.role === 'admin') return filters;
    if (user.role === 'opiekun') {
      // Phase 5.1 — mirror VehiclesService._scopeFilters: opiekun no longer
      // needs to pass `carrierId`. Without one we narrow to the union of
      // their owned carriers' drivers; with one we verify it's in the union
      // (else 403) and keep the FK-indexed `carrierId =` path. Every owned
      // carrier — not a capped list page (docs/39 stage 0).
      const ownedIds = await this.carriers.listIdsForOpiekun(user.sub);
      if (filters.carrierId) {
        if (!ownedIds.includes(filters.carrierId)) {
          throw new ForbiddenException(
            'Nie masz uprawnień do tego przewoźnika',
          );
        }
        return filters;
      }
      return { ...filters, carrierIds: ownedIds };
    }
    if (user.role === 'przewoznik') {
      const carrierId = await this.carriers.findIdByUserId(user.sub);
      if (!carrierId) throw new ForbiddenException('Brak profilu przewoźnika');
      if (filters.carrierId && filters.carrierId !== carrierId) {
        throw new ForbiddenException('Nie masz uprawnień do tego przewoźnika');
      }
      return { ...filters, carrierId };
    }
    throw new ForbiddenException('Brak uprawnień');
  }

  // ── DTO mapping ──────────────────────────────────────────

  toDto(row: DriverRow): DriverDto {
    return {
      id: row.id,
      carrierId: row.carrierId,
      loginSlug: row.loginSlug,
      firstName: row.firstName,
      lastName: row.lastName,
      phone: row.phone,
      phone2: row.phone2,
      email: row.email,
      idDocumentNumber: row.idDocumentNumber,
      // Nullable per phase3_blocks_audit_revert.
      licenseExpiry: row.licenseExpiry
        ? row.licenseExpiry.toISOString().slice(0, 10)
        : null,
      notes: row.notes,
      active: row.active,
      adr: row.adr,
      nationality: row.nationality,
      languages: row.languages,
      adrClasses: row.adrClasses as DriverDto['adrClasses'],
      carrier: row.carrier,
      attachments: row.attachments.map((a) => driverRowAttachmentToDto(a)),
      // docs/36 §2 — the full marks (staff view); the routes a przewoźnik
      // reaches pass the DTO through `hidePendingFromCarrier` (decision 11).
      pendingFields: row.pendingFields,
      // docs/37 decision 7 — from the FULL marks, so it survives the blanking.
      departureBlocked: blocksDeparture(row.pendingFields),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** Polish 422 message for the missing required ADR-certificate attachment. */
const ADR_ATTACHMENT_REQUIRED_MESSAGE =
  'Wymagany skan świadectwa ADR gdy adr=true';

/** Maps a standalone attachment repo row to the public DTO (no storageKey). */
function attachmentRowToDto(row: DriverAttachmentRow): DriverAttachmentDto {
  return {
    id: row.id,
    driverId: row.driverId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}

/** Status + uploader of the files stored in one request (docs/30 §3 row 3). */
export interface UploadProvenance {
  status: DocumentStatus;
  uploadedById: string | null;
}

/** A categorized upload with the expiry of its form slot already resolved. */
type PlannedUpload = CategorizedUpload & { expiresAt: Date | null };

/**
 * Error fields for a structured log line. Nest's `Logger` takes ONE object
 * (`{ msg, ... }`); the pino-style `(obj, 'msg')` signature does not fit it
 * (2026-08-14 logging audit, item 21).
 */
function errorForLog(e: unknown): { name: string; message: string; stack?: string } {
  return e instanceof Error
    ? { name: e.name, message: e.message, stack: e.stack }
    : { name: 'NonError', message: String(e) };
}

/** Maps an included driver-row attachment to the public DTO (no storageKey). */
function driverRowAttachmentToDto(
  row: DriverRowAttachment,
): DriverAttachmentDto {
  return {
    id: row.id,
    driverId: row.driverId,
    category: row.category,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedById: row.uploadedById,
    createdAt: row.createdAt.toISOString(),
    ...documentLifecycleToDto(row),
  };
}
