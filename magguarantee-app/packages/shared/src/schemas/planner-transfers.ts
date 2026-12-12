// Vehicle planner transfer (docs/29) — request → approval, planista history.
//
// Source of truth for:
//   POST /vehicles/:id/planner-transfers        — file a request
//   GET  /vehicles/:id/planner-history          — assignments + requests of one vehicle
//   GET  /planner-transfers?scope=&status=      — inbox ("decide") / own requests ("mine")
//   POST /planner-transfers/:id/approve|reject|cancel
//   POST /vehicles/:id/planner/unassign         — remove the planista (stage B, 2026-11-13)
//   POST /vehicles/:id/planner-resignation      — the planista asks to be taken off (2026-11-17)
// per docs/13-api-design.md#vehicle-planner-transfers and docs/29 §3, §12, §13.
//
// After creation a vehicle changes its planista ONLY through a request that an
// admin or the lider of the CURRENT planista approves (R1–R4). Nobody is
// notified (R9): the lists below are the only way anyone learns about a
// request or its outcome, so every free-text field travels in full.
//
// Revised 2026-11-13, stage B: the same deciders (admin, the lider of the
// current planista) may also REMOVE the planista from a vehicle, with a
// reason, while it has no unfinished trip (docs/29 §12). The vehicle is then
// «bez planisty» until a new one is set in the vehicle edit form (stage A).
//
// Revised 2026-11-17, «Zrezygnuj z ciągnika» (docs/29 §13): the vehicle's
// current planista may ASK to be taken off it — a request of kind
// `resignation`, with no target, in the same table, inbox and lifecycle as a
// transfer. The same deciders approve (= the stage-B removal, written by the
// same code) or refuse it.
//
// The shared package cannot import `@magguarantee/database`; the three Prisma
// enums are mirrored as Zod enums — keep them in lockstep with schema.prisma.

import { z } from 'zod';

import { IsoDateTimeSchema, RoleSchema, UuidSchema } from './common';
import { TeamRefSchema } from './teams';

// ─── Machine codes (`extensions.code` of the RFC 7807 envelope) ──────────

/**
 * 409 — the vehicle already has a `pending` request (U4, one per vehicle) — of
 * EITHER kind: a pending transfer blocks filing a resignation and vice versa
 * (2026-11-17).
 */
export const PLANNER_TRANSFER_ALREADY_PENDING = 'PLANNER_TRANSFER_ALREADY_PENDING' as const;
/** 409 — the request is no longer `pending` (decided or cancelled meanwhile). */
export const PLANNER_TRANSFER_NOT_PENDING = 'PLANNER_TRANSFER_NOT_PENDING' as const;
/**
 * 409 — the vehicle's planista is no longer the request's `fromPlanner` (U6:
 * the request is stale — approve it is refused; reject/cancel still work).
 */
export const PLANNER_TRANSFER_PLANNER_CHANGED = 'PLANNER_TRANSFER_PLANNER_CHANGED' as const;
/**
 * 422 — the target is not an active planista, or is the vehicle's current
 * planista (U2). Checked on filing and again on approval (U6).
 */
export const PLANNER_TRANSFER_TARGET_INVALID = 'PLANNER_TRANSFER_TARGET_INVALID' as const;
/**
 * 422 — the vehicle is switched off (`active=false`); filing and approving are
 * refused — a transfer and (2026-11-17) a resignation alike.
 */
export const PLANNER_TRANSFER_VEHICLE_INACTIVE = 'PLANNER_TRANSFER_VEHICLE_INACTIVE' as const;
/** 422 — the vehicle has no planista at all, so there is nothing to transfer FROM. */
export const PLANNER_TRANSFER_NO_CURRENT_PLANNER = 'PLANNER_TRANSFER_NO_CURRENT_PLANNER' as const;
/**
 * 422 — `reason` (filing a transfer or a resignation / rejection / removing the
 * planista — stage B) is blank, shorter than 3 or longer than 500 chars (U3).
 */
export const PLANNER_TRANSFER_REASON_INVALID = 'PLANNER_TRANSFER_REASON_INVALID' as const;
/**
 * 403 — the caller may not FILE a request for this vehicle: a planista who is
 * not the vehicle's current planista, or a role outside admin / opiekun /
 * planista. An admin files for any vehicle (U1 reversed 2026-10-23); an
 * opiekun of another carrier is refused earlier by the ownership guard.
 */
export const PLANNER_TRANSFER_REQUEST_FORBIDDEN = 'PLANNER_TRANSFER_REQUEST_FORBIDDEN' as const;
/** 403 — the caller is neither an admin nor the (current) lider of `fromPlanner` (R3, U10). */
export const PLANNER_TRANSFER_NOT_DECIDER = 'PLANNER_TRANSFER_NOT_DECIDER' as const;
/**
 * 403 — the author (an admin or a lider) may not decide his own request (R4,
 * absolute): another admin or the lider of `fromPlanner` decides it.
 */
export const PLANNER_TRANSFER_DECIDER_IS_REQUESTER = 'PLANNER_TRANSFER_DECIDER_IS_REQUESTER' as const;
/** 403 — a lider may not decide a request that hands the vehicle to himself; only an admin can (R4). */
export const PLANNER_TRANSFER_DECIDER_IS_TARGET = 'PLANNER_TRANSFER_DECIDER_IS_TARGET' as const;
/** 403 — only the author may cancel his own `pending` request (U4). */
export const PLANNER_TRANSFER_CANCEL_NOT_AUTHOR = 'PLANNER_TRANSFER_CANCEL_NOT_AUTHOR' as const;

// ─── Removing the planista (stage B, 2026-11-13, docs/29 §12) ─────────────

/**
 * 422 — `POST /vehicles/:id/planner/unassign` and (2026-11-17) the approval of
 * a `resignation` request: the vehicle has an unfinished trip (`zgloszony` /
 * `gotowy` / `w_trasie`, not soft-deleted). The planista can be removed only
 * once it is finished or cancelled. Nothing is written (the resignation stays
 * `pending`).
 */
export const VEHICLE_HAS_ACTIVE_DELEGATION = 'VEHICLE_HAS_ACTIVE_DELEGATION' as const;
/**
 * 409 — `POST /vehicles/:id/planner/unassign`: the vehicle's planista is no
 * longer the one the caller is removing (`plannerId` of the body) — removed
 * already, changed by an approved transfer, or the vehicle has none. Also the
 * lost compare-and-set of the removal itself. Nothing is written; the client
 * re-reads the vehicle and its journal.
 */
export const VEHICLE_PLANNER_CHANGED = 'VEHICLE_PLANNER_CHANGED' as const;
/**
 * 403 — `POST /vehicles/:id/planner/unassign`: the caller is neither an admin
 * nor the CURRENT lider (`lider = true` now) of the planista being removed —
 * the same authority that decides his transfer requests (R3, U10). A role
 * without `vehicles.planner_transfer.decide` is refused earlier by the
 * permissions guard (403 without a code).
 */
export const VEHICLE_PLANNER_UNASSIGN_FORBIDDEN = 'VEHICLE_PLANNER_UNASSIGN_FORBIDDEN' as const;

// ─── The planista asks to be taken off (2026-11-17, docs/29 §13) ──────────

/**
 * 403 — `POST /vehicles/:id/planner-resignation`: the caller is not the
 * vehicle's CURRENT planista (`role = planista` and `Vehicle.plannerId = me`).
 * Nobody files a resignation on somebody else's behalf — an admin, an opiekun,
 * a lider, another planista all get this code (a role without
 * `vehicles.planner_transfer.request` is refused earlier by the permissions
 * guard, 403 without a code).
 */
export const PLANNER_RESIGNATION_FORBIDDEN = 'PLANNER_RESIGNATION_FORBIDDEN' as const;

// ─── Enums (mirror of the Prisma enums) ──────────────────

/**
 * Mirror of Prisma `PlannerTransferKind` (2026-11-17): `transfer` — hand the
 * vehicle over to `toPlanner`; `resignation` — the planista asks to be taken
 * off it: `toPlanner` is `null`, the author is always `fromPlanner` himself,
 * and an approval removes him like `POST /vehicles/:id/planner/unassign`.
 */
export const PlannerTransferKindSchema = z.enum(['transfer', 'resignation']);
export type PlannerTransferKind = z.infer<typeof PlannerTransferKindSchema>;

/** Mirror of Prisma `PlannerTransferStatus`. `pending` is the only open state. */
export const PlannerTransferStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'cancelled',
]);
export type PlannerTransferStatus = z.infer<typeof PlannerTransferStatusSchema>;

/** The three terminal statuses — the «Rozpatrzone» tab. */
export const PLANNER_TRANSFER_DECIDED_STATUSES = ['approved', 'rejected', 'cancelled'] as const;

/**
 * Mirror of Prisma `PlannerAssignmentSource`: `create` — the first planista set
 * in the vehicle-create form (R7); `assign` (2026-11-13) — a planista set
 * LATER in the vehicle edit form on a vehicle that has none: created without
 * one, or (stage B) whose previous planista was removed (`validFrom` = the
 * moment of the assignment, `actor` = who set him, no request); `transfer` —
 * opened by an approved request; `backfill` — written
 * by the migration for vehicles that predate the feature (who led them before
 * is unknown, `validFrom` = the vehicle's `createdAt`).
 */
export const PlannerAssignmentSourceSchema = z.enum(['create', 'assign', 'transfer', 'backfill']);
export type PlannerAssignmentSource = z.infer<typeof PlannerAssignmentSourceSchema>;

/**
 * How a CLOSED journal row ended (stage B, 2026-11-13) — derived, not stored:
 * `unassign` — the planista was removed from the vehicle (the row carries who
 * and why: `VehiclePlannerAssignment.endReason IS NOT NULL`); `resignation`
 * (2026-11-17) — removed the same way, but on his OWN request, approved by an
 * admin / his lider (`endTransferId IS NOT NULL` — the request is the row's
 * `closeTransfer`); `transfer` — an approved request handed the vehicle on (the
 * next row is the `transfer` row opened at the same instant). An open row has
 * no close source (`null`).
 */
export const PlannerAssignmentCloseSourceSchema = z.enum(['transfer', 'unassign', 'resignation']);
export type PlannerAssignmentCloseSource = z.infer<typeof PlannerAssignmentCloseSourceSchema>;

// ─── Request bodies ──────────────────────────────────────

/**
 * Limits of every free-text reason (filing, rejection, removing the planista),
 * after trimming (U3). 500 is also the DB CHECK of `endReason` (stage B).
 */
export const PLANNER_TRANSFER_REASON_MIN = 3;
export const PLANNER_TRANSFER_REASON_MAX = 500;

/** Human fallback for {@link PLANNER_TRANSFER_REASON_INVALID} — the web localises by code. */
export const PLANNER_TRANSFER_REASON_MESSAGE =
  `Powód musi mieć od ${PLANNER_TRANSFER_REASON_MIN} do ${PLANNER_TRANSFER_REASON_MAX} znaków.`;

/**
 * The reason's trimmed length is a BUSINESS rule with a machine code, not a
 * shape error: the issue carries `params.code`, so `ZodValidationPipe` answers
 * 422 + `extensions.code = PLANNER_TRANSFER_REASON_INVALID` (docs/13 «Формат
 * ответов») instead of 400 — the web shows it under the field (docs/14 §17.12
 * A4). A non-string `reason` stays a plain 400.
 */
function refineReason(
  value: { reason?: string },
  ctx: z.RefinementCtx,
): void {
  const length = (value.reason ?? '').trim().length;
  if (length >= PLANNER_TRANSFER_REASON_MIN && length <= PLANNER_TRANSFER_REASON_MAX) {
    return;
  }
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ['reason'],
    message: PLANNER_TRANSFER_REASON_MESSAGE,
    params: { code: PLANNER_TRANSFER_REASON_INVALID },
  });
}

/** Underlying object — exported so the web form can compose it (`zodResolver`). */
export const CreatePlannerTransferObjectSchema = z
  .object({
    /** The planista the vehicle should go to — any active planista except the current one (U2). */
    toPlannerId: UuidSchema,
    /** Why — required, 3..500 chars after trimming (U3). */
    reason: z.string(),
  })
  .strict();

/** `POST /vehicles/:id/planner-transfers` body. `reason` is trimmed on output. */
export const CreatePlannerTransferSchema = CreatePlannerTransferObjectSchema
  .superRefine(refineReason)
  .transform((d) => ({ ...d, reason: d.reason.trim() }));
export type CreatePlannerTransferDto = z.infer<typeof CreatePlannerTransferSchema>;

/** Underlying object of the rejection body. */
export const RejectPlannerTransferObjectSchema = z
  .object({
    /** Rejection reason — required (U3); the author reads it on his list (R9: no mail). */
    reason: z.string(),
  })
  .strict();

/** `POST /planner-transfers/:id/reject` body. `reason` is trimmed on output. */
export const RejectPlannerTransferSchema = RejectPlannerTransferObjectSchema
  .superRefine(refineReason)
  .transform((d) => ({ reason: d.reason.trim() }));
export type RejectPlannerTransferDto = z.infer<typeof RejectPlannerTransferSchema>;

/**
 * `POST /planner-transfers/:id/approve` body — an optional comment (U3). Blank
 * (or whitespace-only) means "no comment" and is stored as NULL.
 */
export const ApprovePlannerTransferSchema = z
  .object({
    comment: z
      .string()
      .max(PLANNER_TRANSFER_REASON_MAX)
      .optional()
      .transform((v) => {
        const t = v?.trim();
        return t ? t : undefined;
      }),
  })
  .strict();
export type ApprovePlannerTransferDto = z.infer<typeof ApprovePlannerTransferSchema>;

/**
 * Underlying object of the removal body (stage B) — exported so the web dialog
 * can compose it (`zodResolver`).
 *
 * `plannerId` — the planista the caller is removing, i.e. the one his screen
 * shows (`VehicleDto.plannerId` / `VehiclePlannerHistoryDto.currentPlannerId`).
 * A compare-and-set token: when the vehicle's planista is no longer this one
 * (removed already, changed by an approved transfer) the api answers 409
 * {@link VEHICLE_PLANNER_CHANGED} instead of removing somebody the caller
 * never saw.
 */
export const UnassignVehiclePlannerObjectSchema = z
  .object({
    plannerId: UuidSchema,
    /** Why — required, 3..500 chars after trimming (user decision 5, like U3). */
    reason: z.string(),
  })
  .strict();

/**
 * `POST /vehicles/:id/planner/unassign` body. `reason` is trimmed on output; a
 * blank / too short / too long one is 422 {@link PLANNER_TRANSFER_REASON_INVALID}
 * (the same rule and code as filing and rejecting a request).
 */
export const UnassignVehiclePlannerSchema = UnassignVehiclePlannerObjectSchema
  .superRefine(refineReason)
  .transform((d) => ({ ...d, reason: d.reason.trim() }));
export type UnassignVehiclePlannerDto = z.infer<typeof UnassignVehiclePlannerSchema>;

/**
 * Underlying object of the resignation body (2026-11-17) — exported so the web
 * dialog can compose it (`zodResolver`). No target and no planista id: the
 * author IS the planista being taken off (the api reads him from the JWT and
 * checks he is the vehicle's current one).
 */
export const CreatePlannerResignationObjectSchema = z
  .object({
    /** Why — required, 3..500 chars after trimming (the rule of every reason, U3). */
    reason: z.string(),
  })
  .strict();

/**
 * `POST /vehicles/:id/planner-resignation` body. `reason` is trimmed on
 * output; a blank / too short / too long one is 422
 * {@link PLANNER_TRANSFER_REASON_INVALID}. On approval it becomes the closed
 * journal row's `endReason` — the planista's own words.
 */
export const CreatePlannerResignationSchema = CreatePlannerResignationObjectSchema
  .superRefine(refineReason)
  .transform((d) => ({ reason: d.reason.trim() }));
export type CreatePlannerResignationDto = z.infer<typeof CreatePlannerResignationSchema>;

// ─── List query ──────────────────────────────────────────

/**
 * `GET /planner-transfers` query.
 *
 *  - `scope=decide` — the decider's inbox (docs/14 §17.12 A1): an admin sees
 *    EVERY request; a planista with `lider=true` sees the requests of HIS
 *    planisci (`fromPlanner.liderId = me`), including the rows he may not
 *    decide himself (he is the author or the target — `viewerBlockedReason`).
 *    Anyone else → 403 `PLANNER_TRANSFER_NOT_DECIDER`.
 *  - `scope=mine` — requests the caller filed (`requestedBy = me`): admin,
 *    opiekun, planista (an admin files since 2026-10-23 — U1 reversed).
 *
 * `status`: `pending` (default; oldest first — a queue), `decided` = any of
 * `approved | rejected | cancelled` (newest decision first), or one terminal
 * status. Cursor pagination per docs/13 «Пагинация» — `cursor` is the last
 * `id` of the previous page.
 */
export const PlannerTransferListQuerySchema = z
  .object({
    scope: z.enum(['decide', 'mine']),
    status: z
      .enum(['pending', 'decided', 'approved', 'rejected', 'cancelled'])
      .default('pending'),
    vehicleId: UuidSchema.optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type PlannerTransferListQuery = z.infer<typeof PlannerTransferListQuerySchema>;

// ─── Response DTOs ───────────────────────────────────────

/**
 * A person on a request / history row. `role` + `lider` let the web label them
 * through `roleLabelKey(role, lider)` («Lider planistów»).
 */
export const PlannerTransferPersonSchema = z.object({
  id: UuidSchema,
  login: z.string(),
  name: z.string().nullable(),
  role: RoleSchema,
  lider: z.boolean(),
});
export type PlannerTransferPersonDto = z.infer<typeof PlannerTransferPersonSchema>;

/**
 * `fromPlanner` additionally carries his CURRENT leader (`liderId → User`), so
 * an admin can see whether a lider could take the decision instead
 * (docs/14 §17.5.2 `card.liderOf` / `card.noLider`). `null` = no leader → only
 * an admin decides (R4).
 */
export const PlannerTransferFromPlannerSchema = PlannerTransferPersonSchema.extend({
  leader: z
    .object({ id: UuidSchema, login: z.string(), name: z.string().nullable() })
    .nullable(),
});

/**
 * `toPlanner` additionally carries his team (Teams T2, 2026-11-13): the team an
 * approval moves the vehicle into — his `team_members` team ONLY when it is
 * ACTIVE (`effectivePlannerTeam`), `null` when he has none or it is inactive
 * (the vehicle then keeps its team). Read live, like `fromPlanner.leader`, so
 * on a decided request it is his team NOW, not at the decision. The «Zatwierdź»
 * dialog shows `transfers.approve.effectTeam` when it is set and differs from
 * `vehicle.dispatchTeam` (docs/14 §7.9.20 D).
 */
export const PlannerTransferTargetSchema = PlannerTransferPersonSchema.extend({
  team: TeamRefSchema.nullable(),
});

export const PlannerTransferVehicleSchema = z.object({
  id: UuidSchema,
  plateNumber: z.string(),
  sideNumber: z.string().nullable(),
  /** `false` → filing/approving is refused (422); the UI hides those actions. */
  active: z.boolean(),
  carrier: z
    .object({ id: UuidSchema, login: z.string(), name: z.string().nullable() })
    .nullable(),
  /** The vehicle's CURRENT team (`Vehicle.dispatchTeamId`), `null` = none (T2). */
  dispatchTeam: TeamRefSchema.nullable(),
});

/**
 * What can stop a removal of the planista the viewer is otherwise allowed to
 * make — directly (stage B `unassign`) or by approving his resignation
 * (2026-11-17): `active_trip` — the vehicle has an unfinished trip
 * (`zgloszony` / `gotowy` / `w_trasie`), the server would answer 422
 * {@link VEHICLE_HAS_ACTIVE_DELEGATION}.
 */
export const PlannerUnassignBlockerSchema = z.enum(['active_trip']);
export type PlannerUnassignBlocker = z.infer<typeof PlannerUnassignBlockerSchema>;

/**
 * Why a `resignation` ended up `cancelled` (2026-11-17, docs/14 §7.9.24 C) —
 * derived from stored facts, exact for this kind (its author is a planista,
 * who can neither switch a vehicle off nor remove himself):
 *  - `author` — he withdrew it himself (`decidedBy = requestedBy`);
 *  - `unassign` — an admin / his lider removed him DIRECTLY while it was
 *    pending: the journal row of the vehicle closed by that removal
 *    (`endReason` set, no `endTransferId`) has `validTo = decidedAt` — the
 *    removal and the cancel share one `now`;
 *  - `deactivation` — anything else: the vehicle (or its carrier) was switched
 *    off or deleted (docs/29 U6).
 * Not derived for transfers (`null`): there an opiekun / admin who filed it may
 * also switch the vehicle off, which the stored row cannot tell from his own
 * cancel.
 */
export const PlannerResignationCancelCauseSchema = z.enum(['author', 'unassign', 'deactivation']);
export type PlannerResignationCancelCause = z.infer<typeof PlannerResignationCancelCauseSchema>;

export const PlannerTransferDtoSchema = z.object({
  id: UuidSchema,
  status: PlannerTransferStatusSchema,
  /**
   * `transfer` | `resignation` (2026-11-17). A resignation has no target
   * (`toPlanner: null`), its `requestedBy` is always `fromPlanner`, and its
   * approval removes the planista (the vehicle is left «bez planisty»).
   */
  kind: PlannerTransferKindSchema,
  vehicle: PlannerTransferVehicleSchema,
  fromPlanner: PlannerTransferFromPlannerSchema,
  /** The new planista of a `transfer`; `null` exactly for a `resignation`. */
  toPlanner: PlannerTransferTargetSchema.nullable(),
  requestedBy: PlannerTransferPersonSchema,
  /** Who closed the request — the decider, or the author for `cancelled`. `null` while pending. */
  decidedBy: PlannerTransferPersonSchema.nullable(),
  reason: z.string(),
  /** Rejection reason (always set when `rejected`) or the optional approval comment. */
  decisionComment: z.string().nullable(),
  decidedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  /**
   * Viewer-relative flags (docs/14 §17.12 A1), computed server-side for the
   * CALLER. `viewerCanDecide` — pending AND the caller is an admin or the
   * current lider of `fromPlanner` AND neither author nor target (R3/R4).
   * `viewerBlockedReason` — why a would-be decider may not decide this row
   * (`target` / `requester`, only on pending rows, else `null`) → the
   * `<LockNotice>` of §17.5.4. `viewerCanCancel` — pending AND the caller is
   * the author (U4). The server re-checks all three on the mutation (403).
   */
  viewerCanDecide: z.boolean(),
  viewerBlockedReason: z.enum(['target', 'requester']).nullable(),
  viewerCanCancel: z.boolean(),
  /**
   * 2026-11-17 — only on a `pending` `resignation`: `active_trip` while the
   * vehicle has an unfinished trip — approving it now would be 422
   * {@link VEHICLE_HAS_ACTIVE_DELEGATION} (the «Zatwierdź» dialog explains
   * instead of submitting; rejecting is always possible). Not viewer-relative.
   * `null` on every transfer and on every closed request.
   */
  approveBlockedBy: PlannerUnassignBlockerSchema.nullable(),
  /**
   * 2026-11-17 — only on a `cancelled` `resignation`: who / what closed it.
   * Derived, not stored (see {@link PlannerResignationCancelCauseSchema}).
   * `null` on every transfer and on every resignation that is not cancelled.
   */
  cancelCause: PlannerResignationCancelCauseSchema.nullable(),
});
export type PlannerTransferDto = z.infer<typeof PlannerTransferDtoSchema>;

export const PlannerTransferListSchema = z.object({
  items: z.array(PlannerTransferDtoSchema),
  nextCursor: UuidSchema.nullable(),
});
export type PlannerTransferListDto = z.infer<typeof PlannerTransferListSchema>;

/**
 * A request on a history row (compact): the one that OPENED a `transfer` row
 * (`transfer`), or (2026-11-17) the approved resignation that CLOSED a row
 * (`closeTransfer`).
 */
export const PlannerAssignmentTransferSchema = z.object({
  id: UuidSchema,
  requestedBy: PlannerTransferPersonSchema,
  decidedBy: PlannerTransferPersonSchema.nullable(),
  reason: z.string(),
  decisionComment: z.string().nullable(),
  decidedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});

/** One row of the vehicle's planista journal. */
export const PlannerAssignmentDtoSchema = z.object({
  id: UuidSchema,
  planner: PlannerTransferPersonSchema,
  validFrom: IsoDateTimeSchema,
  /** `null` = the current assignment. */
  validTo: IsoDateTimeSchema.nullable(),
  source: PlannerAssignmentSourceSchema,
  /**
   * Who OPENED the row: the creator (`create`), who set the planista in the
   * edit form (`assign`) or the approver (`transfer`); `null` for `backfill`.
   * Who closed it — `closedBy`.
   */
  actor: PlannerTransferPersonSchema.nullable(),
  /** The approved request behind a `transfer` row; `null` otherwise. */
  transfer: PlannerAssignmentTransferSchema.nullable(),
  /**
   * How the row ended (stage B, 2026-11-13); `null` while it is open (`validTo
   * = null`). `unassign` — the planista was removed: the web draws the «Bez
   * planisty» gap node from this row (docs/14 §7.9.23 D); `resignation`
   * (2026-11-17) — removed the same way, on his own approved request (same
   * gap node; the request is `closeTransfer`); `transfer` — handed on by the
   * approved request of the next (`transfer`) row.
   */
  closeSource: PlannerAssignmentCloseSourceSchema.nullable(),
  /**
   * Who closed it: for `unassign` the admin / lider who removed the planista,
   * for `resignation` the admin / lider who APPROVED his request, for
   * `transfer` the approver (the actor of the next `transfer` row). `null` on
   * an open row, and when that user was deleted (FK SET NULL) or the next row
   * cannot be found.
   */
  closedBy: PlannerTransferPersonSchema.nullable(),
  /**
   * Why the planista was removed — for `closeSource = 'unassign'` the
   * remover's reason, for `resignation` the planista's own (the request's
   * `reason`); never blank, ≤ 500 chars. `null` otherwise: a transfer's reason
   * is the next row's `transfer.reason`.
   */
  closeReason: z.string().nullable(),
  /**
   * 2026-11-17 — the approved `resignation` request that closed the row (who
   * asked and when, who approved and with which comment); set only for
   * `closeSource = 'resignation'`, `null` otherwise.
   */
  closeTransfer: PlannerAssignmentTransferSchema.nullable(),
});
export type PlannerAssignmentDto = z.infer<typeof PlannerAssignmentDtoSchema>;

/**
 * «Zdejmij planistę» for the CALLER of `GET /vehicles/:id/planner-history`
 * (docs/14 §7.9.23 G), computed with the same rule the mutation enforces, so a
 * button the UI shows is a call the server accepts (modulo races → 409):
 *  - `allowed` — the vehicle has a planista AND the caller is an admin or the
 *    CURRENT lider of that planista (`liderId` + `lider = true` now). The web
 *    does not compute leadership itself.
 *  - `blockedBy` — only when `allowed`: `active_trip` while the vehicle has an
 *    unfinished trip (the dialog explains instead of submitting), else `null`.
 *    Always `null` when `allowed` is `false`.
 */
export const VehiclePlannerUnassignSchema = z.object({
  allowed: z.boolean(),
  blockedBy: PlannerUnassignBlockerSchema.nullable(),
});
export type VehiclePlannerUnassignDto = z.infer<typeof VehiclePlannerUnassignSchema>;

/**
 * Why the vehicle's CURRENT planista may not file a resignation right now —
 * the server's own refusals, in its order: `vehicle_inactive` — the vehicle is
 * switched off (422 {@link PLANNER_TRANSFER_VEHICLE_INACTIVE}); `pending_request`
 * — a request of either kind is pending (409
 * {@link PLANNER_TRANSFER_ALREADY_PENDING}; which one is the `status: 'pending'`
 * item of `transfers`).
 */
export const PlannerResignBlockerSchema = z.enum(['vehicle_inactive', 'pending_request']);
export type PlannerResignBlocker = z.infer<typeof PlannerResignBlockerSchema>;

/**
 * «Zrezygnuj z ciągnika» (2026-11-17, docs/29 §13, docs/14 §7.9.24) for the
 * CALLER of `GET /vehicles/:id/planner-history`, computed with the rules of
 * `POST /vehicles/:id/planner-resignation`, so a button the UI shows is a call
 * the server accepts (modulo races):
 *  - `allowed` — the caller is the vehicle's CURRENT planista, the vehicle is
 *    switched on, and it has NO pending request of either kind. Everybody
 *    else: `false`.
 *  - `blockedBy` — only for the current planista when `allowed` is `false`:
 *    which refusal he would get (see {@link PlannerResignBlockerSchema}).
 *    `null` when `allowed`, and for every other viewer. NB: the opposite of
 *    `unassign.blockedBy` (set only when allowed) — here `allowed` already
 *    includes the blockers.
 *  - `activeTrip` — only when `allowed`: the vehicle has an unfinished trip
 *    (`zgloszony` / `gotowy` / `w_trasie`) now. Filing is NOT refused — the
 *    request waits; its APPROVAL is refused (422
 *    {@link VEHICLE_HAS_ACTIVE_DELEGATION}) until the trip is over, so the
 *    dialog warns. `false` when `allowed` is `false`.
 */
export const VehiclePlannerResignSchema = z.object({
  allowed: z.boolean(),
  blockedBy: PlannerResignBlockerSchema.nullable(),
  activeTrip: z.boolean(),
});
export type VehiclePlannerResignDto = z.infer<typeof VehiclePlannerResignSchema>;

/**
 * `GET /vehicles/:id/planner-history` — the journal (newest first) and every
 * request of the vehicle in any status (newest first). One call feeds both the
 * timeline (docs/14 §17.6) and the `pending` notice in the vehicle form
 * (§17.2 — the pending request, if any, is the `status: 'pending'` item).
 *
 * Also the 200 body of `POST /vehicles/:id/planner/unassign` (stage B): the
 * journal right after the removal, for the remover — a lider loses read
 * access to it at that moment (U11: the vehicle has no current planista any
 * more), so his dialog redraws from this body, not from a re-read.
 */
export const VehiclePlannerHistorySchema = z.object({
  vehicleId: UuidSchema,
  currentPlannerId: UuidSchema.nullable(),
  assignments: z.array(PlannerAssignmentDtoSchema),
  transfers: z.array(PlannerTransferDtoSchema),
  /** Stage B — may the caller remove the current planista (see the schema). */
  unassign: VehiclePlannerUnassignSchema,
  /** 2026-11-17 — may the caller ask to be taken off this vehicle (see the schema). */
  resign: VehiclePlannerResignSchema,
});
export type VehiclePlannerHistoryDto = z.infer<typeof VehiclePlannerHistorySchema>;
