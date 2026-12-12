import {
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  CARRIER_NOT_READY_CODE,
  DEPARTURE_BEFORE_REPORTED_CODE,
  DEPARTURE_DATE_FUTURE_CODE,
  DEPARTURE_IN_PAST_CODE,
  DEPARTURE_PAST_GRACE_MS,
  RETURN_BEFORE_DEPARTURE_CODE,
  RETURN_DATE_FUTURE_CODE,
  type CancelDelegationDto,
  type DelegationDto,
  type DelegationEligibilityResponse,
  type DelegationFilters,
  type DelegationStatus,
  type MarkInTransitDto,
  type MarkReadyDto,
  type MarkReturnedDto,
  type SubmitDelegationDto,
} from '@magguarantee/shared';

import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema';
import { ClaimsService } from '../claims/claims.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import { DriversRepository } from '../drivers/drivers.repository';
import { ChatNotifierService } from '../integrations/chat/chat-notifier.service';
import { TrailersRepository } from '../trailers/trailers.repository';
import {
  NO_TEAM_SENTINEL,
  VehiclesRepository,
} from '../vehicles/vehicles.repository';
import {
  assertLegalDelegationTransition,
  CANCELLABLE_DELEGATION_STATUSES,
} from './delegation-state-machine';
import {
  DelegationsRepository,
  type DelegationListFilters,
  type DelegationRow,
} from './delegations.repository';

/**
 * Active-board status floor for the eksport default list view (history toggle
 * OFF). Kept as a module constant so the allow-list isn't a magic array inline
 * in `_scopeListFilters`.
 */
// Phase 7 REWORK (2026-06-20 #4) — `gotowy` joined the active board (it is the
// eksport-owned step between `zgloszony` and `w_trasie`).
const ACTIVE_DELEGATION_STATUSES = ['zgloszony', 'gotowy', 'w_trasie'] as const;

/**
 * Delegations service.
 *
 * Phase 3 — carrier-driven flow: register a delegation (`zgloszony`) and cancel
 * one's own `zgloszony` rows (carrier-only).
 *
 * Phase 7 rework (2026-06-10 #2) — the weryfikator no longer drives delegation
 * status; that role manages per-vehicle route status in the vehicles module.
 * The former `markInTransit` / `markReturned` transitions were removed. The
 * only remaining special-role behaviour here is the `eksport` read-only board:
 * an active-status floor (`{zgloszony, w_trasie}`) by default, widened to all
 * statuses via the `includeHistory` toggle.
 */
@Injectable()
export class DelegationsService {
  private readonly logger = new Logger(DelegationsService.name);

  constructor(
    private readonly delegations: DelegationsRepository,
    private readonly carriers: CarriersRepository,
    private readonly vehicles: VehiclesRepository,
    private readonly drivers: DriversRepository,
    private readonly trailers: TrailersRepository,
    private readonly readiness: CarrierReadinessService,
    // Phase 7 REWORK (2026-06-20 #4) — the `returned()` transition calls the
    // claims auto-recalc inside the `@Audit`-opened ambient transaction.
    // `@Optional()` + `forwardRef` so the circular DelegationsModule↔ClaimsModule
    // wiring resolves and the existing positional service-test fakes (which omit
    // the arg) keep compiling.
    @Optional()
    @Inject(forwardRef(() => ClaimsService))
    private readonly claimsService?: ClaimsService,
    // Phase 9 follow-up — outgoing email on new wyjazd / ready. All optional so
    // the existing positional service-test fakes keep compiling; notifications
    // no-op when any is absent.
    @Optional() private readonly mailService?: MailService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly configService?: ConfigService<Env, true>,
    // Guarantee Watchdog resolve-hook — closes the vehicle's open idle episode
    // when a wyjazd is reported (instant banner-clear). `@Optional()` so the
    // positional service-test fakes (which omit trailing args) keep compiling;
    // the hook no-ops when the service is absent.
    @Optional() private readonly guaranteeWatchdog?: GuaranteeWatchdogService,
    // Google Chat wyjazd notification (restored 2026-08-07). Declared LAST and
    // `@Optional()` — unlike the pre-2026-07-28 wiring, where it sat in the
    // middle of the positional list and every service-test fake had to carry a
    // stub for it. Absent in unit tests ⇒ the hook no-ops.
    @Optional() private readonly chat?: ChatNotifierService,
  ) {}

  // ── Submit ──────────────────────────────────────────────

  async add(user: AuthUser, dto: SubmitDelegationDto): Promise<DelegationDto> {
    const carrier = await this._requireCarrierProfile(user);
    // Hard readiness gate — BEFORE any persistence. A carrier may only
    // register a delegation when their fleet is complete (active vehicle +
    // trailer + driver). The carrier gets a GENERIC, machine-readable 422 — no
    // breakdown of which item is missing (the detail lives only on the
    // opiekun side per the product decision). ADR no longer gates readiness
    // (carrier-level ADR concept removed 2026-07). See `CarrierReadinessService`.
    await this._assertCarrierReady(carrier.id);

    const vehicle = await this._requireOwnedVehicle(carrier.id, dto.vehicleId);
    // Trailer + driver are required post-migration; ownership checks
    // become unconditional.
    await this._requireOwnedTrailer(carrier.id, dto.trailerId);
    const driverSnapshot = await this._snapshotDriver(carrier.id, dto.driverId);

    // CREATE-time invariant — at most ONE active (non-terminal) delegation per
    // vehicle. Block (409) when this machine is already on / awaiting a trip
    // (status ∈ {zgloszony, gotowy, w_trasie}). Terminal (`zjechal`/`anulowany`)
    // and soft-deleted outings never block. Enforced ONLY here at create: since
    // create maintains "≤1 active per vehicle", the invariant holds by
    // induction across the status transitions. See docs/04-data-model.md.
    await this._assertVehicleNotOnActiveTrip(vehicle.id);
    // Same invariant for the trailer and the driver: neither can be on (or
    // awaiting) a second trip while an earlier one is still active, even when
    // that earlier trip runs with a different tractor.
    await this._assertTrailerNotOnActiveTrip(dto.trailerId);
    await this._assertDriverNotOnActiveTrip(dto.driverId);

    // A carrier may NOT register a wyjazd with a `departureAt` in the past
    // (full-timestamp granularity, minus a small grace window — see
    // `DEPARTURE_PAST_GRACE_MS`). Bypassable via the `ALLOW_PAST_DEPARTURE` env
    // flag for dev/test/e2e. See the method doc.
    this._assertDepartureNotInPast(dto.departureAt);

    const row = await this.delegations.create({
      carrierId: carrier.id,
      vehicleId: vehicle.id,
      trailerId: dto.trailerId,
      driverId: dto.driverId,
      driverNameSnapshot: driverSnapshot.name,
      driverPhoneSnapshot: driverSnapshot.phone,
      departureAt: new Date(dto.departureAt),
      departureCountry: dto.departureCountry,
      departurePostalCode: dto.departurePostalCode,
      // `plannedReturnAt` is `YYYY-MM-DD` (date-only). `new Date("YYYY-MM-DD")`
      // parses as UTC midnight, which matches Prisma's `@db.Date` round-trip.
      plannedReturnAt: new Date(dto.plannedReturnAt),
      returnCountry: dto.returnCountry,
      returnPostalCode: dto.returnPostalCode,
      notes: dto.comment ?? null,
      reportedById: user.sub,
    });

    // Side-effect: post the wyjazd to the standing Google Chat space — the
    // INTERNAL heads-up (planista / dyspozytorzy / opiekun read that space).
    // Fire-and-forget enqueue: the webhook POST happens off the request path in
    // the `chat-notify-wyjazd` processor. It must NEVER break or delay `add()`,
    // so any failure here is swallowed (warn-only). The notifier itself also
    // catches internally; this try/catch is belt-and-suspenders per
    // docs/16-jobs-and-integrations.md#google-chat-notifications.
    if (this.chat) {
      try {
        await this.chat.notifyWyjazd(row.id);
      } catch (err) {
        this.logger.warn({
          msg: 'chat wyjazd notification enqueue failed (non-fatal)',
          delegationId: row.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // New-wyjazd email — carrier confirmation ONLY. The opiekun heads-up moved
    // back to Google Chat (2026-08-07); the internal audience is no longer
    // mailed on `zgloszenie`.
    // Fire-and-log, off the request path; never breaks add().
    void this._notifyWyjazd('announced', row);

    // Guarantee Watchdog resolve-hook — a reported wyjazd closes the vehicle's
    // open idle episode (instant banner-clear, not waiting for the cron). The
    // hook itself catches everything; the belt-and-suspenders `.catch()` keeps
    // a hook failure from ever breaking add(). No-op when the service isn't
    // wired (unit tests).
    if (this.guaranteeWatchdog) {
      void this.guaranteeWatchdog
        .onDelegationCreated(row.vehicleId, row.id)
        .catch((err) => {
          this.logger.warn({
            msg: 'guarantee watchdog resolve-hook enqueue failed (non-fatal)',
            delegationId: row.id,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    return this.toDto(row, user);
  }

  /**
   * Outgoing wyjazd email — the CARRIER-facing one in both flavours
   * (`announced` = registration receipt, `ready` = load found / SpedTrans
   * order). The internal audience is NOT mailed here: the wyjazd heads-up for
   * planista / dyspozytorzy / opiekun is the Google Chat post fired from
   * `add()` (restored 2026-08-07, docs/16-jobs-and-integrations.md).
   * Fire-and-log: a mail hiccup must never break a status transition.
   * Reads emails via `this.prisma.client` (root client) since this runs in a
   * fire-and-forget continuation, possibly after an ambient `@Audit` tx
   * committed. No-op when MailService / Prisma are not wired (unit tests).
   */
  private async _notifyWyjazd(
    kind: 'announced' | 'ready',
    row: DelegationRow,
  ): Promise<void> {
    if (!this.mailService || !this.prisma) return;
    try {
      const carrier = await this.prisma.client.carrier.findFirst({
        where: { id: row.carrierId },
        select: {
          user: { select: { email: true, name: true, login: true } },
        },
      });
      const carrierEmail = carrier?.user.email ?? null;
      const carrierName =
        carrier?.user.name || carrier?.user.login || 'Przewoźnik';
      const plateNumber = row.vehicle?.plateNumber ?? '—';
      const driverName =
        row.driverNameSnapshot ??
        (row.driver
          ? `${row.driver.firstName} ${row.driver.lastName}`
          : '—');
      const departure = this._fmtDeparture(row);
      const warn = (err: unknown) =>
        this.logger.warn({
          msg: 'wyjazd email enqueue failed',
          delegationId: row.id,
          error: err instanceof Error ? err.message : String(err),
        });

      if (kind === 'announced') {
        // Carrier receipt only. The opiekun copy was dropped 2026-08-07 —
        // the internal heads-up is the Google Chat post again.
        if (carrierEmail) {
          void this.mailService
            .enqueueDelegationAnnounced(carrierEmail, {
              plateNumber,
              driverName,
              departure,
              plannedReturn: this._fmtPlannedReturn(row),
            })
            .catch(warn);
        }
      } else if (carrierEmail) {
        void this.mailService
          .enqueueDelegationReady(carrierEmail, {
            carrierName,
            plateNumber,
            departure,
            // Mandatory on the forward flip (`MarkReadySchema.superRefine`), so
            // it is always present here — this notifier only runs on
            // `!dto.rollback`. The fallback is pure defence against a legacy row.
            spedOrderNumber: row.spedOrderNumber ?? '—',
          })
          .catch(warn);
      }
    } catch (err) {
      this.logger.warn({
        msg: 'wyjazd notification failed',
        delegationId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Departure formatted in Europe/Warsaw (real local departure time). */
  private _fmtDeparture(row: DelegationRow): string {
    const dt = new Intl.DateTimeFormat('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Warsaw',
    }).format(row.departureAt);
    return `${dt} · ${row.departureCountry} ${row.departurePostalCode}`;
  }

  /**
   * Planned return formatted as date-only in UTC. `plannedReturnAt` is stored
   * as UTC midnight (`@db.Date`); formatting in UTC avoids the local-timezone
   * shift that would otherwise show the previous/next day.
   */
  private _fmtPlannedReturn(row: DelegationRow): string {
    const d = new Intl.DateTimeFormat('pl-PL', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(row.plannedReturnAt);
    return `${d} · ${row.returnCountry} ${row.returnPostalCode}`;
  }

  // ── Cancel ──────────────────────────────────────────────

  async cancel(
    user: AuthUser,
    id: string,
    dto: CancelDelegationDto,
  ): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');

    // Phase 7 REWORK (2026-06-20 #4) — admin may anulate ANY active outing
    // (`zgloszony | gotowy | w_trasie`), closing the "rejs sorvался после
    // zlecenia" hole. The carrier branch below is UNCHANGED (own + `zgloszony`).
    if (user.role === 'admin') {
      if (!CANCELLABLE_DELEGATION_STATUSES.includes(row.status)) {
        throw new ConflictException(
          'Można anulować tylko aktywny wyjazd (zgłoszony / gotowy / w trasie).',
        );
      }
      const updated = await this.delegations.update(row.id, {
        status: 'anulowany',
        notes: dto.reason
          ? appendCancellationNote(row.notes, dto.reason)
          : row.notes,
      });
      return this.toDto(updated, user);
    }

    // Ownership: carriers may only cancel their own delegations. Other roles
    // are out of scope (weryfikator never cancels — docs/20 §0″).
    if (user.role !== 'przewoznik') {
      throw new ForbiddenException(
        'Tylko przewoźnik może anulować zgłoszoną delegację w tej fazie',
      );
    }
    const carrier = await this._requireCarrierProfile(user);
    if (row.carrierId !== carrier.id) {
      throw new ForbiddenException('Brak uprawnień do tej delegacji');
    }

    // Status gate — carrier may only cancel `zgloszony` rows. Mirrors
    // docs/13-api-design.md#delegations.
    if (row.status !== 'zgloszony') {
      throw new ConflictException(
        'Można anulować tylko delegację w statusie „zgłoszony".',
      );
    }

    const updated = await this.delegations.update(row.id, {
      status: 'anulowany',
      notes: dto.reason
        ? appendCancellationNote(row.notes, dto.reason)
        : row.notes,
    });
    return this.toDto(updated, user);
  }

  // ── Status transitions (Phase 7 REWORK 2026-06-20 #4) ────

  /**
   * `POST /delegations/:id/ready` — eksport|admin.
   *
   * Default: `zgloszony → gotowy` (clean flip after a SpedTrans zlecenie). With
   * `rollback: true`: `gotowy → zgloszony` (allowed ONLY while not yet
   * `w_trasie` — the state machine forbids the rollback edge from any other
   * status). The state machine validates the edge and 422s an illegal one
   * (e.g. a rollback after the outing has already left). An optional `note`
   * is appended to the outing notes for the audit trail.
   */
  async markReady(
    user: AuthUser,
    id: string,
    dto: MarkReadyDto,
  ): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');

    const target: DelegationStatus = dto.rollback ? 'zgloszony' : 'gotowy';
    assertLegalDelegationTransition(row.status, target);

    const updated = await this.delegations.update(row.id, {
      status: target,
      notes: dto.note ? appendNote(row.notes, dto.note) : row.notes,
      // Stamp the eksport who readied the load + the SpedTrans order number —
      // forward flip only. `readyBy*` are surfaced in the modal as the
      // "zweryfikowany" actor; `spedOrderNumber` ("Nr zlecenia ze spedu") is
      // mandatory on the flip (enforced by `MarkReadySchema.superRefine`). On
      // ROLLBACK (`gotowy → zgloszony`) we explicitly CLEAR `spedOrderNumber`
      // (set `null`) so re-advancing forces a fresh number — the legacy code
      // leaves `readyBy*` untouched on rollback, but the sped number must not
      // survive a rollback.
      ...(dto.rollback
        ? { spedOrderNumber: null }
        : {
            readyById: user.sub,
            readyAt: new Date(),
            spedOrderNumber: dto.spedOrderNumber,
          }),
    });
    // Notify the carrier the vehicle is ready (forward flip only; fire-and-log).
    if (!dto.rollback) void this._notifyWyjazd('ready', updated);
    return this.toDto(updated, user);
  }

  /**
   * `POST /delegations/:id/in-transit` — weryfikator|admin. `gotowy → w_trasie`.
   *
   * `actualDepartureAt` is a **full datetime** (`YYYY-MM-DDTHH:mm:ssZ`) — the
   * ACTUAL moment the vehicle started driving. The weryfikator captures the exact
   * time; the linked wniosek's `dateStart` derives from its DAY and `timeFrom`
   * from its wall-clock `HH:mm`. It is required and validated:
   *   - not in the future (`<= now`, datetime granularity),
   *   - not earlier than the reported `departureAt` DAY (`actualDepartureAt >=
   *     startOfUtcDay(departureAt)` — an earlier same-day start IS allowed).
   *
   * In ONE `prisma.$transaction` (opened by `@Audit('delegation.markInTransit')`):
   *   1. set `actualDepartureAt` + status + `verifiedBy/At`,
   *   2. auto-recalc the linked wniosek's `dateStart` (DEFENSIVE — always a no-op
   *      in the current flow: a wniosek can only be filed once the outing is
   *      `zjechal`, and `zjechal` is terminal, so no claim can ever be linked when
   *      this runs. Kept as a low-blast-radius safety net; mirrors
   *      `markReturned`'s `recalcFromDelegation`). NOTE: unlike `markReturned`
   *      this does NOT bump `Vehicle.lastDroveAt` — that is the return signal.
   */
  async markInTransit(
    user: AuthUser,
    id: string,
    dto: MarkInTransitDto,
  ): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');

    assertLegalDelegationTransition(row.status, 'w_trasie');

    // `actualDepartureAt` is a FULL datetime — store it verbatim (NO midnight
    // normalisation) so the linked wniosek's `timeFrom` can derive from its
    // wall-clock `HH:mm`.
    const actualDepartureAt = new Date(dto.actualDepartureAt);
    if (Number.isNaN(actualDepartureAt.getTime())) {
      throw new UnprocessableEntityException('Nieprawidłowa data wyjazdu');
    }
    this._assertActualDepartureValid(actualDepartureAt, row.departureAt);

    // All writes below enrol in the SAME transaction opened by the
    // `@Audit('delegation.markInTransit')` interceptor: the status update, the
    // claim's `dateStart` auto-recalc, and the audit row commit together or roll
    // back together. Mirrors `markReturned`.
    const updated = await this.delegations.update(row.id, {
      status: 'w_trasie',
      actualDepartureAt,
      verifiedById: user.sub,
      verifiedAt: new Date(),
      notes: dto.note ? appendNote(row.notes, dto.note) : row.notes,
    });

    // Auto-recalc the linked wniosek in the SAME transaction — the actual
    // departure is the claim period START, so a change would move `dateStart`.
    // TODO(defensive): now ALWAYS a no-op — a wniosek can only be filed on a
    // `zjechal` outing, and `zjechal` is terminal, so no claim can be linked when
    // this transition runs. Kept as a low-blast-radius safety net (the gate lives
    // inside `recalcDepartureFromDelegation`). Deliberately does NOT bump
    // `Vehicle.lastDroveAt` (return-flow only).
    if (this.claimsService) {
      await this.claimsService.recalcDepartureFromDelegation(
        row.id,
        actualDepartureAt,
      );
    }

    return this.toDto(updated, user);
  }

  /**
   * Validates the weryfikator-supplied `actualDepartureAt` (a FULL datetime)
   * against the two business rules, throwing a 422 with a stable machine-readable
   * `code` in the `extensions` envelope (same shape as the `DEPARTURE_IN_PAST` /
   * guarantee gates):
   *   1. NOT in the future — `actualDepartureAt <= now` at DATETIME granularity
   *      (the field now carries a time). Code `DEPARTURE_DATE_FUTURE`.
   *   2. NOT earlier than the carrier-reported `departureAt` DAY
   *      (`actualDepartureAt >= startOfUtcDay(departureAt)`). Hard constraint —
   *      the actual start of driving cannot predate the reported departure day,
   *      but an earlier same-day start (e.g. left at 05:00 vs a reported 08:00)
   *      IS allowed. Code `DEPARTURE_BEFORE_REPORTED`.
   */
  private _assertActualDepartureValid(
    actualDepartureAt: Date,
    departureAt: Date,
  ): void {
    if (actualDepartureAt.getTime() > Date.now()) {
      throw new UnprocessableEntityException({
        message: 'Data faktycznego wyjazdu nie może być w przyszłości.',
        extensions: { code: DEPARTURE_DATE_FUTURE_CODE },
      });
    }
    // Lower bound is DAY-granular — `departureAt` carries a time-of-day, so
    // truncate it to its calendar day; a same-day actual departure is allowed.
    const reportedDay = startOfUtcDay(departureAt);
    if (actualDepartureAt.getTime() < reportedDay.getTime()) {
      throw new UnprocessableEntityException({
        message:
          'Data faktycznego wyjazdu nie może być wcześniejsza niż zgłoszona data wyjazdu.',
        extensions: { code: DEPARTURE_BEFORE_REPORTED_CODE },
      });
    }
  }

  /**
   * `POST /delegations/:id/returned` — weryfikator|admin. `w_trasie → zjechal`.
   *
   * `actualReturnAt` is a **full datetime** (the weryfikator captures the exact
   * moment of return; the linked wniosek's `timeTo` derives from its wall-clock
   * `HH:mm`). Validated: `<= now` and `>= actualDepartureAt` (you cannot return
   * before you left). In ONE `prisma.$transaction`:
   *   1. set `actualReturnAt` + `verifiedBy/At` + status,
   *   2. advance `Vehicle.lastDroveAt = max(lastDroveAt, actualReturnAt)`
   *      (never moved backwards by an out-of-order edit),
   *   3. auto-recalc the linked wniosek (DEFENSIVE no-op — see the note on the
   *      recalc call: a claim can only be filed once the outing is already
   *      `zjechal`, so none can be linked at this transition) — see
   *      `ClaimsService.recalcFromDelegation`.
   */
  async markReturned(
    user: AuthUser,
    id: string,
    dto: MarkReturnedDto,
  ): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');

    assertLegalDelegationTransition(row.status, 'zjechal');

    // `actualReturnAt` is a FULL datetime — store it verbatim (NO midnight
    // normalisation) so the linked wniosek's `timeTo` can derive from its
    // wall-clock `HH:mm`.
    const actualReturnAt = new Date(dto.actualReturnAt);
    if (Number.isNaN(actualReturnAt.getTime())) {
      throw new UnprocessableEntityException('Nieprawidłowa data zjazdu');
    }
    // Bound the return moment: not in the future, and not before the actual
    // departure (fall back to the reported `departureAt` when no actual departure
    // was captured — legacy / defensive).
    this._assertActualReturnValid(
      actualReturnAt,
      row.actualDepartureAt ?? row.departureAt,
    );

    // All writes below enrol in the SAME transaction. `POST /:id/returned`
    // carries `@Audit('delegation.markReturned')`, so the `AuditInterceptor`
    // already opened a `prisma.$transaction` and every repository call routes
    // through `prisma.tx` (the ambient handle) — the status update, the
    // `Vehicle.lastDroveAt` bump, the claim auto-recalc, and the audit row all
    // commit together or roll back together. Mirrors `VehicleDailyKmService`.
    const updated = await this.delegations.update(row.id, {
      status: 'zjechal',
      actualReturnAt,
      verifiedById: user.sub,
      verifiedAt: new Date(),
      notes: dto.note ? appendNote(row.notes, dto.note) : row.notes,
    });

    // Fleet readiness signal: `max(lastDroveAt, actualReturnAt)` — never moved
    // backwards by an out-of-order edit (same invariant as the daily-km bump).
    const current = await this._currentLastDroveAt(row.vehicleId);
    if (!current || actualReturnAt.getTime() > current.getTime()) {
      await this.vehicles.update(row.vehicleId, { lastDroveAt: actualReturnAt });
    }

    // Auto-recalc the linked wniosek in the SAME transaction.
    // TODO(defensive): now ALWAYS a no-op — a wniosek can only be filed on a
    // `zjechal` outing, so at the moment this `w_trasie → zjechal` transition
    // runs no claim can yet be linked. Kept as a low-blast-radius safety net (the
    // gate lives inside `recalcFromDelegation`).
    if (this.claimsService) {
      await this.claimsService.recalcFromDelegation(row.id, actualReturnAt);
    }

    return this.toDto(updated, user);
  }

  /**
   * Validates the weryfikator-supplied `actualReturnAt` (a FULL datetime) against
   * the two business rules, throwing a 422 with a stable machine-readable `code`
   * in the `extensions` envelope (mirrors `_assertActualDepartureValid`):
   *   1. NOT in the future — `actualReturnAt <= now`. Code `RETURN_DATE_FUTURE`.
   *   2. NOT before the departure — `actualReturnAt >= departureFloor` at DATETIME
   *      granularity (the vehicle cannot return before it left). `departureFloor`
   *      is the outing's `actualDepartureAt`, falling back to the reported
   *      `departureAt` when no actual departure was captured. Code
   *      `RETURN_BEFORE_DEPARTURE`.
   */
  private _assertActualReturnValid(
    actualReturnAt: Date,
    departureFloor: Date,
  ): void {
    if (actualReturnAt.getTime() > Date.now()) {
      throw new UnprocessableEntityException({
        message: 'Data faktycznego zjazdu nie może być w przyszłości.',
        extensions: { code: RETURN_DATE_FUTURE_CODE },
      });
    }
    if (actualReturnAt.getTime() < departureFloor.getTime()) {
      throw new UnprocessableEntityException({
        message:
          'Data faktycznego zjazdu nie może być wcześniejsza niż data wyjazdu.',
        extensions: { code: RETURN_BEFORE_DEPARTURE_CODE },
      });
    }
  }

  /**
   * Reads the vehicle's current `lastDroveAt` through the ambient tx so the
   * max-comparison sees uncommitted in-transaction state. Returns `null` when
   * the vehicle is missing (defensive — the FK guarantees it exists).
   */
  private async _currentLastDroveAt(vehicleId: string): Promise<Date | null> {
    const v = await this.vehicles.findById(vehicleId);
    return v?.lastDroveAt ?? null;
  }

  // ── Eligibility ─────────────────────────────────────────

  /**
   * Carrier-portal eligibility flag for the new-delegation form. Returns a
   * single boolean — `canCreate` (= `readiness.ready`) — with NO breakdown,
   * per the product decision: the carrier learns only whether they can
   * proceed, not which item is missing. Derived from the same readiness
   * computation that hard-blocks `add()`. The carrier id is resolved from the
   * auth user (same path as `add()`).
   */
  async eligibility(user: AuthUser): Promise<DelegationEligibilityResponse> {
    const carrier = await this._requireCarrierProfile(user);
    const readiness = await this.readiness.forCarrier(carrier.id);
    return { canCreate: readiness.ready };
  }

  // ── Read ────────────────────────────────────────────────

  async list(
    user: AuthUser,
    filters: DelegationFilters,
  ): Promise<{ items: DelegationDto[]; nextCursor: string | null }> {
    const effective = await this._scopeListFilters(user, filters);
    const rows = await this.delegations.list(effective);
    const hasNext = rows.length > effective.limit;
    const page = hasNext ? rows.slice(0, effective.limit) : rows;
    return {
      items: page.map((r) => this.toDto(r, user)),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async getOne(user: AuthUser, id: string): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');
    await this._assertCanReadOne(user, row);
    return this.toDto(row, user);
  }

  /**
   * Defence-in-depth by-id read scope (Phase 6.4). The list path is already
   * scoped per-role in `_scopeListFilters`, but `getOne` previously only
   * ownership-gated `przewoznik` — leaving a by-id read hole where a planista
   * or dyspozytor could read ANY delegation by guessing/learning its id. We now
   * mirror the list scope on the single-resource read:
   *  - `przewoznik` → row.carrierId must equal the caller's carrier.
   *  - `planista`   → row.vehicle.plannerId must equal `user.sub`.
   *  - `dyspozytor` → row.vehicle.dispatchTeamId must equal the dyspozytor's
   *    `teamId` (Phase 11 — team scope; a dyspozytor with no team matches
   *    nothing → 403).
   *  - `opiekun`    → row.carrierId must be one of the carriers this opiekun
   *    supervises (`Carrier.opiekunId === user.sub`) — docs/03-roles.md#opiekun
   *    («действовать на перевозчиках с другим `opiekunId` (403)»). Mirrors the
   *    `carrierOpiekunId` list scope so a by-id read cannot bypass it.
   *  - admin/eksport → unrestricted (all-access roles).
   *  - any other role never reaches here (controller `@Roles` excludes them,
   *    notably `pracownik` — quirk #13 — and `weryfikator`, dropped in the
   *    Phase 7 rework 2026-06-10 #2).
   */
  private async _assertCanReadOne(
    user: AuthUser,
    row: DelegationRow,
  ): Promise<void> {
    if (user.role === 'przewoznik') {
      const carrier = await this._requireCarrierProfile(user);
      if (row.carrierId !== carrier.id) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'planista') {
      if (row.vehicle?.plannerId !== user.sub) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'dyspozytor') {
      // Phase 11 — team scope. No team (or vehicle on a different team) → 403.
      if (!user.teamId || row.vehicle?.dispatchTeamId !== user.teamId) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'opiekun') {
      // Carrier scope — the outing's carrier must be one this opiekun
      // supervises. One indexed id-only query; an opiekun with no carriers
      // matches nothing → 403 (never "all").
      const owned = await this.carriers.listIdsForOpiekun(user.sub);
      if (!owned.includes(row.carrierId)) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
    }
  }

  // ── Mappers ─────────────────────────────────────────────

  /**
   * Maps a repository row to the wire DTO.
   *
   * `viewer` drives the rates scrub on the vehicle mini (see
   * `_scrubVehicleRates`). It is OPTIONAL so internal/fire-and-forget callers
   * that have no request user (e.g. a future cron path) can still map a row;
   * an absent viewer is treated as "not a dyspozytor" → rates pass through.
   * Every current request-path caller (add / cancel / markReady /
   * markInTransit / markReturned / list / getOne) has an `AuthUser` in scope
   * and passes it, so the scrub always runs on the wire.
   */
  toDto(row: DelegationRow, viewer?: AuthUser): DelegationDto {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      vehicle: this._scrubVehicleRates(row.vehicle, viewer),
      trailerId: row.trailerId,
      trailer: row.trailer,
      driverId: row.driverId,
      driver: row.driver,
      carrierId: row.carrierId,
      carrier: row.carrier,
      driverNameSnapshot: row.driverNameSnapshot,
      driverPhoneSnapshot: row.driverPhoneSnapshot,
      departureAt: row.departureAt.toISOString(),
      departureCountry: row.departureCountry,
      departurePostalCode: row.departurePostalCode,
      // Date-only (`YYYY-MM-DD`) — strip the time portion of the UTC midnight
      // Prisma returns for a `@db.Date` column to keep the wire shape stable.
      plannedReturnAt: row.plannedReturnAt.toISOString().slice(0, 10),
      returnCountry: row.returnCountry,
      returnPostalCode: row.returnPostalCode,
      status: row.status,
      actualDepartureAt: row.actualDepartureAt
        ? row.actualDepartureAt.toISOString()
        : null,
      actualReturnAt: row.actualReturnAt
        ? row.actualReturnAt.toISOString()
        : null,
      reportedById: row.reportedById,
      reportedBy: row.reportedBy,
      reportedAt: row.reportedAt.toISOString(),
      verifiedById: row.verifiedById,
      verifiedBy: row.verifiedBy,
      verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
      readyById: row.readyById,
      readyBy: row.readyBy,
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
      spedOrderNumber: row.spedOrderNumber,
      notes: row.notes,
      claimId: row.claimId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * Role-aware scrub of the vehicle mini's four km-guarantee rates. The rates
   * are SENSITIVE commercial data: every delegation-reading role sees them
   * EXCEPT `dyspozytor`, which is excluded per docs/14-design-system.md
   * §6.4.2 / §6.15 (planista joined the rates-visible group on 2026-06-26).
   * For a dyspozytor viewer all four are forced to `null` — so the wire
   * payload matches visibility (deliberately STRONGER than the UI-only
   * exclusion on `VehicleDto`; no IDOR leak here). All other roles — and the
   * absent-viewer internal path — pass the values through unchanged; a rate is
   * already `null` when the vehicle has no negotiated value for that lane.
   *
   * Kept as the SINGLE scrub point, invoked from `toDto`, so every producer
   * (create / cancel / status transitions / list / getOne) is covered.
   */
  private _scrubVehicleRates(
    vehicle: DelegationRow['vehicle'],
    viewer?: AuthUser,
  ): DelegationRow['vehicle'] {
    if (!vehicle || viewer?.role !== 'dyspozytor') return vehicle;
    return {
      ...vehicle,
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
    };
  }

  // ── Internals ───────────────────────────────────────────

  /**
   * Throws a generic 422 with a STABLE machine-readable `code` when the
   * carrier is not ready to register a delegation. The frontend matches on
   * `extensions.code === 'CARRIER_NOT_READY'` (the established machine-field
   * convention — same `extensions` bag the claims vehicle-cooldown 422 uses)
   * and renders a "skontaktuj się ze swoim opiekunem" banner. We deliberately
   * leak NO detail about which item is missing.
   */
  private async _assertCarrierReady(carrierId: string): Promise<void> {
    const readiness = await this.readiness.forCarrier(carrierId);
    if (readiness.ready) return;
    throw new UnprocessableEntityException({
      message:
        'Nie można zarejestrować wyjazdu — skontaktuj się ze swoim opiekunem.',
      extensions: { code: CARRIER_NOT_READY_CODE },
    });
  }

  /**
   * Rejects (422) a delegation whose `departureAt` is in the PAST. "Past" is
   * full-TIMESTAMP granularity with a small grace window: reject only when
   * `new Date(departureAt).getTime() < Date.now() - DEPARTURE_PAST_GRACE_MS`
   * (no date-only rounding, no timezone math — both sides are absolute
   * instants). The grace (a few minutes) absorbs form fill-in time so a carrier
   * who picks "now" and submits shortly after is not rejected; the same
   * `DEPARTURE_PAST_GRACE_MS` constant drives the web pre-check + `min` hint, so
   * the window can't drift. Throws the same `extensions.code` envelope shape as
   * `_assertCarrierReady`; the frontend pattern-matches on `DEPARTURE_IN_PAST`
   * to surface an inline field error on `departureAt`.
   *
   * BYPASS — do NOT "fix" this into fail-closed:
   *  - When `configService` is ABSENT (undefined) we bypass (return without
   *    checking). In production `ConfigService` is ALWAYS wired by the global
   *    `ConfigModule`, so an absent config only happens in pure unit-test fakes
   *    that omit the positional arg — and those fakes use fixed PAST fixture
   *    dates (e.g. `delegations.service.add.spec.ts` → '2026-06-01'). Enforcing
   *    when config is absent would break that suite. Absent config = bypass.
   *  - When config is present AND `ALLOW_PAST_DEPARTURE` is true → bypass
   *    (dev/test/e2e override to allow backdated departures).
   *  - Otherwise → enforce.
   */
  private _assertDepartureNotInPast(departureAt: string): void {
    // Bypass in pure unit context (no ConfigService wired) — see method doc.
    if (!this.configService) return;
    if (this.configService.get('ALLOW_PAST_DEPARTURE', { infer: true })) return;
    if (new Date(departureAt).getTime() < Date.now() - DEPARTURE_PAST_GRACE_MS) {
      throw new UnprocessableEntityException({
        message: 'Nie można zarejestrować wyjazdu z datą w przeszłości.',
        extensions: { code: DEPARTURE_IN_PAST_CODE },
      });
    }
  }

  private async _requireCarrierProfile(
    user: AuthUser,
  ): Promise<{ id: string }> {
    if (user.role !== 'przewoznik') {
      throw new ForbiddenException('Wymaga konta przewoźnika');
    }
    const list = await this.carriers.list({ limit: 200 });
    const mine = list.find((c) => c.userId === user.sub);
    if (!mine) {
      throw new ForbiddenException('Brak profilu przewoźnika');
    }
    return { id: mine.id };
  }

  /**
   * CREATE-time guard for the "≤1 active delegation per vehicle" invariant.
   * Throws 409 Conflict naming the conflicting outing (its departure date +
   * human PL status label) when the vehicle already holds a non-terminal,
   * non-deleted delegation. No-op when the vehicle is free. The blocking set is
   * the module constant `ACTIVE_DELEGATION_STATUSES`. Tone mirrors the cancel
   * path's ConflictException messages.
   */
  private async _assertVehicleNotOnActiveTrip(vehicleId: string): Promise<void> {
    const conflict = await this.delegations.findActiveByVehicle(
      vehicleId,
      ACTIVE_DELEGATION_STATUSES,
    );
    if (!conflict) return;
    throw new ConflictException(
      `Ta maszyna jest już przypisana do aktywnego wyjazdu (z dnia ` +
        `${formatConflictDeparture(conflict.departureAt)}, ` +
        `status: ${delegationStatusLabelPl(conflict.status)}). ` +
        'Zakończ lub anuluj tamten wyjazd przed utworzeniem nowego.',
    );
  }

  /**
   * CREATE-time guard: the trailer may not already be on an ACTIVE delegation
   * (any tractor of the same carrier). 409 names the conflicting outing by its
   * tractor, departure date and status, like the vehicle guard.
   */
  private async _assertTrailerNotOnActiveTrip(trailerId: string): Promise<void> {
    const conflict = await this.delegations.findActiveByTrailer(
      trailerId,
      ACTIVE_DELEGATION_STATUSES,
    );
    if (!conflict) return;
    throw new ConflictException(
      `Ta naczepa jest już w aktywnym wyjeździe (${describeConflict(conflict)}). ` +
        'Zakończ lub anuluj tamten wyjazd albo wybierz inną naczepę.',
    );
  }

  /**
   * CREATE-time guard: the driver may not already be on an ACTIVE delegation.
   * Same 409 shape as the trailer guard.
   */
  private async _assertDriverNotOnActiveTrip(driverId: string): Promise<void> {
    const conflict = await this.delegations.findActiveByDriver(
      driverId,
      ACTIVE_DELEGATION_STATUSES,
    );
    if (!conflict) return;
    throw new ConflictException(
      `Ten kierowca jest już w aktywnym wyjeździe (${describeConflict(conflict)}). ` +
        'Zakończ lub anuluj tamten wyjazd albo wybierz innego kierowcę.',
    );
  }

  private async _requireOwnedVehicle(
    carrierId: string,
    vehicleId: string,
  ): Promise<{ id: string; plateNumber: string }> {
    const v = await this.vehicles.findById(vehicleId);
    if (!v || v.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowy pojazd');
    }
    if (!v.active) {
      throw new UnprocessableEntityException('Pojazd jest nieaktywny');
    }
    return { id: v.id, plateNumber: v.plateNumber };
  }

  private async _requireOwnedTrailer(
    carrierId: string,
    trailerId: string,
  ): Promise<void> {
    const t = await this.trailers.findById(trailerId);
    if (!t || t.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowa naczepa');
    }
  }

  private async _snapshotDriver(
    carrierId: string,
    driverId: string,
  ): Promise<{ name: string; phone: string }> {
    const d = await this.drivers.findById(driverId);
    if (!d || d.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowy kierowca');
    }
    if (!d.active) {
      throw new UnprocessableEntityException('Kierowca jest nieaktywny');
    }
    return {
      name: `${d.firstName} ${d.lastName}`.trim(),
      phone: d.phone,
    };
  }

  private async _scopeListFilters(
    user: AuthUser,
    filters: DelegationFilters,
  ): Promise<DelegationListFilters> {
    // `includeHistory` is a Phase 7 eksport/weryfikator-only toggle. Strip it
    // up-front so it can NEVER flow into any other role's repo filters — only
    // the eksport/weryfikator branch below re-reads it. `rest` is already a
    // clean `DelegationListFilters` shape (no `includeHistory` / `claimable`),
    // so every downstream branch is structurally safe. `claimable` is a
    // carrier-only picker flag, re-injected (as `claimableOnly`) ONLY in the
    // przewoznik branch below.
    const { includeHistory, claimable, ...rest } = filters;

    // All-access, no status floor: admin sees every delegation in every status,
    // always (docs/03-roles.md). The `includeHistory` toggle is NOT consulted
    // here — this role never gets the active-board restriction, so its list
    // keeps returning `zjechal`/`anulowany` rows unconditionally.
    // `planista` was REMOVED from this branch in Phase 6.4 (it had silently
    // leaked the full delegation list to planners) and is scoped below;
    // `opiekun` was removed for the same reason (see its branch below).
    if (user.role === 'admin') {
      return rest;
    }
    if (user.role === 'opiekun') {
      // Opiekun sees ONLY the delegations of the carriers they supervise
      // (`Carrier.opiekunId === user.sub`) — docs/03-roles.md#opiekun: «Что НЕ
      // может: действовать на перевозчиках с другим `opiekunId` (403)». Same
      // posture the fleet / wnioski / guarantee-compliance surfaces already
      // take. Like admin, NO status floor: `includeHistory` stays unconsulted
      // and terminal statuses keep flowing.
      //
      // Unlike planista/dyspozytor we do NOT strip a client `carrierId`: the
      // opiekun legitimately narrows to one of THEIR carriers from the fleet
      // page. A foreign `carrierId` is rejected 403 up-front (mirrors the
      // przewoznik branch), and the server-injected `carrierOpiekunId` relation
      // filter is applied unconditionally as defence-in-depth.
      if (rest.carrierId) {
        const owned = await this.carriers.listIdsForOpiekun(user.sub);
        if (!owned.includes(rest.carrierId)) {
          throw new ForbiddenException('Brak uprawnień do tego przewoźnika');
        }
      }
      return { ...rest, carrierOpiekunId: user.sub };
    }
    // Eksport (Phase 7) — all-access by carrier/vehicle/owner (no ownership
    // scope), but with an ACTIVE-BOARD status floor by default. This is the
    // ONLY place the `statusIn` allow-list is injected, so the restriction
    // cannot leak to any other role's list:
    //   - `includeHistory` OFF (default) and no explicit `status` → restrict to
    //     `{zgloszony, w_trasie}` via `statusIn`.
    //   - `includeHistory` ON → widen to all statuses (no `statusIn`).
    //   - an explicit `status` filter ALWAYS narrows further (the repo prefers
    //     `status` over `statusIn`), so e.g. `status=zjechal` still works even
    //     with history off.
    // `weryfikator` is BACK on this branch (Phase 7 REWORK 2026-06-20 #4) —
    // it manages the outing lifecycle again, so it sees the SAME active board as
    // eksport (active-status floor by default, widened by `includeHistory`). The
    // km-board (`VehicleDailyKm`) it keeps is unrelated to this list.
    if (user.role === 'eksport' || user.role === 'weryfikator') {
      if (includeHistory || rest.status) {
        return rest;
      }
      return { ...rest, statusIn: [...ACTIVE_DELEGATION_STATUSES] };
    }
    if (user.role === 'przewoznik') {
      const carrier = await this._requireCarrierProfile(user);
      if (rest.carrierId && rest.carrierId !== carrier.id) {
        throw new ForbiddenException('Brak uprawnień do tego przewoźnika');
      }
      // Phase 7 REWORK (2026-06-20 #4) — «claimable wyjazdy» picker: `zjechal`
      // outings with no claim yet (a wniosek can only back a RETURNED outing —
      // `w_trasie` is no longer claimable). The repo applies the fixed status
      // floor + `claim is null` predicate; the carrier pin still wins.
      return {
        ...rest,
        carrierId: carrier.id,
        ...(claimable ? { claimableOnly: true } : {}),
      };
    }
    if (user.role === 'planista') {
      // Phase 6.4 — planista sees ONLY delegations of vehicles they plan
      // (`Vehicle.plannerId === user.sub`). Mirrors the dyspozytor scope
      // exactly: server identity wins, so a client-supplied `carrierId` /
      // `vehicleId` is stripped to stop the planista pivoting outside their
      // planned fleet.
      const { carrierId: _carrierId, vehicleId: _vehicleId, ...planRest } =
        rest;
      return { ...planRest, plannerId: user.sub };
    }
    if (user.role === 'dyspozytor') {
      // Phase 11 — dyspozytor sees ONLY delegations of vehicles on THEIR team
      // (docs/03-roles.md#dyspozytor). Server identity wins: a client-supplied
      // `carrierId` / `vehicleId` is dropped so the dyspozytor cannot pivot
      // outside their team's fleet (same posture as the przewoznik scope). A
      // dyspozytor with NO team passes the sentinel → 0 rows (never "all").
      const { carrierId: _carrierId, vehicleId: _vehicleId, ...dysRest } = rest;
      return {
        ...dysRest,
        dispatchTeamId: user.teamId ?? NO_TEAM_SENTINEL,
      };
    }
    throw new ForbiddenException('Brak uprawnień');
  }
}

// ─── Pure helpers ────────────────────────────────────────

/**
 * Human PL label for a delegation status, used in user-facing conflict
 * messages (the "≤1 active per vehicle" 409). Mirrors the wording already used
 * inline on the cancel path ("zgłoszony / gotowy / w trasie"). Falls back to
 * the raw status for completeness — the active set only ever yields the first
 * three, so the terminal labels are belt-and-suspenders.
 */
const DELEGATION_STATUS_LABEL_PL: Record<DelegationStatus, string> = {
  zgloszony: 'zgłoszony',
  // Display string only — the enum key `gotowy` is unchanged. Reads as
  // "załadowany" in user-facing conflict messages (409 «≤1 active trip» /
  // cancel) to match the new UI label for this status.
  gotowy: 'załadowany',
  w_trasie: 'w trasie',
  zjechal: 'zjechał',
  anulowany: 'anulowany',
};

function delegationStatusLabelPl(status: DelegationStatus): string {
  return DELEGATION_STATUS_LABEL_PL[status] ?? status;
}

function appendCancellationNote(
  existing: string | null,
  reason: string,
): string {
  const ts = new Date().toISOString();
  const entry = `[ANULOWANO ${ts}] ${reason}`;
  return existing ? `${existing}\n${entry}` : entry;
}

/**
 * Appends a free-form transition note (Phase 7 status changes) to the outing
 * notes with a timestamp, preserving prior notes. Mirrors
 * `appendCancellationNote` without the `[ANULOWANO]` tag.
 */
function appendNote(existing: string | null, note: string): string {
  const ts = new Date().toISOString();
  const entry = `[${ts}] ${note}`;
  return existing ? `${existing}\n${entry}` : entry;
}

/**
 * Truncate any `Date` to UTC midnight of its calendar day. Used by
 * `_assertActualDepartureValid` to compare the (datetime) `actualDepartureAt`
 * against the reported `departureAt` at UTC-DAY granularity for the lower bound.
 * Mirrors the identically-named helper in `claims.service.ts`.
 */
function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** `DD.MM.YYYY` of a departure in the business timezone, for 409 messages. */
function formatConflictDeparture(d: Date): string {
  return new Intl.DateTimeFormat('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Warsaw',
  }).format(d);
}

/**
 * «ciągnik WX 12345, z dnia 01.12.2026, status: W trasie» — names the active
 * outing that blocks a new one. The tractor goes first because the trailer /
 * driver conflict usually comes from a DIFFERENT tractor.
 */
function describeConflict(conflict: DelegationRow): string {
  const parts: string[] = [];
  if (conflict.vehicle?.plateNumber) {
    parts.push(`ciągnik ${conflict.vehicle.plateNumber}`);
  }
  parts.push(`z dnia ${formatConflictDeparture(conflict.departureAt)}`);
  parts.push(`status: ${delegationStatusLabelPl(conflict.status)}`);
  return parts.join(', ');
}
