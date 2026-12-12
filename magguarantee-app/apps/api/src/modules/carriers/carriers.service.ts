import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  CARRIER_ALREADY_ARCHIVED,
  CARRIER_ALREADY_ARCHIVED_MESSAGE,
  CARRIER_HAS_OPEN_WORK,
  CARRIER_HAS_OPEN_WORK_MESSAGE,
  CARRIER_HAS_REFERENCES,
  CARRIER_HAS_REFERENCES_MESSAGE,
  CARRIER_LOGIN_ARCHIVED,
  CARRIER_LOGIN_ARCHIVED_MESSAGE,
  CARRIER_NOT_ARCHIVED,
  CARRIER_NOT_ARCHIVED_MESSAGE,
  documentStatusForUploader,
  fillModeCreate,
  missingCarrierDocuments,
  type CarrierAttachmentCategory,
  type CarrierDto,
  type CarrierFilters,
  type CarrierHistory,
  type CarrierOpenWork,
  type CarrierRegistryKind,
  type CarrierWithTemporaryPasswordDto,
  type CreateCarrierDto,
  type CreateCarrierFillModeDto,
  type FillModeCreateValues,
  type MyCarrierDto,
  type UpdateCarrierDto,
} from '@magguarantee/shared';

import { AuditContext } from '../../common/audit';
import {
  isPrismaForeignKeyViolation,
  isPrismaUniqueViolation,
  uniqueViolationToConflict,
} from '../../common/errors/prisma-error';
import { pendingFieldsAfterSave } from '../../common/utils/pending-fields';
import { generateRandomPassword } from '../../common/utils/random-password';
import type { Env } from '../../config/env.schema';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { PasswordService } from '../auth/password.service';
import { VehicleGpsLinkService } from '../gps-devices/vehicle-gps-link.service';
import { MailService } from '../mail/mail.service';
import { UsersRepository } from '../users/users.repository';
import { CarrierAttachmentsService } from './carrier-attachments.service';
import {
  planCarrierDocumentsOnCreate,
  planCarrierDocumentsOnUpdate,
  type CarrierDocumentPlan,
} from './carrier-document-rules';
import type { CarrierFormFiles } from './carrier-form-files';
import {
  CarriersRepository,
  type CarrierArchiveRecord,
  type CarrierFleetCounts,
  type CarrierHistoryCounts,
  type CarrierOpenWorkRows,
  type CarrierOwnProfileRow,
  type CarrierRow,
} from './carriers.repository';

/**
 * A carrier create with every NOT NULL column filled — the strict DTO as is, or
 * a data-fill mode DTO after its placeholders (`fillModeCreate`). The strict
 * `CreateCarrierDto` is assignable to it.
 */
type CarrierCreateValues = FillModeCreateValues<'carrier', CreateCarrierFillModeDto>;

/** The categories of the company files a create request carries. */
function carrierFileCategories(
  registryKind: CarrierRegistryKind | undefined,
  files: CarrierFormFiles,
): CarrierAttachmentCategory[] {
  const out: CarrierAttachmentCategory[] = [];
  if (files.insurance) out.push('insurance');
  if (files.registry && registryKind !== undefined) out.push(registryKind);
  if (files.cabotageDeInsurance) out.push('cabotage_de_insurance');
  return out;
}

/**
 * Phase 2 carrier service.
 *
 * Per docs/03-roles.md:
 *  - admin can act on every carrier;
 *  - opiekun can act on carriers where `carrier.opiekunId === user.sub`
 *    (ownership enforced by `OpiekunOwnershipGuard` upstream — we only
 *    re-check on `list` because guards don't fire on collection routes).
 *  - pracownik is NOT permitted here per docs/03-roles.md#pracownik
 *    (narrow claims-only role — no carrier CRUD).
 *
 * Per docs/04-data-model.md `Carrier.opiekunId` MUST point to a `User` with
 * `role='opiekun'`. The service throws 422 on assignment otherwise.
 */
@Injectable()
export class CarriersService {
  private readonly logger = new Logger(CarriersService.name);

  constructor(
    private readonly carriers: CarriersRepository,
    private readonly users: UsersRepository,
    private readonly passwords: PasswordService,
    // Company documents of the multipart carrier form (docs/30 §5) — stage /
    // insert / discard + the registry-kind switch soft-delete.
    private readonly carrierFiles: CarrierAttachmentsService,
    // docs/31 §3 п. 28 — the soft-delete releases the fleet's GPS devices.
    private readonly gpsLink: VehicleGpsLinkService,
    // Optional so the unit tests keep constructing the service without a mail
    // stub — same convention as `UsersService`.
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly configService?: ConfigService<Env, true>,
  ) {}

  // ── Account lifecycle mail ───────────────────────────────

  /** Sign-in URL for account lifecycle emails (APP_URL root). */
  private loginUrl(): string {
    const appUrl =
      this.configService?.get('APP_URL', { infer: true }) ??
      'http://localhost:3000';
    return appUrl.replace(/\/$/, '');
  }

  /**
   * Fire-and-log account-lifecycle email — mirrors `UsersService.notifyAccount`.
   * Never throws into the caller: the DB mutation already committed, so a mail
   * hiccup must not fail the admin's action. No-op when MailService is absent
   * (unit tests).
   *
   * Carriers get the SAME lifecycle mails as internal users except
   * `account-deactivated` — deliberately not sent (decision 2026-07-30).
   */
  private notifyAccount(send: () => Promise<void>, context: string): void {
    if (!this.mailService) return;
    void send().catch((err) => {
      this.logger.warn({
        msg: `carrier account ${context} email failed`,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // ── List + read ──────────────────────────────────────────

  async list(
    user: AuthUser,
    filters: CarrierFilters,
  ): Promise<{ items: CarrierDto[]; nextCursor: string | null }> {
    // Per docs/03-roles.md opiekun sees only their carriers — enforce here
    // because the guard cannot fire without a per-row id.
    const effective: CarrierFilters = { ...filters };
    // scope: opiekun → own carriers (Carrier.opiekunId), admin → all, anyone
    // else 403 (docs/25 §0).
    if (user.role === 'opiekun') {
      effective.opiekunId = user.sub;
    } else if (user.role !== 'admin') {
      // Other roles (incl. pracownik per docs/03-roles.md#pracownik) have
      // no business listing carriers.
      throw new ForbiddenException('Brak uprawnień do listy przewoźników');
    }
    const rows = await this.carriers.list({
      opiekunId: effective.opiekunId,
      active: effective.active,
      archived: effective.archived,
      q: effective.q,
      onboardingComplete: effective.onboardingComplete,
      cursor: effective.cursor,
      limit: effective.limit,
    });
    const hasNext = rows.length > effective.limit;
    const page = hasNext ? rows.slice(0, effective.limit) : rows;
    // docs/39 §4.11 — the archive rows carry «kto i dlaczego»: one batched
    // audit read for the page; the live list needs none.
    const records =
      effective.archived === true
        ? await this.carriers.findArchiveRecords(page.map((r) => r.id))
        : new Map<string, CarrierArchiveRecord>();
    return {
      items: page.map((r) => this.toDto(r, records.get(r.id))),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * `GET /carriers/:id` — a live carrier (`archivedFleet: null`) or, since
   * docs/39 §4.11, an ARCHIVED one for the read-only card: with
   * `archivedAt` / `archivedBy` / `archiveReason` and the fleet archived
   * together with it (`archivedFleet`). Ownership is the guard's
   * (`@OpiekunOwns(..., { includeArchived: true })`).
   */
  async getById(id: string): Promise<CarrierDto> {
    const row = await this.carriers.findById(id);
    if (row) return { ...this.toDto(row), archivedFleet: null };
    const archived = await this.carriers.findArchivedById(id);
    if (!archived?.deletedAt) throw new NotFoundException('Przewoźnik nie znaleziony');
    const [records, fleet] = await Promise.all([
      this.carriers.findArchiveRecords([id]),
      this.carriers.findArchivedFleet(id, archived.deletedAt),
    ]);
    return { ...this.toDto(archived, records.get(id)), archivedFleet: fleet };
  }

  /**
   * `GET /carriers/me` (docs/42 stage 2, docs/14 §27.12) — «Moja firma»: the
   * caller's OWN carrier, narrow and read-only. Session-scoped — the carrier
   * comes from the JWT `sub`, never from the client. A caller without a
   * carrier gets the same 403 as every other carrier route.
   */
  async getMine(user: AuthUser): Promise<MyCarrierDto> {
    // scope: the caller's own carrier — Carrier.userId = user.sub; only a
    // przewoznik has one (docs/25 §0).
    if (user.role !== 'przewoznik') {
      throw new ForbiddenException('Wymaga konta przewoźnika');
    }
    const carrierId = await this.carriers.findIdByUserId(user.sub);
    const row = carrierId ? await this.carriers.findOwnProfile(carrierId) : null;
    if (!row) throw new ForbiddenException('Brak profilu przewoźnika');
    return toMyCarrierDto(row);
  }

  // ── Create ───────────────────────────────────────────────

  /**
   * Creates the carrier (user + carrier) together with its mandatory company
   * documents (docs/30 §3 rows 5–7, §5): the OCP file, the registry file of
   * `registryKind` and — with `cabotageDe` — the kabotaż DE insurance. The
   * rules run before any write; the files are staged in MinIO, then user +
   * carrier + attachment rows commit in ONE transaction; a failed write
   * removes the staged objects (compensation).
   */
  async create(
    user: AuthUser,
    dto: CreateCarrierDto,
    files: CarrierFormFiles = {},
  ): Promise<CarrierWithTemporaryPasswordDto> {
    return this._create(user, dto, files, { requireFiles: true, pendingFields: [] });
  }

  /**
   * `POST /carriers` while «Tryb uzupełniania danych» is active (docs/37
   * §4.3–4.4; the controller took the snapshot and parsed the relaxed body).
   * An empty pendable field gets its placeholder (`''`, `0`, the per-login
   * e-mail `brak+<login>@myfloat.invalid` for `User.email` and
   * `ordersEmail`) and its key in `pendingFields` (shared `fillModeCreate`).
   * The company files may all be missing — no mark, they show as
   * `missingDocuments` / `registry_unset`; a file that IS sent keeps its rules
   * (date, registry kind). No password mail reaches a placeholder address
   * (`MailService` drops `.invalid`, docs/36 §3.1 p. 13).
   */
  async createInFillMode(
    user: AuthUser,
    dto: CreateCarrierFillModeDto,
    files: CarrierFormFiles = {},
  ): Promise<CarrierWithTemporaryPasswordDto> {
    const { values, pendingFields } = fillModeCreate('carrier', dto, {
      fileCategories: carrierFileCategories(dto.registryKind, files),
    });
    AuditContext.setMetadata({ dataFillMode: true });
    return this._create(user, values, files, { requireFiles: false, pendingFields });
  }

  /** The common create of both modes — `values` has every NOT NULL column filled. */
  private async _create(
    user: AuthUser,
    dto: CarrierCreateValues,
    files: CarrierFormFiles,
    opts: { requireFiles: boolean; pendingFields: string[] },
  ): Promise<CarrierWithTemporaryPasswordDto> {
    const opiekunId = await this._resolveOpiekunId(user, dto.opiekunId);
    const plan = planCarrierDocumentsOnCreate(dto, files, { requireFiles: opts.requireFiles });

    const plain = dto.password ?? generateRandomPassword();
    const passwordHash = await this.passwords.hash(plain);
    // Pre-generated so the document objects can be staged under
    // `carriers/<id>/…` before the row exists.
    const carrierId = randomUUID();

    let row: CarrierRow;
    try {
      row = await this._writeWithDocuments(user, carrierId, plan, () =>
        this.carriers.create({
          id: carrierId,
          login: dto.login,
          email: dto.email,
          name: dto.name,
          company: dto.company ?? null,
          passwordHash,
          nip: dto.nip,
          vatId: dto.vatId,
          // Required post-phase3_blocks — Zod already enforced presence.
          contactPerson: dto.contactPerson,
          phone: dto.phone,
          ordersEmail: dto.ordersEmail,
          accountEur: dto.accountEur,
          accountPln: dto.accountPln ?? null,
          paymentTerms: dto.paymentTerms,
          insuranceValue: dto.insuranceValue,
          numberOfVehicle: dto.numberOfVehicle ?? null,
          companyAddress: dto.companyAddress,
          opiekunId,
          cabotageDe: dto.cabotageDe,
          registryKind: dto.registryKind ?? null,
          // Present iff the kind is `foreign` — the create schemas'
          // `carrierRegistryDetailsRefine` (docs/40).
          registryCountry: dto.registryCountry ?? null,
          registryDetails: dto.registryDetails ?? null,
          pendingFields: opts.pendingFields,
        }),
      );
    } catch (err) {
      // Only a unique violation is a "login / email taken" 409; a storage or
      // any other failure keeps its own status (no silent remapping).
      if (isPrismaUniqueViolation(err)) {
        throw await this._createConflict(err, dto.login);
      }
      throw err;
    }

    if (!dto.password) {
      this.logger.log({
        msg: 'carrier created with generated password',
        carrierId: row.id,
        login: row.login,
      });
    }

    // Credentials go to `User.email` (the login mailbox), NOT
    // `Carrier.ordersEmail` — the latter is the operational address for
    // zlecenia and may be a shared/company inbox (decision 2026-07-30).
    // Sent for admin-set passwords too, matching `UsersService.create`.
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountCreated(row.email, {
          name: row.name || row.login,
          loginName: row.login,
          temporaryPassword: plain,
          loginUrl: this.loginUrl(),
        }),
      'created',
    );

    return { ...this.toDto(row), temporaryPassword: plain };
  }

  // ── Update ───────────────────────────────────────────────

  /**
   * Updates the carrier. The document rules run only when a related field
   * changes (docs/30 §3 row 7, `planCarrierDocumentsOnUpdate`): a new
   * `registryKind` needs its file and soft-deletes the files of every other
   * kind; a `cabotageDe` switched on needs a file unless an approved one
   * exists. The foreign register's `registryCountry` / `registryDetails` are
   * judged by the final kind (docs/40) — leaving `foreign` clears both.
   * New files are staged in MinIO, then the carrier patch, the soft-delete and
   * the attachment rows commit in ONE transaction (compensation on failure).
   */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateCarrierDto,
    files: CarrierFormFiles = {},
  ): Promise<CarrierDto> {
    const existing = await this.carriers.findById(id);
    if (!existing) throw new NotFoundException('Przewoźnik nie znaleziony');

    // Stash the pre-mutation row so the audit interceptor can compute a diff
    // on commit. Trimming to the after-shape is done in the interceptor —
    // here we just hand off the full repo row.
    AuditContext.setBefore(this.toDto(existing));

    const opiekunPatch =
      dto.opiekunId !== undefined
        ? await this._resolveOpiekunPatch(user, dto.opiekunId)
        : undefined;
    const plan = planCarrierDocumentsOnUpdate(existing, dto, files);
    // docs/36 §3.1 p. 11 — the marks this save clears, from the parsed DTO
    // (the controller already coerced the multipart parts). Written in the
    // carrier UPDATE of the same transaction as `User.email`, whose mark lives
    // on the carrier row; left out when nothing changed. A partial save is
    // fine (decision 9): the other marks stay.
    const pendingFields = pendingFieldsAfterSave('carrier', existing.pendingFields, dto);

    try {
      const row = await this._writeWithDocuments(user, id, plan, () =>
        this.carriers.update(id, {
          ...this._buildUpdatePatch(dto, opiekunPatch),
          // The foreign register's columns — from the plan, never straight
          // from the DTO (a kind switch away from `foreign` nulls both).
          ...plan.registryDetails,
          ...(pendingFields !== undefined ? { pendingFields } : {}),
        }),
      );
      return this.toDto(row);
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw this.translateUserUniqueViolation(err);
      }
      throw err;
    }
  }

  /**
   * PATCH semantics: omit means "do not touch". Some PATCH fields tolerate an
   * explicit null in the schema but not for the post-phase3_blocks NOT NULL
   * columns — for those we drop null silently here so the column never sees
   * null, even if a stale client sent one.
   */
  private _buildUpdatePatch(
    dto: UpdateCarrierDto,
    opiekunPatch: { opiekunId: string } | undefined,
  ): Parameters<CarriersRepository['update']>[1] {
    return {
      ...(dto.email !== undefined ? { email: dto.email } : {}),
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.company !== undefined ? { company: dto.company } : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
      ...(dto.nip !== undefined ? { nip: dto.nip } : {}),
      ...(dto.vatId !== undefined ? { vatId: dto.vatId } : {}),
      ...(dto.contactPerson !== undefined && dto.contactPerson !== null
        ? { contactPerson: dto.contactPerson }
        : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
      ...(dto.ordersEmail !== undefined && dto.ordersEmail !== null
        ? { ordersEmail: dto.ordersEmail }
        : {}),
      ...(dto.accountEur !== undefined && dto.accountEur !== null
        ? { accountEur: dto.accountEur }
        : {}),
      ...(dto.accountPln !== undefined
        ? { accountPln: dto.accountPln }
        : {}),
      ...(dto.paymentTerms !== undefined && dto.paymentTerms !== null
        ? { paymentTerms: dto.paymentTerms }
        : {}),
      ...(dto.insuranceValue !== undefined
        ? { insuranceValue: dto.insuranceValue }
        : {}),
      ...(dto.cabotageDe !== undefined ? { cabotageDe: dto.cabotageDe } : {}),
      ...(dto.registryKind !== undefined
        ? { registryKind: dto.registryKind }
        : {}),
      ...(dto.numberOfVehicle !== undefined
        ? { numberOfVehicle: dto.numberOfVehicle }
        : {}),
      ...(dto.companyAddress !== undefined && dto.companyAddress !== null
        ? { companyAddress: dto.companyAddress }
        : {}),
      ...(opiekunPatch !== undefined ? opiekunPatch : {}),
    };
  }

  /**
   * Stages the planned document files in MinIO (outside any transaction),
   * then runs `write` + the registry soft-delete + the attachment inserts in
   * ONE transaction and re-reads the carrier inside it (so `missingDocuments`
   * reflects the new files). Any failure removes the staged objects.
   * Files from the carrier form are staff uploads → `approved`
   * (`documentStatusForUploader`; `carriers.write` is never a przewoznik's).
   */
  private async _writeWithDocuments(
    user: AuthUser,
    carrierId: string,
    plan: CarrierDocumentPlan,
    write: () => Promise<CarrierRow>,
  ): Promise<CarrierRow> {
    const staged = await this.carrierFiles.stageFiles(carrierId, plan.files);
    try {
      return await this.carriers.transaction(async () => {
        const row = await write();
        const kindSwitched = plan.softDeleteCategories.length > 0;
        if (kindSwitched) {
          const removed = await this.carrierFiles.softDeleteCategories(
            carrierId,
            plan.softDeleteCategories,
          );
          AuditContext.setMetadata({
            registryFilesRemoved: { categories: plan.softDeleteCategories, count: removed },
          });
        }
        if (staged.length === 0 && !kindSwitched) return row;
        await this.carrierFiles.insertStaged(carrierId, staged, {
          status: documentStatusForUploader(user.role),
          uploadedById: user.sub,
        });
        return (await this.carriers.findById(carrierId)) ?? row;
      });
    } catch (err) {
      await this.carrierFiles.discardStaged(staged);
      throw err;
    }
  }

  /**
   * Map Prisma's `users` unique-constraint failure to a per-field 409 message.
   * `meta.target` carries the field that collided — we surface it directly so
   * the UI can show "Email jest już zajęty" instead of the generic
   * "Login lub email są już zajęte". Falls back to the generic message for
   * any other unique constraint or non-Prisma error.
   */
  private translateUserUniqueViolation(err: unknown): ConflictException {
    if (!isPrismaUniqueViolation(err)) {
      return uniqueViolationToConflict(err, 'Login lub email są już zajęte');
    }
    const fields = uniqueTargetFields(err);
    if (fields.includes('login')) {
      return new ConflictException('Login jest już zajęty');
    }
    if (fields.includes('email')) {
      return new ConflictException('Email jest już zajęty');
    }
    return uniqueViolationToConflict(err, 'Login lub email są już zajęte');
  }

  /**
   * The 409 of a create that hit a `users` unique constraint. docs/39 §4.9 —
   * the archive keeps the login taken (`users_login_key` counts soft-deleted
   * users), so a login of an ARCHIVED carrier names the way out
   * (`CARRIER_LOGIN_ARCHIVED`: restore it or delete it for good); any other
   * holder keeps «Login jest już zajęty». Runs after the create transaction
   * rolled back (`manualTransaction`) — the read goes to the root client.
   */
  private async _createConflict(err: unknown, login: string): Promise<ConflictException> {
    const conflict = this.translateUserUniqueViolation(err);
    if (!isPrismaUniqueViolation(err) || !uniqueTargetFields(err).includes('login')) {
      return conflict;
    }
    if (!(await this.carriers.isLoginOfArchivedCarrier(login))) return conflict;
    return new ConflictException({
      code: CARRIER_LOGIN_ARCHIVED,
      message: CARRIER_LOGIN_ARCHIVED_MESSAGE,
      extensions: { code: CARRIER_LOGIN_ARCHIVED },
    });
  }

  async deactivate(id: string): Promise<CarrierDto> {
    const existing = await this.carriers.findById(id);
    if (!existing) throw new NotFoundException('Przewoźnik nie znaleziony');
    if (!existing.active) {
      throw new ConflictException('Przewoźnik jest już nieaktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.carriers.setActive(id, false);
    return this.toDto(row);
  }

  async reactivate(id: string): Promise<CarrierDto> {
    const existing = await this.carriers.findById(id);
    if (!existing) throw new NotFoundException('Przewoźnik nie znaleziony');
    if (existing.active) {
      throw new ConflictException('Przewoźnik jest już aktywny');
    }
    AuditContext.setBefore(this.toDto(existing));
    const row = await this.carriers.setActive(id, true);
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountReactivated(row.email, {
          name: row.name || row.login,
          loginName: row.login,
          loginUrl: this.loginUrl(),
        }),
      'reactivated',
    );
    return this.toDto(row);
  }

  async resetPassword(id: string): Promise<CarrierWithTemporaryPasswordDto> {
    const existing = await this.carriers.findById(id);
    if (!existing) throw new NotFoundException('Przewoźnik nie znaleziony');
    AuditContext.setBefore(this.toDto(existing));
    const plain = generateRandomPassword();
    const passwordHash = await this.passwords.hash(plain);
    const row = await this.carriers.update(id, { passwordHash });
    this.logger.log({
      msg: 'carrier password reset',
      carrierId: id,
      login: row.login,
    });
    this.notifyAccount(
      () =>
        this.mailService!.enqueueAccountPasswordReset(row.email, {
          name: row.name || row.login,
          loginName: row.login,
          temporaryPassword: plain,
          loginUrl: this.loginUrl(),
        }),
      'password reset',
    );
    return { ...this.toDto(row), temporaryPassword: plain };
  }

  // ── Archive (docs/39 §4.2–4.6) ───────────────────────────

  /**
   * «Archiwizuj» — `POST /carriers/:id/archive` and, until stage 4 of docs/39,
   * `DELETE /carriers/:id` (one logic, one cascade). In the `@Audit`
   * transaction:
   *   1. 409 `CARRIER_HAS_OPEN_WORK` while the carrier has a live wyjazd in
   *      `zgloszony` / `gotowy` / `w_trasie` or a live wniosek in
   *      `NA_WERYFIKACJI` / `REKLAMACJA` / `OCZEKUJE_NA_AUTORYZACJE` — the
   *      lists ride `extensions` (§4.2);
   *   2. the cascade (`CarriersRepository.archive`, ONE timestamp): the fleet
   *      gets only `deletedAt` (its `active` stays), pending planista
   *      transfers are cancelled by `actor`, the carrier and its User get
   *      `deletedAt`, the User `active = false` (§4.5);
   *   3. the GPS devices mounted in the fleet return to `wolny` (docs/31 §3
   *      п. 28, stamped by `actor`) — after the fleet UPDATE, keeping the
   *      vehicle → device lock order.
   * Audit: `before` = the live DTO; `metadata` = `reason` (when given),
   * `archivedFleet` counts, `releasedGpsDevices` (`[]` when none). No mail to
   * the carrier. Answers the archived carrier.
   */
  async archive(id: string, actor: AuthUser, reason?: string): Promise<CarrierDto> {
    const existing = await this.carriers.findById(id);
    if (!existing) throw await this._missingForArchive(id);
    await this._assertNoOpenWork(id);
    // The pre-mutation row — the audit row carries the carrier's identity and
    // the diff (`archivedAt` null → set).
    AuditContext.setBefore(this.toDto(existing));
    const now = new Date();
    const fleet = await this.carriers.archive(id, actor.sub, now);
    if (!fleet) throw new NotFoundException('Przewoźnik nie znaleziony');
    const released = await this.gpsLink.releaseForDeletedCarrier(id, actor.sub);
    AuditContext.setMetadata({
      ...(reason ? { reason } : {}),
      archivedFleet: fleet,
      releasedGpsDevices: released.map((d) => ({ id: d.id, number: d.number, plateNumber: d.plateNumber })),
    });
    const row = (await this.carriers.findArchivedById(id)) ?? { ...existing, deletedAt: now };
    return this.toDto(row, {
      by: { id: actor.sub, login: actor.login, name: actor.name || null },
      reason: reason ?? null,
    });
  }

  /**
   * «Przywróć» — `POST /carriers/:id/restore` (docs/39 §4.6). 409
   * `CARRIER_NOT_ARCHIVED` for a live carrier, 404 for a missing one. Clears
   * `deletedAt` on the carrier, re-opens its User (`deletedAt = null`,
   * `active = true`) and brings back exactly the vehicles / drivers / trailers
   * archived WITH it (`deletedAt` equal to the carrier's) — rows deleted one by
   * one earlier stay deleted, `active` of the fleet is left as is. GPS is not
   * re-mounted, cancelled transfers are not revived, the password is not
   * changed. Audit: `before` = the archived DTO, `metadata.restoredFleet` =
   * the counts. The «konto przywrócone» mail (`enqueueAccountReactivated`,
   * dropped for a `…@myfloat.invalid` placeholder by `MailService`) is
   * enqueued only after the commit (`AuditContext.afterCommit`).
   */
  async restore(id: string): Promise<CarrierDto> {
    const archived = await this.carriers.findArchivedById(id);
    if (!archived) throw await this._missingForRestore(id);
    const records = await this.carriers.findArchiveRecords([id]);
    AuditContext.setBefore(this.toDto(archived, records.get(id)));
    const fleet = await this.carriers.restore(id);
    if (!fleet) throw new NotFoundException('Przewoźnik nie znaleziony');
    AuditContext.setMetadata({ restoredFleet: fleet });
    const row = await this.carriers.findById(id);
    if (!row) throw new NotFoundException('Przewoźnik nie znaleziony');
    AuditContext.afterCommit(() =>
      this.notifyAccount(
        () =>
          this.mailService!.enqueueAccountReactivated(row.email, {
            name: row.name || row.login,
            loginName: row.login,
            loginUrl: this.loginUrl(),
          }),
        'restored',
      ),
    );
    return this.toDto(row);
  }

  /** 409 `CARRIER_HAS_OPEN_WORK` with both lists, or nothing (docs/39 §4.2). */
  private async _assertNoOpenWork(id: string): Promise<void> {
    const work = await this.carriers.findOpenWork(id);
    if (work.delegations.length === 0 && work.claims.length === 0) return;
    throw new ConflictException({
      code: CARRIER_HAS_OPEN_WORK,
      message: CARRIER_HAS_OPEN_WORK_MESSAGE,
      extensions: openWorkExtensions(work),
    });
  }

  /** Archive of a non-live carrier: 409 when it is archived already, else 404. */
  private async _missingForArchive(id: string): Promise<ConflictException | NotFoundException> {
    if (await this.carriers.findArchivedById(id)) {
      return new ConflictException({
        code: CARRIER_ALREADY_ARCHIVED,
        message: CARRIER_ALREADY_ARCHIVED_MESSAGE,
        extensions: { code: CARRIER_ALREADY_ARCHIVED },
      });
    }
    return new NotFoundException('Przewoźnik nie znaleziony');
  }

  /** Restore of a non-archived carrier: 409 when it is live, else 404. */
  private async _missingForRestore(id: string): Promise<ConflictException | NotFoundException> {
    if (await this.carriers.findById(id)) {
      return new ConflictException({
        code: CARRIER_NOT_ARCHIVED,
        message: CARRIER_NOT_ARCHIVED_MESSAGE,
        extensions: { code: CARRIER_NOT_ARCHIVED },
      });
    }
    return new NotFoundException('Przewoźnik nie znaleziony');
  }

  /**
   * «Usuń trwale» — `DELETE /carriers/:id/hard` (admin, `carriers.delete`;
   * docs/39 §3 decision 5, §4.1). A carrier WITHOUT history, live or
   * archived, goes for good with its fleet, its files and its login. In the
   * `@Audit` transaction:
   *   1. the carrier's vehicle rows, then its row are locked
   *      (`lockForHardDelete`; 404 when there is no row) — a concurrent
   *      wyjazd / wniosek / mount waits for this transaction;
   *   2. 409 `CARRIER_HAS_REFERENCES` with the counts while it has ANY wyjazd,
   *      wniosek or guarantee idle episode, soft-deleted ones included — such
   *      a carrier can only be archived;
   *   3. the MinIO keys of every attachment row of the carrier and its fleet
   *      are read (soft-deleted ones too) — the rows go by cascade;
   *   4. the GPS devices mounted in its fleet return to `wolny`, stamped by
   *      `actor` (`gps_devices.vehicleId` is RESTRICT; an archived carrier
   *      released them already → `[]`);
   *   5. `CarriersRepository.purge` — assignments, transfers, fleet, carrier,
   *      User (the login is free again).
   * The objects leave MinIO only after the commit (`AuditContext.afterCommit`),
   * best effort. Audit: `before` = the DTO (live or archived); `metadata` =
   * `reason`, `deletedFleet`, `releasedGpsDevices`, `deletedFiles` (objects).
   */
  async hardDelete(id: string, actor: AuthUser, reason: string): Promise<void> {
    if (!(await this.carriers.lockForHardDelete(id))) {
      throw new NotFoundException('Przewoźnik nie znaleziony');
    }
    const before = await this._hardDeleteSnapshot(id);
    const history = await this.carriers.countHistory(id);
    if (history.delegations + history.claims + history.episodes > 0) {
      throw historyConflict(history);
    }
    AuditContext.setBefore(before);
    const storageKeys = await this.carriers.listStorageKeys(id);
    const released = await this.gpsLink.releaseForDeletedCarrier(id, actor.sub);
    const fleet = await this._purge(id, history);
    AuditContext.setMetadata({
      reason,
      deletedFleet: fleet,
      releasedGpsDevices: released.map((d) => ({ id: d.id, number: d.number, plateNumber: d.plateNumber })),
      deletedFiles: storageKeys.length,
    });
    if (storageKeys.length > 0) {
      AuditContext.afterCommit(() => {
        // Never rejects — each failed object is logged inside.
        void this.carrierFiles.removeStoredObjects(storageKeys, { carrierId: id });
      });
    }
  }

  /** The audit `before` of «Usuń trwale»: the live DTO, or the archived one with «kto i dlaczego». */
  private async _hardDeleteSnapshot(id: string): Promise<CarrierDto> {
    const row = await this.carriers.findById(id);
    if (row) return this.toDto(row);
    const archived = await this.carriers.findArchivedById(id);
    if (!archived) throw new NotFoundException('Przewoźnik nie znaleziony');
    const records = await this.carriers.findArchiveRecords([id]);
    return this.toDto(archived, records.get(id));
  }

  /**
   * `CarriersRepository.purge` with its belt: a P2003 means a reference the
   * history count does not know (the row locks rule out a race) — logged and
   * answered with the same 409, the transaction rolls back.
   */
  private async _purge(id: string, history: CarrierHistoryCounts): Promise<CarrierFleetCounts> {
    let fleet: CarrierFleetCounts | null;
    try {
      fleet = await this.carriers.purge(id);
    } catch (err) {
      if (!isPrismaForeignKeyViolation(err)) throw err;
      this.logger.warn({
        msg: 'carrier hard-delete refused by a foreign key the history check does not cover',
        carrierId: id,
        error: err instanceof Error ? err.message : String(err),
      });
      throw historyConflict(history);
    }
    if (!fleet) throw new NotFoundException('Przewoźnik nie znaleziony');
    return fleet;
  }

  /**
   * Cheap completeness check used as the seam for a future
   * `@RequiresCompleteOnboarding()` guard. The guard's expected shape is:
   *   - extract `carrierId` from `req.user` (or the request),
   *   - call this helper,
   *   - throw 403 if it returns false.
   *
   * Today there are no callers — this is intentionally a 3-line method so
   * the guard slot has a stable, one-line dependency. The composite rule
   * lives in exactly one place (the `_count` filter + `toDto` mapping) so
   * the guard cannot drift from the DTO.
   *
   * Returns `false` for missing carriers (defensive — a guard hitting a
   * deleted carrier should not be granted access).
   */
  async isCarrierOnboardingComplete(carrierId: string): Promise<boolean> {
    const row = await this.carriers.findById(carrierId);
    if (!row) return false;
    return (
      row.counts.vehicles > 0 &&
      row.counts.trailers > 0 &&
      row.counts.drivers > 0
    );
  }

  // ── Internals ────────────────────────────────────────────

  private async _resolveOpiekunId(
    user: AuthUser,
    requested: string | undefined,
  ): Promise<string> {
    // scope: an opiekun creates carriers only under himself (Carrier.opiekunId =
    // user.sub); any other caller — today only admin reaches here — names the
    // opiekun freely (docs/25 §0, R4).
    // Opiekun callers: default to themselves if no opiekunId provided; if
    // they specify a different one, reject — they cannot reassign.
    if (user.role === 'opiekun') {
      if (requested && requested !== user.sub) {
        throw new ForbiddenException(
          'Opiekun może utworzyć przewoźnika tylko pod sobą',
        );
      }
      return user.sub;
    }
    // Carrier.opiekunId is NOT NULL since the phase-2 migration. The schema
    // makes it required, but this branch defends against any legacy caller
    // (e.g. seed scripts) that bypasses the Zod pipe.
    if (!requested) {
      throw new UnprocessableEntityException(
        'Pole `opiekunId` jest wymagane',
      );
    }
    await this._assertIsOpiekun(requested);
    return requested;
  }

  private async _resolveOpiekunPatch(
    user: AuthUser,
    requested: string | undefined,
  ): Promise<{ opiekunId: string } | undefined> {
    // The schema strips `null` from the optional UUID via emptyStringToUndefined,
    // so we only ever see a string or undefined here. `undefined` means "do
    // not touch"; the carriers.service caller passes us only strings.
    if (requested === undefined) return undefined;
    // scope: an opiekun may (re)assign only himself as Carrier.opiekunId; any
    // other caller — today only admin — assigns freely (docs/25 §0, R4).
    if (user.role === 'opiekun' && requested !== user.sub) {
      throw new ForbiddenException(
        'Opiekun nie może przypisać innego opiekuna',
      );
    }
    await this._assertIsOpiekun(requested);
    return { opiekunId: requested };
  }

  private async _assertIsOpiekun(userId: string): Promise<void> {
    const target = await this.users.findById(userId);
    if (!target) {
      throw new UnprocessableEntityException(
        'Wskazany opiekun nie istnieje',
      );
    }
    if (target.role !== 'opiekun') {
      throw new UnprocessableEntityException(
        'Wskazany użytkownik nie ma roli opiekun',
      );
    }
    if (!target.active) {
      throw new UnprocessableEntityException(
        'Wskazany opiekun jest nieaktywny',
      );
    }
  }

  // ── DTO mapping ──────────────────────────────────────────

  toDto(row: CarrierRow, archive?: CarrierArchiveRecord): CarrierDto {
    // Derive the onboarding block from the live counts surfaced by the repo
    // (`_count.{vehicles,trailers,drivers}` filtered to active + not soft-
    // deleted). Single source of truth — both the booleans and the composite
    // `isComplete` flag are computed here, so clients never re-derive.
    const hasVehicle = row.counts.vehicles > 0;
    const hasTrailer = row.counts.trailers > 0;
    const hasDriver = row.counts.drivers > 0;
    const isComplete = hasVehicle && hasTrailer && hasDriver;
    return {
      id: row.id,
      userId: row.userId,
      login: row.login,
      email: row.email,
      name: row.name,
      company: row.company,
      active: row.active,
      nip: row.nip,
      vatId: row.vatId,
      contactPerson: row.contactPerson,
      phone: row.phone,
      ordersEmail: row.ordersEmail,
      accountEur: row.accountEur,
      accountPln: row.accountPln,
      paymentTerms: row.paymentTerms,
      insuranceValue: row.insuranceValue,
      numberOfVehicle: row.numberOfVehicle,
      companyAddress: row.companyAddress,
      cabotageDe: row.cabotageDe,
      registryKind: row.registryKind,
      registryCountry: row.registryCountry,
      registryDetails: row.registryDetails,
      // One calculation for the form, the card and the list (docs/14 §19.3);
      // the row carries only approved, live files.
      missingDocuments: missingCarrierDocuments({
        registryKind: row.registryKind,
        cabotageDe: row.cabotageDe,
        files: row.approvedDocuments,
      }),
      onboarding: { hasVehicle, hasTrailer, hasDriver, isComplete },
      // docs/36 §2 — the carrier's own marks + how many of its active, live
      // vehicles / trailers / drivers hold marks. Unscrubbed: every route that
      // answers a CarrierDto needs `carriers.read` / `carriers.write`, which a
      // przewoźnik never holds — by role or per user (`GRANTABLE_EXTRA`) — so
      // decision 11 has nothing to hide here.
      pendingFields: row.pendingFields,
      pendingFleet: row.pendingFleet,
      opiekunId: row.opiekunId,
      opiekun: row.opiekun,
      // docs/39 §4.6, §4.11 — `null` on a live carrier. `by` / `reason` come
      // from the archive's audit row, looked up only by the archive reads.
      archivedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      archivedBy: row.deletedAt ? (archive?.by ?? null) : null,
      archiveReason: row.deletedAt ? (archive?.reason ?? null) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/**
 * «Moja firma» wire shape. The opiekun is `null` when his account is
 * deactivated or soft-deleted — no fallback address (owner decision Y6).
 */
function toMyCarrierDto(row: CarrierOwnProfileRow): MyCarrierDto {
  const opiekun = row.opiekun;
  return {
    company: row.company,
    name: row.name,
    nip: row.nip,
    vatId: row.vatId,
    companyAddress: row.companyAddress,
    registryKind: row.registryKind,
    registryCountry: row.registryCountry,
    registryDetails: row.registryDetails,
    contactPerson: row.contactPerson,
    phone: row.phone,
    email: row.email,
    ordersEmail: row.ordersEmail,
    accountEur: row.accountEur,
    accountPln: row.accountPln,
    insuranceValue: row.insuranceValue,
    fleet: row.fleet,
    pendingFields: row.pendingFields,
    pendingFleet: row.pendingFleet,
    opiekun:
      opiekun && opiekun.active && opiekun.deletedAt === null
        ? { name: opiekun.name, email: opiekun.email }
        : null,
  };
}

/** The column(s) a P2002 names in `meta.target` (a list, one string, or none). */
function uniqueTargetFields(err: { meta?: { target?: string[] | string } }): string[] {
  const target = err.meta?.target;
  return Array.isArray(target) ? target : target ? [target] : [];
}

/**
 * The 409 of «Usuń trwale» for a carrier with history (docs/39 §4.1): the code
 * top-level and in the RFC-7807 `extensions`, next to the counts — the
 * envelope of `CARRIER_HAS_OPEN_WORK`. Published in docs/13#carriers.
 */
function historyConflict(history: CarrierHistoryCounts): ConflictException {
  const extensions: CarrierHistory = {
    code: CARRIER_HAS_REFERENCES,
    delegations: history.delegations,
    claims: history.claims,
    episodes: history.episodes,
  };
  return new ConflictException({
    code: CARRIER_HAS_REFERENCES,
    message: CARRIER_HAS_REFERENCES_MESSAGE,
    extensions,
  });
}

/** The open work of the 409 `CARRIER_HAS_OPEN_WORK` on the wire (ISO dates). */
function openWorkExtensions(work: CarrierOpenWorkRows): CarrierOpenWork {
  return {
    code: CARRIER_HAS_OPEN_WORK,
    delegations: work.delegations.map((d) => ({
      id: d.id,
      status: d.status,
      plateNumber: d.plateNumber,
      sideNumber: d.sideNumber,
      departureAt: d.departureAt.toISOString(),
    })),
    claims: work.claims,
  };
}
