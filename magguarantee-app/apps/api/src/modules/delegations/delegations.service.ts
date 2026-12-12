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
  DELEGATION_NOT_RESTORABLE_CODE,
  DELEGATION_RECORD_UNAVAILABLE_CODE,
  DELEGATION_RECORD_UNAVAILABLE_MESSAGE,
  DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE,
  DelegationRecordKindSchema,
  DEPARTURE_BEFORE_REPORTED_CODE,
  DEPARTURE_DATE_FUTURE_CODE,
  DEPARTURE_IN_PAST_CODE,
  DEPARTURE_PAST_GRACE_MS,
  RETURN_BEFORE_DEPARTURE_CODE,
  RETURN_DATE_FUTURE_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_CODE,
  VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
  blocksDeparture,
  breakAnchorDay,
  breakDeadlineDay,
  businessWallClockUtc,
  isAgreementEffective,
  isLateNotice,
  isPastBusinessDay,
  missingCarrierDocuments,
  startOfBusinessDayUtc,
  vehicleAssignmentGaps,
  type CancelDelegationDto,
  type DelegationDto,
  type DelegationEligibilityResponse,
  type DelegationFilters,
  type DelegationRecordKind,
  type DelegationStatus,
  type DelegationTimeRulesConfig,
  type MarkInTransitDto,
  type MarkReadyDto,
  type MarkReturnedDto,
  type SubmitDelegationDto,
  type VehicleAssignmentGap,
} from '@magguarantee/shared';

import { ConfigService } from '@nestjs/config';

import { AuditContext } from '../../common/audit/audit-context';
import { can } from '../../common/authz/can';
import { dispatcherTeamIds, isInDispatcherScope } from '../../common/authz/dispatcher-scope';
import { envSchema, type Env } from '../../config/env.schema';
import { ClaimsService } from '../claims/claims.service';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import { CarrierReadinessService } from '../carriers/carrier-readiness.service';
import { DelegationNoticesService } from '../delegation-notices/delegation-notices.service';
import { GuaranteeWatchdogService } from '../guarantee-watchdog/guarantee-watchdog.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { CarriersRepository } from '../carriers/carriers.repository';
import { DriversRepository } from '../drivers/drivers.repository';
import { ChatNotifierService } from '../integrations/chat/chat-notifier.service';
import { PushNotifierService } from '../push/push-notifier.service';
import { TrailersRepository } from '../trailers/trailers.repository';
import { VehiclesRepository } from '../vehicles/vehicles.repository';
import { delegationBreakFacts } from './delegation-break';
import { claimIneligibleReasonOf } from './delegation-claim-gate';
import {
  assertLegalDelegationTransition,
  CANCELLABLE_DELEGATION_STATUSES,
  isRestorableAutoCancel,
} from './delegation-state-machine';
import {
  DELEGATION_TIME_RULES_KEYS,
  parseDelegationTimeRulesConfig,
} from './delegation-time-config';
import {
  DelegationsRepository,
  type DelegationListFilters,
  type DelegationRow,
  type UpdateDelegationData,
} from './delegations.repository';

/**
 * `GUARANTEE_DEADLINE_WORKING_DAYS` when no `ConfigService` is wired (pure
 * unit-test fakes): the env schema's own default (10), so the break snapshot
 * is never skipped and never drifts from the watchdog's window (docs/33
 * decision 22).
 */
const DEFAULT_BREAK_DEADLINE_WORKING_DAYS = envSchema
  .innerType()
  .shape.GUARANTEE_DEADLINE_WORKING_DAYS.parse(undefined);

/** The docs/33 fields of `DelegationDto` that only internal roles see (decision 17). */
type InternalTimeRuleFields = Pick<
  DelegationDto,
  | 'gpsDeviceNumberAtDeparture'
  | 'breakAnchorAt'
  | 'breakDeadlineAt'
  | 'pastBreakDeadline'
  | 'plannedPastBreakDeadline'
>;

/** The carrier's view of {@link InternalTimeRuleFields}: all `null`. */
const CARRIER_TIME_RULE_FIELDS: Readonly<InternalTimeRuleFields> = Object.freeze({
  gpsDeviceNumberAtDeparture: null,
  breakAnchorAt: null,
  breakDeadlineAt: null,
  pastBreakDeadline: null,
  plannedPastBreakDeadline: null,
});

/**
 * A record of a new wyjazd as `add()` checks it — `pendingFields` is the FULL
 * list from the repository row (never the per-viewer one), docs/37 decision 7.
 */
interface OwnedRecord {
  id: string;
  pendingFields: readonly string[];
}

/** The carrier's own, active vehicle as `add()` checks it. */
interface OwnedVehicle extends OwnedRecord {
  plateNumber: string;
  plannerId: string | null;
  dispatchTeamId: string | null;
}

/** The carrier's own, active driver + the trip's snapshot of him. */
interface OwnedDriver extends OwnedRecord {
  name: string;
  phone: string;
}

/** The kinds `DELEGATION_RECORD_UNAVAILABLE` reports, in their wire order. */
const DELEGATION_RECORD_KINDS: readonly DelegationRecordKind[] = DelegationRecordKindSchema.options;

/**
 * Stage A (2026-11-13) — the missing piece in the admin's «Przywróć» refusal,
 * Polish genitive («ciągnik nie ma planisty ani zespołu»). Staff only: the
 * carrier's `add()` refusal never names it.
 */
const RESTORE_ASSIGNMENT_GAP_PL: Readonly<Record<VehicleAssignmentGap, string>> = {
  planner: 'planisty',
  team: 'zespołu',
};

/**
 * Active-board status floor for the eksport default list view (history toggle
 * OFF). Kept as a module constant so the allow-list isn't a magic array inline
 * in `_scopeListFilters`.
 */
// Phase 7 REWORK (2026-06-20 #4) — `gotowy` joined the active board (it is the
// eksport-owned step between `zgloszony` and `w_trasie`).
const ACTIVE_DELEGATION_STATUSES = ['zgloszony', 'gotowy', 'w_trasie'] as const;

/**
 * Audit actions of `POST /delegations/:id/ready`. One route, two intents picked
 * by `rollback` in the body: the controller's `@Audit` carries `markReady` (the
 * primary intent) and `markReady()` renames the row to `rollbackReady` via
 * `AuditContext.setAction` when it takes the `gotowy → zgloszony` branch, so
 * the audit trail can tell a rollback from a flip (2026-08-14 logging audit,
 * item 22).
 */
export const MARK_READY_AUDIT_ACTIONS = {
  ready: 'delegation.markReady',
  rollback: 'delegation.rollbackReady',
} as const;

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
 * an active-status floor (`{zgloszony, gotowy, w_trasie}` —
 * `ACTIVE_DELEGATION_STATUSES`) by default, widened to all statuses via the
 * `includeHistory` toggle.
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
    // docs/33 §4.2 — the «Przywróć» notice to carrier / opiekun / planista.
    // Trailing + `@Optional()` like `chat`: absent in unit fakes ⇒ no mail.
    @Optional() private readonly notices?: DelegationNoticesService,
    // docs/35 stage 5 — Web Push to eksport (`add()`) and weryfikator (forward
    // `markReady()`). Trailing + `@Optional()`: absent in unit fakes ⇒ no push.
    @Optional() private readonly push?: PushNotifierService,
  ) {}

  // ── Submit ──────────────────────────────────────────────

  async add(user: AuthUser, dto: SubmitDelegationDto): Promise<DelegationDto> {
    const carrier = await this._requireCarrierProfile(user);
    // Hard readiness gate — BEFORE any persistence. A carrier may only
    // register a delegation when their fleet is complete (active vehicle +
    // trailer + driver) and they have no own «braki danych» (their marks,
    // missing company documents). The carrier gets a GENERIC, machine-readable 422 — no
    // breakdown of which item is missing (the detail lives only on the
    // opiekun side per the product decision). ADR no longer gates readiness
    // (carrier-level ADR concept removed 2026-07). See `CarrierReadinessService`.
    await this._assertCarrierReady(carrier.id);

    const vehicle = await this._requireOwnedVehicle(carrier.id, dto.vehicleId);
    // Stage A (2026-11-13) — a vehicle without a planista or a team «czeka na
    // przypisanie»: 422 `VEHICLE_AWAITING_ASSIGNMENT` with the neutral carrier
    // text, before the trailer / driver and the ≤ 1-active-wyjazd 409.
    const plannerId = this._assertVehicleAssigned(vehicle);
    // Trailer + driver are required post-migration; ownership checks
    // become unconditional.
    const trailer = await this._requireOwnedTrailer(carrier.id, dto.trailerId);
    const driver = await this._requireOwnedDriver(carrier.id, dto.driverId);
    // docs/37 decision 7 — a marked vehicle / trailer / driver blocks only
    // itself: 422 `DELEGATION_RECORD_UNAVAILABLE` naming every such kind at
    // once, before the 409.
    this._assertRecordsAvailable({ vehicle, trailer, driver });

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

    // docs/33 §4.5 — the 48-hour rule, evaluated ONCE here and stored
    // (decision 21): never blocks the wyjazd, only a later wniosek. `reportedAt`
    // is passed to the row explicitly, so the snapshot is computed from exactly
    // the stored value (both true UTC, docs/19 #16).
    const reportedAt = new Date();
    const departureAt = new Date(dto.departureAt);
    const { minNoticeHours } = await this._timeRulesConfig();
    const lateNotice = isLateNotice(reportedAt, departureAt, minNoticeHours);

    const row = await this.delegations.create({
      carrierId: carrier.id,
      vehicleId: vehicle.id,
      trailerId: dto.trailerId,
      driverId: dto.driverId,
      driverNameSnapshot: driver.name,
      driverPhoneSnapshot: driver.phone,
      departureAt,
      departureCountry: dto.departureCountry,
      departurePostalCode: dto.departurePostalCode,
      // `plannedReturnAt` is `YYYY-MM-DD` (date-only). `new Date("YYYY-MM-DD")`
      // parses as UTC midnight, which matches Prisma's `@db.Date` round-trip.
      plannedReturnAt: new Date(dto.plannedReturnAt),
      returnCountry: dto.returnCountry,
      returnPostalCode: dto.returnPostalCode,
      notes: dto.comment ?? null,
      reportedById: user.sub,
      reportedAt,
      // docs/29 §3.3 — the trip remembers the planista of its period: the
      // vehicle's current planista NOW (never null since stage A — the gate
      // above). A later transfer moves it only while the trip is still
      // `zgloszony` / `gotowy` (R6).
      plannerId,
      lateNotice,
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

    // Web Push to eksport (docs/35 decisions 3, 20) — fire-and-forget, NOT
    // behind `_notifyWyjazd`'s mail/prisma early return.
    this._pushWyjazd('announced', row);

    // New-wyjazd email — carrier confirmation ONLY. The opiekun heads-up moved
    // back to Google Chat (2026-08-07); the internal audience is no longer
    // mailed on `zgloszenie`.
    // Fire-and-log, off the request path; never breaks add().
    void this._notifyWyjazd('announced', row);

    // Guarantee Watchdog resolve-hook — a wyjazd reported within the deadline
    // closes the vehicle's open idle episode (instant banner-clear, not
    // waiting for the cron); one planned after it leaves the episode open
    // (docs/33 §4.3 — the hook decides from the planned `departureAt`). The
    // hook itself catches everything; the belt-and-suspenders `.catch()` keeps
    // a hook failure from ever breaking add(). No-op when the service isn't
    // wired (unit tests).
    if (this.guaranteeWatchdog) {
      void this.guaranteeWatchdog
        .onDelegationCreated(row.vehicleId, row.id, row.departureAt)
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
   * Web Push leg of a wyjazd event (docs/35 decisions 3, 16, 20, 35): a new
   * `zgloszony` → eksport, a forward flip to `gotowy` → weryfikator. Only the
   * delayed fan-out job is enqueued here; recipients, texts and the status
   * re-check happen in the `push-send` worker after the `@Audit` transaction
   * committed. Fire-and-forget: not awaited (no delay for the request), and
   * every failure — a synchronous one included — ends in a WARN line, never
   * in the caller. `ready` carries `readyAt` so that a re-flip after a rollback
   * is a new job. No-op without the notifier (unit fakes).
   */
  private _pushWyjazd(event: 'announced' | 'ready', row: DelegationRow): void {
    const push = this.push;
    if (!push) return;
    void Promise.resolve()
      .then(() =>
        event === 'announced'
          ? push.notifyAnnounced(row.id)
          : push.notifyReady(row.id, row.readyAt ?? new Date()),
      )
      .catch((err: unknown) => {
        this.logger.warn({
          msg: 'push wyjazd enqueue failed (non-fatal)',
          event,
          delegationId: row.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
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
      // The side number (docs/32) — the mails name the tractor with
      // `formatVehicleLabel` («plate · side», plate first since 2026-11-19),
      // the carrier included (D5).
      const sideNumber = row.vehicle?.sideNumber ?? null;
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
              sideNumber,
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
            sideNumber,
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

    // scope: which outings the caller may cancel — admin any ACTIVE status,
    // przewoznik only its own (Delegation.carrierId ↔ Carrier.userId) and only
    // `zgloszony`; anyone else 403. The admin status widening has no catalog
    // permission (`delegations.cancel` is held by both), so it stays on the
    // role (docs/25 §0, §3 B3).
    //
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
        ...manualCancelStamp(user),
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
      ...manualCancelStamp(user),
    });
    return this.toDto(updated, user);
  }

  // ── Restore («Przywróć», docs/33 §4.2) ──────────────────

  /**
   * `POST /delegations/:id/restore` — `delegations.restore` (admin). Takes an
   * AUTO-cancelled wyjazd back to `zgloszony` — the one documented exception to
   * the terminal `anulowany` (`delegation-state-machine.ts` header; not a
   * table edge). Order of the refusals:
   *   1. 404 — no such (non-deleted) wyjazd;
   *   2. 422 `DELEGATION_NOT_RESTORABLE` — not `anulowany` + `auto_stale` +
   *      never restored (`isRestorableAutoCancel`);
   *   3. 422 `DELEGATION_RESTORE_VEHICLE_INACTIVE` — the vehicle is switched
   *      off or deleted, or its carrier is deleted / inactive (decision 20);
   *   3a. 422 `VEHICLE_AWAITING_ASSIGNMENT` — the vehicle has no planista or
   *      no team (stage A, 2026-11-13; `extensions.missing` names which);
   *   4. 409 — the vehicle, trailer or driver already has another active wyjazd (the create-time
   *      ≤ 1-active rule, same message);
   *   5. 422 `DELEGATION_NOT_RESTORABLE` — the conditional update matched
   *      nothing (a concurrent restore / change won the race).
   * Writes `status = zgloszony`, `restoredAt = now`, `restoredById = caller`,
   * `plannerId` = the vehicle's CURRENT planista (docs/29 R5/R6); keeps the
   * cancel stamp (decision 18) and `reportedAt` / `departureAt` /
   * `lateNotice`. All in the `@Audit('delegation.restore')` transaction. Then,
   * fire-and-forget: the watchdog resolve-hook (an open episode closes if the
   * restored wyjazd silences it, §4.3) and the notice to carrier / opiekun /
   * planista. Returns the wyjazd as `GET /delegations/:id` does.
   */
  async restore(user: AuthUser, id: string): Promise<DelegationDto> {
    const row = await this.delegations.findById(id);
    if (!row) throw new NotFoundException('Delegacja nie znaleziona');
    if (!isRestorableAutoCancel(row)) throw notRestorable();
    const plannerId = await this._requireRestorableVehicle(row.vehicleId);
    await this._assertVehicleNotOnActiveTrip(row.vehicleId);
    await this._assertTrailerNotOnActiveTrip(row.trailerId);
    await this._assertDriverNotOnActiveTrip(row.driverId);

    AuditContext.setBefore({
      status: row.status,
      restoredAt: null,
      plannerId: row.plannerId,
    });
    const restoredAt = new Date();
    const restored = await this.delegations.restoreAutoCancelled(row.id, {
      restoredAt,
      restoredById: user.sub,
      plannerId,
    });
    if (!restored) throw notRestorable();

    const updated = await this.delegations.findById(row.id);
    if (!updated) throw new NotFoundException('Delegacja nie znaleziona');
    this._afterRestore(updated, user);
    return this.toDto(updated, user);
  }

  /**
   * Decision 20 — a wyjazd is restored only onto a usable vehicle of a live
   * carrier (the refusal of `add()` for an inactive vehicle). Stage A
   * (2026-11-13) — and, like `add()`, only onto a vehicle with a planista AND
   * a team: 422 `VEHICLE_AWAITING_ASSIGNMENT`, here with the reason named
   * (the caller is an admin). Returns the vehicle's current `plannerId`.
   */
  private async _requireRestorableVehicle(vehicleId: string): Promise<string> {
    const state = await this.delegations.findRestoreVehicleState(vehicleId);
    if (!state.vehicle || !state.vehicle.active || state.carrierInactive) {
      throw new UnprocessableEntityException({
        message:
          'Nie można przywrócić wyjazdu — ciągnik jest wyłączony lub usunięty albo przewoźnik jest nieaktywny.',
        extensions: { code: DELEGATION_RESTORE_VEHICLE_INACTIVE_CODE },
      });
    }
    const gaps = vehicleAssignmentGaps(state.vehicle);
    if (state.vehicle.plannerId === null || gaps.length > 0) {
      throw new UnprocessableEntityException({
        message: `Nie można przywrócić wyjazdu — ciągnik nie ma ${gaps
          .map((g) => RESTORE_ASSIGNMENT_GAP_PL[g])
          .join(' ani ')}. Uzupełnij przypisanie w edycji ciągnika.`,
        extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE, missing: gaps },
      });
    }
    return state.vehicle.plannerId;
  }

  /**
   * Side effects of a restore — both fire-and-forget, never breaking the
   * response (the same posture as `add()`): the watchdog resolve-hook
   * (non-throwing; `.catch` is belt-and-suspenders) and the notice. No-ops
   * when the services are not wired (unit tests).
   */
  private _afterRestore(row: DelegationRow, user: AuthUser): void {
    const warn = (msg: string) => (err: unknown) =>
      this.logger.warn({
        msg,
        delegationId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    if (this.guaranteeWatchdog) {
      void this.guaranteeWatchdog
        .onDelegationCreated(row.vehicleId, row.id, row.departureAt)
        .catch(warn('guarantee watchdog resolve-hook after restore failed (non-fatal)'));
    }
    if (this.notices && row.restoredAt) {
      void this.notices
        .sendRestored(
          {
            delegationId: row.id,
            carrierId: row.carrierId,
            plannerId: row.plannerId,
            plateNumber: row.vehicle?.plateNumber ?? '—',
            sideNumber: row.vehicle?.sideNumber ?? null,
            carrierName: row.carrier?.name ?? row.carrier?.login ?? '—',
            departureAt: row.departureAt,
            departureCountry: row.departureCountry,
            departurePostalCode: row.departurePostalCode,
            driverName: row.driverNameSnapshot,
            cancelledAt: row.cancelledAt,
            restoredAt: row.restoredAt,
            plannerName: row.planner ? (row.planner.name ?? row.planner.login) : null,
          },
          user.sub,
        )
        .catch(warn('delegation restore notice failed (non-fatal)'));
    }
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
    this._auditMarkReady(row, dto);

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
    // Forward flip only (a rollback notifies nobody): Web Push to weryfikator
    // (docs/35) and the carrier mail — both fire-and-forget.
    if (!dto.rollback) {
      this._pushWyjazd('ready', updated);
      void this._notifyWyjazd('ready', updated);
    }
    return this.toDto(updated, user);
  }

  /**
   * Audit contribution of `markReady`, called after the edge is validated and
   * before the write: names the row by the branch taken (`rollbackReady` vs
   * the decorator's default `markReady`) and stashes the pre-mutation values
   * of the fields the transition touches, so the row's diff reads
   * `gotowy → zgloszony` (+ the cleared sped number). The interceptor trims
   * `before` to the keys present in the response DTO. No-op outside an audited
   * request (`AuditContext` contract).
   */
  private _auditMarkReady(row: DelegationRow, dto: MarkReadyDto): void {
    if (dto.rollback) AuditContext.setAction(MARK_READY_AUDIT_ACTIONS.rollback);
    AuditContext.setBefore({
      status: row.status,
      spedOrderNumber: row.spedOrderNumber,
      readyById: row.readyById,
      readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    });
  }

  /**
   * `POST /delegations/:id/in-transit` — weryfikator|admin. `gotowy → w_trasie`.
   *
   * `actualDepartureAt` is a **full datetime** (`YYYY-MM-DDTHH:mm:ssZ`) — the
   * ACTUAL moment the vehicle started driving. The weryfikator captures the exact
   * time; the linked wniosek's `dateStart` derives from its DAY and `timeFrom`
   * from its wall-clock `HH:mm`. It is Warsaw wall-clock LABELLED UTC (the
   * dialog appends `:00Z`), not a true instant — see docs/19-known-quirks.md
   * #16. It is required and validated:
   *   - not in the future (`<= businessWallClockUtc()`, i.e. not after Warsaw
   *     wall-clock now; datetime granularity),
   *   - not earlier than the reported `departureAt` Warsaw DAY
   *     (`actualDepartureAt >= startOfBusinessDayUtc(departureAt)` — an earlier
   *     same-day start IS allowed).
   *
   * In ONE `prisma.$transaction` (opened by `@Audit('delegation.markInTransit')`):
   *   1. set `actualDepartureAt` + status + `verifiedBy/At` + the departure
   *      snapshots (`_departureSnapshots`: GPS, porozumienie, carrier
   *      documents, break),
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

    // docs/33 §4.4, §4.6 + decision 2026-11-18 — the GPS, document and break
    // snapshots, read on the ambient tx and written in the SAME update as the
    // status flip.
    const snapshots = await this._departureSnapshots(row);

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
      ...snapshots,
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
   * The snapshots a wyjazd takes when it goes `w_trasie` (docs/33 §4.4, §4.6,
   * decisions 9, 12, 22 + user decision 2026-11-18), from data read in the
   * transition's transaction:
   *   - `gpsDeviceNumberAtDeparture` — the registry device mounted in the
   *     vehicle now, or `null` (the wniosek gate needs it; mounting later does
   *     not help, unmounting later does not hurt);
   *   - `agreementEffectiveAtDeparture` — the vehicle «na porozumieniu» now
   *     (shared `isAgreementEffective`), always true / false. The wniosek's
   *     porozumienie gate reads it strictly, like GPS;
   *   - `carrierDocsCompleteAtDeparture` — the carrier has every mandatory
   *     company document now (shared `missingCarrierDocuments` empty), always
   *     true / false. A wniosek / reklamacja of this trip is not blocked by
   *     documents that are missing later (docs/36 decision 16);
   *   - `breakAnchorAt` — the watchdog anchor (`breakAnchorDay`: last `zjechał`
   *     of the vehicle, wall-clock day; `null` when it never returned — a first
   *     wyjazd has no break, 2026-11-12);
   *   - `breakDeadlineAt` — anchor + `GUARANTEE_DEADLINE_WORKING_DAYS` Polish
   *     working days, the watchdog's window; both `null` without an anchor.
   * `markInTransit` is the ONLY entry into `w_trasie` and the only writer of
   * these columns: `zjechał`, cancel, «Przywróć» and later document changes
   * never recompute them. Required dependencies only (repository + shared
   * rules) — the optional watchdog service is not involved, so the snapshot is
   * never skipped.
   */
  private async _departureSnapshots(
    row: DelegationRow,
  ): Promise<
    Pick<
      UpdateDelegationData,
      | 'gpsDeviceNumberAtDeparture'
      | 'agreementEffectiveAtDeparture'
      | 'carrierDocsCompleteAtDeparture'
      | 'breakAnchorAt'
      | 'breakDeadlineAt'
    >
  > {
    const inputs = await this.delegations.findDepartureSnapshotInputs(row.vehicleId, row.id);
    const anchor = breakAnchorDay({ lastReturnAt: inputs.lastReturnAt });
    return {
      gpsDeviceNumberAtDeparture: inputs.gpsDeviceNumber,
      agreementEffectiveAtDeparture: isAgreementEffective(inputs.agreement),
      carrierDocsCompleteAtDeparture: missingCarrierDocuments(inputs.carrierDocuments).length === 0,
      breakAnchorAt: anchor,
      breakDeadlineAt:
        anchor === null ? null : breakDeadlineDay(anchor, this._breakDeadlineWorkingDays()),
    };
  }

  /**
   * Length of the break = the watchdog's window, env
   * `GUARANTEE_DEADLINE_WORKING_DAYS` (docs/33 decision 22). Without a wired
   * `ConfigService` (unit-test fakes only) the env schema's default.
   */
  private _breakDeadlineWorkingDays(): number {
    if (!this.configService) return DEFAULT_BREAK_DEADLINE_WORKING_DAYS;
    return this.configService.get('GUARANTEE_DEADLINE_WORKING_DAYS', { infer: true });
  }

  /**
   * Validates the weryfikator-supplied `actualDepartureAt` (a FULL datetime)
   * against the two business rules, throwing a 422 with a stable machine-readable
   * `code` in the `extensions` envelope (same shape as the `DEPARTURE_IN_PAST` /
   * guarantee gates). `actualDepartureAt` is Warsaw wall-clock LABELLED UTC
   * while `departureAt` is a TRUE UTC instant (docs/19-known-quirks.md #16), so
   * both bounds are first brought into the wall-clock convention:
   *   1. NOT in the future — `actualDepartureAt <= businessWallClockUtc()` at
   *      DATETIME granularity: "now" is Warsaw wall-clock now, labelled UTC the
   *      same way. Against the real `Date.now()` every wall-clock in the last
   *      1 h (CET) / 2 h (CEST) was rejected (UWAGI #1, 2026-10-22). Code
   *      `DEPARTURE_DATE_FUTURE`.
   *   2. NOT earlier than the carrier-reported `departureAt` Warsaw DAY
   *      (`actualDepartureAt >= startOfBusinessDayUtc(departureAt)`). Hard
   *      constraint — the actual start of driving cannot predate the reported
   *      departure day, but an earlier same-day start (e.g. left at 05:00 vs a
   *      reported 08:00) IS allowed. Code `DEPARTURE_BEFORE_REPORTED`.
   */
  private _assertActualDepartureValid(
    actualDepartureAt: Date,
    departureAt: Date,
  ): void {
    if (actualDepartureAt.getTime() > businessWallClockUtc().getTime()) {
      throw new UnprocessableEntityException({
        message: 'Data faktycznego wyjazdu nie może być w przyszłości.',
        extensions: { code: DEPARTURE_DATE_FUTURE_CODE },
      });
    }
    // Lower bound is DAY-granular: the Warsaw calendar date of the TRUE-UTC
    // `departureAt`, at wall-clock midnight (`YYYY-MM-DDT00:00Z`) — the same
    // convention as `actualDepartureAt`. A UTC-day truncation would put a
    // departure reported for 00:00–00:59 CET / 00:00–01:59 CEST on the previous
    // day and let a whole extra day through. Same-day actual departure allowed.
    const reportedDay = startOfBusinessDayUtc(departureAt);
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
   * `HH:mm`). Like `actualDepartureAt` it is Warsaw wall-clock LABELLED UTC
   * (docs/19-known-quirks.md #16). Validated: `<= businessWallClockUtc()` (not
   * after Warsaw wall-clock now) and `>= actualDepartureAt` (you cannot return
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
    // NOTE: the fallback mixes conventions (true-UTC floor vs wall-clock value),
    // so it is lenient by the UTC offset (1–2 h) — accepted, docs/19 #16.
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
   *   1. NOT in the future — `actualReturnAt <= businessWallClockUtc()`: "now"
   *      is Warsaw wall-clock now labelled UTC, the same convention as the
   *      field itself (docs/19-known-quirks.md #16). Against the real
   *      `Date.now()` every wall-clock in the last 1 h (CET) / 2 h (CEST) was
   *      rejected (UWAGI #1, 2026-10-22). Code `RETURN_DATE_FUTURE`.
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
    if (actualReturnAt.getTime() > businessWallClockUtc().getTime()) {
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
   * computation that hard-blocks `add()` — carrier-level only: a marked
   * vehicle / trailer / driver does not flip it (docs/37 decision 7; the
   * record carries `departureBlocked` on `/fleet/my`). The carrier id is
   * resolved from the auth user (same path as `add()`).
   */
  async eligibility(user: AuthUser): Promise<DelegationEligibilityResponse> {
    const carrier = await this._requireCarrierProfile(user);
    const readiness = await this.readiness.forCarrier(carrier.id);
    // docs/33 §4.5 — the current 48-hour threshold, so the new-wyjazd form
    // warns with the same number `add()` will snapshot with.
    const { minNoticeHours } = await this._timeRulesConfig();
    return { canCreate: readiness.ready, minNoticeHours };
  }

  /**
   * The docs/33 §4.9 AppConfig thresholds, with the shared defaults for a
   * missing or unusable row. An unusable stored value is logged (the default
   * is then used), never thrown — a typo in an SQL `UPDATE` must not stop
   * carriers from reporting wyjazdy.
   */
  private async _timeRulesConfig(): Promise<DelegationTimeRulesConfig> {
    const values = await this.delegations.findAppConfigValues(DELEGATION_TIME_RULES_KEYS);
    const { config, invalidKeys } = parseDelegationTimeRulesConfig(values);
    if (invalidKeys.length > 0) {
      this.logger.warn({
        msg: 'delegation time-rules AppConfig value is not a non-negative integer — default used',
        keys: invalidKeys,
      });
    }
    return config;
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
      items: page.map((r) => this._toListItem(r, user, effective)),
      nextCursor: hasNext ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * One list item. `claimIneligibleReason` (the first failing wniosek gate,
   * docs/33 §4.8 — `null` = a wniosek can be filed) rides on:
   * - every item of the carrier's new-wniosek picker (`claimableOnly`, docs/14
   *   §22.5);
   * - in the carrier's normal list (`carrierPortal`, docs/14 §27.6), every
   *   finished (`zjechal`) wyjazd without a wniosek — the «Złóż wniosek» /
   *   «Nie można złożyć wniosku» cell.
   * Both flags are set only in the przewoznik scope branch, so staff lists
   * never carry the key.
   */
  private _toListItem(
    row: DelegationRow,
    user: AuthUser,
    effective: DelegationListFilters,
  ): DelegationDto {
    const dto = this.toDto(row, user);
    const withClaimReason =
      effective.claimableOnly === true ||
      (effective.carrierPortal === true && row.status === 'zjechal' && row.claimId === null);
    return withClaimReason
      ? { ...dto, claimIneligibleReason: claimIneligibleReasonOf(row) }
      : dto;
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
   *  - `planista`   → the trip's snapshot `row.plannerId` must equal
   *    `user.sub` (docs/29 §3.3 — the planista of the trip's period, not the
   *    vehicle's current one).
   *  - `dyspozytor` → row.vehicle.dispatchTeamId must be one of the
   *    dyspozytor's `teamIds` (Phase 11 — team scope, several teams since T3;
   *    a dyspozytor with no team matches nothing → 403).
   *  - `opiekun`    → row.carrierId must be one of the carriers this opiekun
   *    supervises (`Carrier.opiekunId === user.sub`) — docs/03-roles.md#opiekun
   *    («действовать на перевозчиках с другим `opiekunId` (403)»). Mirrors the
   *    `carrierOpiekunId` list scope so a by-id read cannot bypass it.
   *  - admin / eksport / weryfikator → unrestricted (all-access, like their
   *    list branches).
   *  - any other role never reaches here: the route's
   *    `@RequirePermission('delegations.read')` excludes them, notably
   *    `pracownik` (quirk #13).
   */
  private async _assertCanReadOne(
    user: AuthUser,
    row: DelegationRow,
  ): Promise<void> {
    // scope: one outing — przewoznik Delegation.carrierId ↔ Carrier.userId,
    // planista Delegation.plannerId, dyspozytor Vehicle.dispatchTeamId, opiekun
    // Carrier.opiekunId. admin / eksport / weryfikator — and ANY role not listed
    // here — fall through to allowed: an R4 gap that only the route covers
    // (docs/25 §0, R4; deliberately not changed in B3).
    if (user.role === 'przewoznik') {
      const carrier = await this._requireCarrierProfile(user);
      if (row.carrierId !== carrier.id) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'planista') {
      if (row.plannerId !== user.sub) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'dyspozytor') {
      // Phase 11 / T3 — team scope. No team (or a vehicle on none of his
      // teams) → 403.
      if (!isInDispatcherScope(user, row.vehicle?.dispatchTeamId)) {
        throw new ForbiddenException('Brak uprawnień do tej delegacji');
      }
      return;
    }
    if (user.role === 'opiekun') {
      // Carrier scope — the outing's carrier must be one this opiekun
      // supervises. One indexed id-only query; an opiekun with no carriers
      // matches nothing → 403 (never "all"). His ARCHIVED carriers count too
      // (docs/39 decision 7 — their wyjazdy stay readable).
      const owned = await this.carriers.listIdsForOpiekun(user.sub, { includeArchived: true });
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
   * an absent viewer passes the rates through (an explicit branch — `can()`
   * would fail closed on it).
   * Every current request-path caller (add / cancel / restore / markReady /
   * markInTransit / markReturned / list / getOne) has an `AuthUser` in scope
   * and passes it, so the scrub always runs on the wire.
   *
   * docs/33 (2026-11-06): `viewer` also picks the audience of the time-rule
   * fields — the carrier gets `null` for the GPS numbers, the break snapshots
   * and the «Po terminie przerwy» flags (decision 17, `isCarrierAudience`);
   * an absent viewer is internal. Synchronous: everything comes from the row
   * (snapshots), no AppConfig read.
   */
  toDto(row: DelegationRow, viewer?: AuthUser): DelegationDto {
    return {
      id: row.id,
      vehicleId: row.vehicleId,
      vehicle: this._toVehicleMini(row.vehicle, viewer),
      trailerId: row.trailerId,
      trailer: row.trailer,
      driverId: row.driverId,
      driver: row.driver,
      carrierId: row.carrierId,
      carrier: row.carrier,
      // docs/39 §4.10 — the «Archiwum» badge; the wyjazd stays listed.
      carrierArchived: row.carrierArchived === true,
      // docs/29 — the trip's own planista (snapshot); `vehicle.planner` is the
      // vehicle's current one (docs/14 §17.8 shows both when they differ).
      plannerId: row.plannerId,
      planner: row.planner,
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
      // docs/42 stage 2 (docs/14 §27.6) — every role.
      claimNrZgl: row.claimNrZgl ?? null,
      returnOverdue: isReturnOverdue(row, new Date()),
      // docs/33 (docs/14 §22.11) — every role.
      cancelReason: row.cancelReason,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      cancelledBy: row.cancelledBy,
      restoredAt: row.restoredAt ? row.restoredAt.toISOString() : null,
      restoredBy: row.restoredBy,
      lateNotice: row.lateNotice,
      hasGpsAtDeparture: row.gpsDeviceNumberAtDeparture !== null,
      // docs/33 decision 17 — internal roles only; `null` for the carrier.
      ...(isCarrierAudience(viewer)
        ? CARRIER_TIME_RULE_FIELDS
        : internalTimeRuleFields(row)),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * The wire vehicle mini: the rates scrub (`_scrubVehicleRates`), the
   * internal-only `agreementScans` dropped, and the live GPS device as
   * `hasGpsDevice` (every role) + `gpsDeviceNumber` (internal roles only —
   * docs/33 decision 17; the «W trasie» dialog prints it, docs/14 §22.4).
   */
  private _toVehicleMini(
    vehicle: DelegationRow['vehicle'],
    viewer?: AuthUser,
  ): DelegationDto['vehicle'] {
    const scrubbed = this._scrubVehicleRates(vehicle, viewer);
    if (!scrubbed) return null;
    const { agreementScans: _scans, gpsDeviceNumber, ...identity } = scrubbed;
    return {
      ...identity,
      hasGpsDevice: gpsDeviceNumber !== null,
      gpsDeviceNumber: isCarrierAudience(viewer) ? null : gpsDeviceNumber,
    };
  }

  /**
   * Capability scrub of the vehicle mini's four km-guarantee rates
   * (`vehicles.rates.read`, docs/25 §3 B3). The rates are SENSITIVE commercial
   * data: every delegation-reading role holds the right EXCEPT `dyspozytor`,
   * which is excluded per docs/14-design-system.md §6.4.2 / §6.15 (planista
   * joined the rates-visible group on 2026-06-26). For a viewer without it all
   * four are forced to `null` — so the wire payload matches visibility
   * (deliberately STRONGER than the UI-only exclusion on `VehicleDto`; no IDOR
   * leak here). The absent-viewer internal path passes the values through
   * unchanged — an EXPLICIT branch, because `can()` fails closed on a missing
   * user; a rate is already `null` when the vehicle has no negotiated value for
   * that lane.
   *
   * Kept as the SINGLE scrub point, invoked from `toDto` (via
   * `_toVehicleMini`), so every producer (create / cancel / status
   * transitions / list / getOne) is covered.
   */
  private _scrubVehicleRates(
    vehicle: DelegationRow['vehicle'],
    viewer?: AuthUser,
  ): DelegationRow['vehicle'] {
    if (!vehicle) return vehicle;
    // No viewer = an internal mapping, not a request: pass through (see above).
    if (!viewer || can(viewer, 'vehicles.rates.read')) return vehicle;
    return {
      ...vehicle,
      rateDe: null,
      rateUe: null,
      rateExport: null,
      rateImport: null,
      // «+ opłaty drogowe» is part of the pricing — scrubbed with the rates.
      ratesPlusTolls: null,
    };
  }

  // ── Internals ───────────────────────────────────────────

  /**
   * Throws a generic 422 with a STABLE machine-readable `code` when the
   * carrier is not ready to register a delegation. The frontend matches on
   * `extensions.code === 'CARRIER_NOT_READY'` (the established machine-field
   * convention — same `extensions` bag the claims vehicle-cooldown 422 uses)
   * and renders a "skontaktuj się ze swoim opiekunem" banner. We deliberately
   * leak NO detail about which item is missing — an incomplete fleet and the
   * carrier's own «braki danych» (docs/36 decisions 1, 11, 12: its marks,
   * missing mandatory documents) answer the same code. A marked vehicle /
   * trailer / driver is NOT a carrier-level block since docs/37 decision 7 —
   * see {@link _assertRecordsAvailable}.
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
    // scope: the caller's own carrier — Carrier.userId = user.sub; only a
    // przewoznik has one (docs/25 §0).
    if (user.role !== 'przewoznik') {
      throw new ForbiddenException('Wymaga konta przewoźnika');
    }
    const carrierId = await this.carriers.findIdByUserId(user.sub);
    if (!carrierId) {
      throw new ForbiddenException('Brak profilu przewoźnika');
    }
    return { id: carrierId };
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
  ): Promise<OwnedVehicle> {
    const v = await this.vehicles.findById(vehicleId);
    if (!v || v.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowy pojazd');
    }
    if (!v.active) {
      throw new UnprocessableEntityException('Pojazd jest nieaktywny');
    }
    return {
      id: v.id,
      pendingFields: v.pendingFields,
      plateNumber: v.plateNumber,
      plannerId: v.plannerId,
      dispatchTeamId: v.dispatchTeamId,
    };
  }

  /**
   * Stage A (user decisions 2, 3 — 2026-11-13): a wyjazd needs a vehicle with
   * BOTH a planista and a team (`vehicleAssignmentGaps`; an inactive team is a
   * team). Otherwise 422 `VEHICLE_AWAITING_ASSIGNMENT` with the NEUTRAL
   * carrier text — no «planista» / «zespół», which of the two is missing goes
   * only to the log. Not `CARRIER_NOT_READY`: the carrier is ready, this
   * vehicle is not. Returns the planista (the trip's snapshot).
   */
  private _assertVehicleAssigned(vehicle: OwnedVehicle): string {
    const gaps = vehicleAssignmentGaps(vehicle);
    if (vehicle.plannerId !== null && gaps.length === 0) return vehicle.plannerId;
    this.logger.log({
      msg: 'delegation refused — vehicle awaiting assignment',
      vehicleId: vehicle.id,
      missing: gaps,
    });
    throw new UnprocessableEntityException({
      message: VEHICLE_AWAITING_ASSIGNMENT_MESSAGE,
      extensions: { code: VEHICLE_AWAITING_ASSIGNMENT_CODE },
    });
  }

  /** The carrier's own, active trailer (same gate as the vehicle / driver). */
  private async _requireOwnedTrailer(
    carrierId: string,
    trailerId: string,
  ): Promise<OwnedRecord> {
    const t = await this.trailers.findById(trailerId);
    if (!t || t.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowa naczepa');
    }
    if (!t.active) {
      throw new UnprocessableEntityException('Naczepa jest nieaktywna');
    }
    return { id: t.id, pendingFields: t.pendingFields };
  }

  /** The carrier's own, active driver + the trip's name / phone snapshot. */
  private async _requireOwnedDriver(
    carrierId: string,
    driverId: string,
  ): Promise<OwnedDriver> {
    const d = await this.drivers.findById(driverId);
    if (!d || d.carrierId !== carrierId) {
      throw new UnprocessableEntityException('Nieprawidłowy kierowca');
    }
    if (!d.active) {
      throw new UnprocessableEntityException('Kierowca jest nieaktywny');
    }
    return {
      id: d.id,
      pendingFields: d.pendingFields,
      name: `${d.firstName} ${d.lastName}`.trim(),
      phone: d.phone,
    };
  }

  /**
   * docs/37 §5.2 decisions 7, 12 — a vehicle / trailer / driver holding ANY
   * «Do uzupełnienia» mark (shared `blocksDeparture`; the FULL marks from the
   * repository row — rate and non-field keys included) cannot be taken into a
   * new wyjazd. 422 `DELEGATION_RECORD_UNAVAILABLE` with `extensions.kinds` =
   * every failing kind of this request at once (`vehicle` → `trailer` →
   * `driver`) and the NEUTRAL text: the carrier learns that the record waits
   * for data at myfloat, never which field (docs/36 decision 11) — the keys
   * stay in staff views, the log carries only the ids. Only this record is
   * blocked: the carrier stays ready (`CARRIER_NOT_READY` is his own marks /
   * documents) and may pick another one.
   */
  private _assertRecordsAvailable(records: {
    vehicle: OwnedRecord;
    trailer: OwnedRecord;
    driver: OwnedRecord;
  }): void {
    const kinds = DELEGATION_RECORD_KINDS.filter((kind) =>
      blocksDeparture(records[kind].pendingFields),
    );
    if (kinds.length === 0) return;
    this.logger.log({
      msg: 'delegation refused — record awaiting data',
      kinds,
      ids: Object.fromEntries(kinds.map((kind) => [kind, records[kind].id])),
    });
    throw new UnprocessableEntityException({
      message: DELEGATION_RECORD_UNAVAILABLE_MESSAGE,
      extensions: { code: DELEGATION_RECORD_UNAVAILABLE_CODE, kinds },
    });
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

    // scope: which outings the list returns — admin all, opiekun
    // Carrier.opiekunId, eksport / weryfikator all with the active-board floor,
    // przewoznik Carrier.userId, planista Delegation.plannerId, dyspozytor
    // Vehicle.dispatchTeamId; anyone else 403 (docs/25 §0).
    //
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
        // docs/39 decision 7 — an archived carrier of his keeps its wyjazdy
        // list (the `carrierOpiekunId` relation filter below has no
        // `deletedAt` either, so the unfiltered list already holds them).
        const owned = await this.carriers.listIdsForOpiekun(user.sub, { includeArchived: true });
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
    //     `{zgloszony, gotowy, w_trasie}` (`ACTIVE_DELEGATION_STATUSES`) via
    //     `statusIn`.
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
        // docs/14 §27.6 — departure order + the carrier word search.
        carrierPortal: true,
        ...(claimable ? { claimableOnly: true } : {}),
      };
    }
    if (user.role === 'planista') {
      // Planista sees ONLY the trips he leads — the trip's snapshot
      // `Delegation.plannerId === user.sub` (docs/29 §3.3; was the vehicle's
      // live `plannerId` before). After a transfer the previous planista keeps
      // the trips of his period, the new one sees trips from the transfer on
      // (R5/R6). Server identity wins, so a client-supplied `carrierId` /
      // `vehicleId` is stripped to stop the planista pivoting outside it.
      const { carrierId: _carrierId, vehicleId: _vehicleId, ...planRest } =
        rest;
      return { ...planRest, plannerId: user.sub };
    }
    if (user.role === 'dyspozytor') {
      // Phase 11 / T3 — dyspozytor sees ONLY delegations of vehicles on his
      // teams (docs/03-roles.md#dyspozytor). Server identity wins: a
      // client-supplied `carrierId` / `vehicleId` is dropped so the dyspozytor
      // cannot pivot outside his teams' fleet (same posture as the przewoznik
      // scope). A dyspozytor with NO team passes `[]` → 0 rows (never "all").
      const { carrierId: _carrierId, vehicleId: _vehicleId, ...dysRest } = rest;
      return {
        ...dysRest,
        dispatchTeamIds: dispatcherTeamIds(user),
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

/**
 * Is the viewer the carrier — the audience docs/33 decision 17 keeps the
 * staff-only time-rule fields from (device numbers, break snapshots, «Po
 * terminie przerwy»)?
 *
 * scope: an audience, not a capability — the przewoznik role is the owner of
 * the data (`Carrier.userId`), and no grantable right makes another role a
 * carrier (docs/25 §0, R4). Every other role that reads delegations
 * (opiekun, admin, planista, dyspozytor, eksport, weryfikator) is internal; an
 * absent viewer (internal mapping, no request) too — the rates-scrub stance.
 */
function isCarrierAudience(viewer?: AuthUser): boolean {
  return viewer?.role === 'przewoznik';
}

/**
 * The internal-only docs/33 fields: the GPS snapshot number, the break
 * snapshots (`YYYY-MM-DD`) and the ready-made «Po terminie przerwy» flags for
 * the actual and the planned departure day (decision 28 working-day rule —
 * `delegationBreakFacts`). The flags are `null` without snapshots, the actual
 * one also without an actual departure.
 */
function internalTimeRuleFields(row: DelegationRow): InternalTimeRuleFields {
  const facts = delegationBreakFacts({
    breakAnchorAt: row.breakAnchorAt,
    breakDeadlineAt: row.breakDeadlineAt,
    departureAt: row.departureAt,
    actualDepartureAt: row.actualDepartureAt,
  });
  return {
    gpsDeviceNumberAtDeparture: row.gpsDeviceNumberAtDeparture,
    breakAnchorAt: row.breakAnchorAt ? toIsoDay(row.breakAnchorAt) : null,
    breakDeadlineAt: row.breakDeadlineAt ? toIsoDay(row.breakDeadlineAt) : null,
    pastBreakDeadline: facts?.actualPastDeadline ?? null,
    plannedPastBreakDeadline: facts?.plannedPastDeadline ?? null,
  };
}

/** `YYYY-MM-DD` of a `@db.Date` value (UTC midnight). */
function toIsoDay(day: Date): string {
  return day.toISOString().slice(0, 10);
}

/**
 * docs/14 §27.6 (P5a) — «Powrót opóźniony»: the outing is still `w_trasie`
 * and the Warsaw business day is already after the planned return day. The
 * plan day itself is not late; the next Warsaw midnight is.
 */
export function isReturnOverdue(
  row: Pick<DelegationRow, 'status' | 'plannedReturnAt'>,
  now: Date,
): boolean {
  return row.status === 'w_trasie' && isPastBusinessDay(toIsoDay(row.plannedReturnAt), now);
}

/**
 * The docs/33 cancel stamp of a person's cancel (carrier or admin): reason
 * `manual`, now (true UTC), the actor. Written in the same update as
 * `status: 'anulowany'` (CHECK: `cancelReason` ⇔ `cancelledAt`). The cron's
 * `auto_stale` stamp (stage 4) carries no actor.
 */
function manualCancelStamp(
  user: AuthUser,
): Pick<UpdateDelegationData, 'cancelReason' | 'cancelledAt' | 'cancelledById'> {
  return { cancelReason: 'manual', cancelledAt: new Date(), cancelledById: user.sub };
}

/**
 * 422 `DELEGATION_NOT_RESTORABLE` (docs/33 §4.2) — the wyjazd is not an
 * auto-cancelled, never-restored one, or a concurrent change got there first.
 * The web shows «Tego wyjazdu nie można już przywrócić — dane się zmieniły»
 * (docs/14 §22.3).
 */
function notRestorable(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    message:
      'Tego wyjazdu nie można przywrócić — przywrócić można tylko wyjazd anulowany automatycznie, i tylko raz.',
    extensions: { code: DELEGATION_NOT_RESTORABLE_CODE },
  });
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
