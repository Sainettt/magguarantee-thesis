import { Prisma } from '@magguarantee/database';

/**
 * Soft-delete strategy per docs/12-database-schema.md#soft-delete-vs-hard-delete:
 *
 *   "implementation: a global Prisma middleware that adds
 *    `WHERE deleted_at IS NULL` to every find* / update* / delete* (the
 *    last is rewritten to `update { deletedAt: now() }`). Triggered only
 *    for models with a `deletedAt` field."
 *
 * Implemented as a Prisma client extension (the modern replacement for
 * `$use` middleware, which is deprecated in 5.x). Two components:
 *
 *   • `query` — one `$allOperations` hook. For read operations
 *     (`findFirst`, `findMany`, `count`, `findUnique` post-filter) and
 *     `updateMany` it splices `deletedAt: null` into the where clause so
 *     callers never see soft-deleted rows. On EVERY operation of EVERY model
 *     it strips the `INCLUDE_SOFT_DELETED` flag (Prisma would reject the
 *     unknown key).
 *
 *   • `model` — overrides `delete` / `deleteMany` of the `SOFT_DELETE_MODELS`
 *     ONLY, to perform an `update` setting `deletedAt = new Date()`. This is
 *     where the actual "soft" happens. Every other model keeps Prisma's own
 *     `delete` / `deleteMany` (see "Transactions" below).
 *
 * Operations intentionally NOT filtered:
 *
 *   • `update` (single-row, unique where): can't AND a non-unique
 *     `deletedAt` filter into a `findUnique`-shaped where clause. Leaving
 *     it alone also keeps the "restore" flow simple — repos can
 *     `update({ where: { id }, data: { deletedAt: null } })` to bring a
 *     soft-deleted row back. Repository code that needs to refuse writes
 *     on soft-deleted rows should `findFirst` first.
 *
 *   • `upsert`: Prisma upsert merges create+update; a sensible auto-filter
 *     would either suppress restores or break create. Out of scope for now.
 *
 *   • `createMany` / `create`: nothing to filter.
 *
 *   • `aggregate` / `groupBy`: not filtered (never were) — add an explicit
 *     `deletedAt: null` to their where when you use them on a soft model.
 *
 * Escape hatch: pass `[INCLUDE_SOFT_DELETED]: true` on top-level args to
 * bypass the auto-filter (read paths, `updateMany`) and to perform a real
 * hard-delete on `delete*` calls. Accepted (and ignored) on models outside
 * `SOFT_DELETE_MODELS`.
 *
 * Why the flag is a STRING key, not a Symbol (bug fixed 2026-11-09,
 * docs/19 §17): Prisma 5 deep-clones the args before handing them to a
 * `query` hook (`deepCloneArgs`, a `for…in` copy), and `for…in` skips Symbol
 * keys. The old Symbol flag therefore reached the `model` overrides
 * (`delete*` get the caller's args as-is) but NEVER the read hooks — every
 * "include soft-deleted" read silently returned live rows only. A string key
 * survives the clone; the double-underscore name cannot collide with a Prisma
 * argument, and if it ever leaked past the hook (e.g. passed to the
 * un-extended singleton) Prisma would fail loudly with "Unknown argument".
 *
 * Excluded models: AuditLog (append-only), RefreshToken (hard-delete by
 * `expiresAt`), AppConfig (singletons), TrailerType (toggled via `active`),
 * ClaimSequence (counter row), WeeklyLimit (no deletedAt column),
 * ClaimAttachment (no deletedAt column — never soft-deleted).
 *
 * Transactions (bug fixed 2026-11-12, docs/12 §Soft-delete): every delete —
 * soft or real — runs on the client it was called on, so `tx.<model>.delete*`
 * inside an interactive `$transaction` (the ambient `@Audit` one via
 * `prisma.tx` included) commits or rolls back with the rest of it.
 *
 *   • Non-soft models (`PushSubscription`, `StanowiskoRoleMapping`,
 *     `TrailerType`, `Team`, `ClaimAttachment`, `VehicleDailyKm`, …) have NO
 *     `model` override: their `delete*` is Prisma's own. It only passes the
 *     `query` hook, whose `query(args)` continues the operation on the very
 *     client — or transaction — it was called on.
 *
 *   • Soft rewrite: `ctx.update` / `ctx.updateMany`, where `ctx` is
 *     `Prisma.getExtensionContext(this)` — the delegate the call was made on,
 *     transaction-bound when that is a `tx` delegate.
 *
 *   • `INCLUDE_SOFT_DELETED` hard-delete of a soft model: the override cannot
 *     call `ctx.delete(...)` (that re-enters itself — infinite recursion,
 *     RangeError → 500). (Nor can the `query` component turn a `delete` into
 *     an `update` — which is why the soft models need a `model` override in
 *     the first place.) The real delete goes to `ctx.$parent.<model>` — the client this
 *     extension was applied to, NOT wrapped by it. Prisma derives `$parent`
 *     from the client the delegate belongs to (`_appliedParent`), and an
 *     interactive-transaction client re-binds it to the same transaction
 *     (`_createItxClient`), so the hard delete stays inside `tx`.
 *
 * The bug: the real delete used to run on the `client` captured by the
 * `Prisma.defineExtension((client) => …)` factory (the override was also
 * registered for EVERY model). That client is the ROOT one, never bound to a
 * transaction, so every non-soft delete and every escape-hatch hard-delete
 * issued on `tx` ran on its own connection and survived a rollback. Pinned by
 * `apps/api/test/soft-delete-transactions.db.spec.ts`.
 *
 * Keep this extension the LAST `$extends` on the client: `$parent` is the
 * client one layer down, so with another extension stacked on top the
 * escape hatch would reach this override again (a soft delete, not a hard
 * one) — the DB spec would catch it.
 */

export const SOFT_DELETE_MODELS = [
  'User',
  'Carrier',
  'Vehicle',
  'Driver',
  'Trailer',
  'Claim',
  'Delegation',
  // Attachment metadata rows: each has a `deletedAt` column and each
  // repository's `softDelete()` calls `.delete()` expecting a soft-delete.
  // Without these entries `.delete()` took the non-soft branch and recursed
  // (RangeError → 500 → the audited DELETE transaction rolled back → the row
  // survived). See docs/12-database-schema.md#soft-delete.
  'CarrierAttachment',
  'VehicleAttachment',
  'DriverAttachment',
  'TrailerAttachment',
  // The GPS device registry «Urządzenia GPS» (docs/31 §6.1, stage 10): an
  // erroneously added device is soft-deleted (only `wolny` / `serwis` — CHECK
  // `gps_device_deleted_unmounted`), which frees its number for the partial
  // unique `GpsDevice_live_number_key`. Without this entry `.delete()` would
  // take the hard branch.
  'GpsDevice',
] as const;
export type SoftDeleteModel = (typeof SOFT_DELETE_MODELS)[number];

const SOFT_DELETE_MODEL_SET: ReadonlySet<string> = new Set(SOFT_DELETE_MODELS);

/**
 * Escape-hatch flag, used as a top-level args key:
 * `{ where, [INCLUDE_SOFT_DELETED]: true }`. On reads / `updateMany`: soft-
 * deleted rows are included. On delete*: performs a real hard-delete
 * (admin-only flow). A string key on purpose — a Symbol does not survive
 * Prisma's args clone (see the header).
 */
export const INCLUDE_SOFT_DELETED = '__includeSoftDeleted' as const;

/**
 * Internal helper, exposed for unit testing: detect & strip the flag from
 * args. Public callers should not depend on this — put the flag directly on
 * Prisma args instead.
 *
 * @internal
 */
export function _takeIncludeFlag(args: unknown): {
  rest: Record<string, unknown>;
  include: boolean;
} {
  return takeIncludeFlag(args);
}

function takeIncludeFlag(args: unknown): {
  rest: Record<string, unknown>;
  include: boolean;
} {
  if (!args || typeof args !== 'object') return { rest: {}, include: false };
  const obj = args as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(obj, INCLUDE_SOFT_DELETED)) {
    return { rest: obj, include: false };
  }
  const { [INCLUDE_SOFT_DELETED]: flag, ...rest } = obj;
  return { rest, include: flag === true };
}

/** @internal — exported for unit tests. */
export function _isSoftModel(model: string | undefined): boolean {
  return isSoftModel(model);
}

function isSoftModel(model: string | undefined): boolean {
  return !!model && SOFT_DELETE_MODEL_SET.has(model);
}

/** @internal — exported for unit tests. */
export function _injectDeletedAtNullToWhere(
  args: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return injectDeletedAtNullToWhere(args);
}

/**
 * Idempotently merge `{ deletedAt: null }` into `args.where`. If the caller
 * already specified a `deletedAt` filter explicitly, leave it alone — they
 * are signalling intent.
 */
function injectDeletedAtNullToWhere(
  args: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const a = args ?? {};
  const whereRaw = (a.where ?? {}) as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(whereRaw, 'deletedAt')) {
    return a;
  }
  return { ...a, where: { ...whereRaw, deletedAt: null } };
}

/** The slice of Prisma's `query`-hook parameters the soft-delete hook reads. */
export interface SoftDeleteQueryParams {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

type MaybeSoftRow = (Record<string, unknown> & { deletedAt?: Date | null }) | null;

/**
 * The `query.$allModels.$allOperations` hook. Exported for unit tests — it is
 * a pure function of its params, so a fake `query` can stand in for Prisma.
 *
 * Order matters: the flag is stripped FIRST, for every model and operation,
 * so it never reaches Prisma's argument validation (an unknown key → error).
 *
 * @internal
 */
export async function _softDeleteQuery({
  model,
  operation,
  args,
  query,
}: SoftDeleteQueryParams): Promise<unknown> {
  const { rest, include } = takeIncludeFlag(args);
  // No args and no flag → hand Prisma exactly what the caller passed.
  const clean = args === undefined ? args : rest;
  if (include || !isSoftModel(model)) return query(clean);

  switch (operation) {
    case 'findFirst':
    case 'findFirstOrThrow':
    case 'findMany':
    case 'count':
    case 'updateMany':
      return query(injectDeletedAtNullToWhere(rest));

    // Prisma rejects non-unique `where` extensions on findUnique, so we run
    // as-is and post-filter.
    case 'findUnique': {
      const row = (await query(clean)) as MaybeSoftRow;
      return row && row.deletedAt ? null : row;
    }

    case 'findUniqueOrThrow': {
      const row = (await query(clean)) as MaybeSoftRow;
      if (row && row.deletedAt) {
        throw new Error(
          `[soft-delete] ${model} matched by findUniqueOrThrow is soft-deleted`,
        );
      }
      return row;
    }

    default:
      return query(clean);
  }
}

/**
 * The slice of a soft model's extension context — the delegate the call was
 * made on (`tx.vehicle`, `client.vehicle`) — that the overrides use.
 */
interface SoftDeleteCtx {
  /** PascalCase model name, e.g. `CarrierAttachment`. */
  $name?: string;
  /**
   * The client this extension was applied to; inside an interactive
   * transaction, that client bound to the same transaction.
   */
  $parent?: unknown;
  update: (a: unknown) => Promise<unknown>;
  updateMany: (a: unknown) => Promise<unknown>;
}

interface RealDeleteDelegate {
  delete: (a: unknown) => Promise<unknown>;
  deleteMany: (a: unknown) => Promise<unknown>;
}

/** `CarrierAttachment` → `carrierAttachment`: the client property of a model. */
function delegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * The real (un-overridden) delegate for an escape-hatch hard delete:
 * `ctx.$parent.<model>`. Not wrapped by this extension, so the call does not
 * recurse, keeps full Prisma semantics (cascades, P2003/P2025 codes —
 * `TrailerTypesService.hardDelete` & co. translate P2003 into a 409) and runs
 * in `ctx`'s transaction, if any (header, "Transactions").
 */
function parentDelegate(ctx: SoftDeleteCtx): RealDeleteDelegate {
  const model = ctx.$name ?? '';
  const parent = ctx.$parent as Record<string, unknown> | undefined;
  const delegate = parent?.[delegateKey(model)];
  if (!delegate || typeof delegate !== 'object') {
    throw new Error(
      `[soft-delete] no parent Prisma delegate for model "${model}"`,
    );
  }
  return delegate as RealDeleteDelegate;
}

/**
 * The `delete` / `deleteMany` overrides of the soft models. Exported for unit
 * tests — a fake `this` can stand in for Prisma's delegate
 * (`Prisma.getExtensionContext` returns it as-is).
 *
 * @internal
 */
export const _softDeleteModelMethods = {
  async delete<A>(this: A, args: unknown): Promise<unknown> {
    const ctx = Prisma.getExtensionContext(this) as unknown as SoftDeleteCtx;
    // The parent delegate has no hook to strip the flag — do it here.
    const { rest, include } = takeIncludeFlag(args);
    // Escape-hatch hard-delete: the caller explicitly opted in.
    if (include) return parentDelegate(ctx).delete(rest);
    // Re-issue as update setting deletedAt = now.
    const where = (rest as { where?: Record<string, unknown> }).where;
    if (!where) {
      throw new Error(
        `[soft-delete] ${ctx.$name ?? '?'}.delete() requires a where clause`,
      );
    }
    return ctx.update({ where, data: { deletedAt: new Date() } });
  },

  async deleteMany<A>(this: A, args: unknown): Promise<unknown> {
    const ctx = Prisma.getExtensionContext(this) as unknown as SoftDeleteCtx;
    const { rest, include } = takeIncludeFlag(args);
    if (include) return parentDelegate(ctx).deleteMany(rest);
    // Re-issue as updateMany — `where` may be omitted (deleteMany without a
    // filter wipes the table; we mirror that).
    const where = (rest as { where?: Record<string, unknown> }).where ?? {};
    // Avoid touching rows that are already soft-deleted.
    const whereWithGuard = Object.prototype.hasOwnProperty.call(
      where,
      'deletedAt',
    )
      ? where
      : { ...where, deletedAt: null };
    return ctx.updateMany({
      where: whereWithGuard,
      data: { deletedAt: new Date() },
    });
  },
};

/**
 * The `model` component: the overrides under the client property of every
 * soft model — and of no other model.
 *
 * @internal — exported for unit tests.
 */
export const _softDeleteModelOverrides = Object.fromEntries(
  SOFT_DELETE_MODELS.map((m) => [delegateKey(m), _softDeleteModelMethods]),
) as { [K in Uncapitalize<SoftDeleteModel>]: typeof _softDeleteModelMethods };

/**
 * Build the soft-delete client extension. Apply it once at PrismaService
 * construction time via `prisma.$extends(softDeleteExtension())` — as the
 * last extension (header, "Transactions").
 */
export function softDeleteExtension() {
  return Prisma.defineExtension({
    name: 'softDelete',

    // ── Reads + updateMany: filter out soft-deleted rows; every
    // operation: strip the INCLUDE_SOFT_DELETED flag. A non-soft model's
    // delete* passes here too and continues, flag stripped, on its own
    // client / transaction via `query(...)`. ──
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          return _softDeleteQuery({
            model,
            operation,
            args,
            query: query as (a: unknown) => Promise<unknown>,
          });
        },
      },
    },

    // ── Soft models only: delete / deleteMany rewritten to a soft update. ──
    model: _softDeleteModelOverrides,
  });
}
