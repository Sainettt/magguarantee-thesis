// Pre-Phase-4.4 — ambient transaction + audit context.
//
// Carries the in-flight Prisma transaction client, the resolved actor, and an
// optional `before` snapshot across the async chain of a single HTTP request.
// The `AuditInterceptor` opens a `prisma.$transaction` and wraps the
// `next.handle()` Observable inside `AuditContext.run(...)`. Anything the
// service does — including the audit-row write at the very end — picks up the
// same transaction client through `PrismaService.tx`.
//
// Design notes:
//  - AsyncLocalStorage (Node ≥ 16) is the safe primitive here: it propagates
//    through `await` / `Promise.then` chains AND through rxjs's microtask
//    boundary, so neither feature services nor the AuditWriter need to thread
//    a `tx` parameter manually.
//  - The store is mutated in place for `before`: the caller (service) writes
//    a pre-mutation snapshot, the interceptor reads it on commit. We expose
//    `setBefore()` rather than letting callers grab the store directly so we
//    can preserve the option of switching to an immutable model later.
//  - `current()` returns `undefined` outside any `run(...)` — that lets
//    `PrismaService.tx` fall back to the root client transparently for
//    background workers, cron tasks, auth refresh-token rotation, etc.

import { AsyncLocalStorage } from 'node:async_hooks';

import type { Prisma } from '@magguarantee/database';

import type { AuditActor } from '../../modules/audit/audit.types';

/**
 * Per-request audit state. Always populated by the `AuditInterceptor` when a
 * controller method carries `@Audit(...)`. Routes without the decorator never
 * enter `run(...)` and therefore see `current() === undefined`.
 */
export interface AuditContextStore {
  /**
   * Active Prisma transaction client — same handle for the whole request.
   *
   * Optional: `@Audit({ manualTransaction: true })` endpoints run WITHOUT an
   * interceptor-opened transaction (e.g. S3-upload routes that must not hold a
   * DB connection across network I/O, or services that manage their own
   * `prisma.$transaction`). When absent, `PrismaService.tx` falls back to the
   * root client and `AuditWriter` writes the audit row standalone.
   */
  tx?: Prisma.TransactionClient;
  /** Identity of the actor that triggered the request. */
  actor: AuditActor;
  /** Client IP — already resolved via `common/utils/client-ip.ts` (`req.ip`). */
  ipAddress: string | null;
  /**
   * Optional pre-mutation snapshot the service captures right before its
   * write. The interceptor picks this up on commit and feeds it to
   * `AuditWriter.log(...)` as the `before` field. Left `undefined` when the
   * service doesn't bother to snapshot (e.g. pure create-flows).
   */
  before?: unknown;
  /**
   * Optional business-context metadata the service stashes via
   * `AuditContext.setMetadata(...)`. The interceptor merges this on top of
   * its own routing fields (method/route/userAgent) before writing — the
   * service-side keys win on collision, but in practice they're disjoint
   * (`reason`, `category`, ...) so callers can use the same key namespace
   * safely.
   *
   * Phase 4.4 motivator: hard-delete flows need a `reason` string that ends
   * up in `audit_log.metadata` without being threaded through every service
   * signature. The decorator-driven `targetKey` extractor is for routing data
   * (path params, result id) — `metadata` is for business data.
   */
  metadata?: Record<string, unknown>;
  /**
   * Optional runtime override of the decorator's static `@Audit({ action })`,
   * set via `AuditContext.setAction(...)`. For one route that carries two
   * distinct business intents selected by the request body — e.g.
   * `POST /delegations/:id/ready` is the `zgloszony → gotowy` flip by default
   * and the `gotowy → zgloszony` rollback with `rollback: true`. Only the
   * service knows which branch ran, so it names the row. `undefined` → the
   * interceptor keeps `config.action` (every other route, unchanged).
   */
  action?: string;
  /**
   * Optional runtime override of the decorator's static `@Audit({ targetType })`,
   * set via `AuditContext.setTargetType(...)`. For one route that acts on one of
   * several models picked by a path parameter — `POST
   * /document-verification/:kind/:attachmentId/approve` targets a
   * `CarrierAttachment`, `VehicleAttachment`, `TrailerAttachment` or
   * `DriverAttachment` row by `:kind`. `undefined` → the interceptor keeps
   * `config.targetType` (every other route, unchanged).
   */
  targetType?: string;
  /**
   * Callbacks registered with `AuditContext.afterCommit(...)`. The
   * interceptor runs them once the mutation is durable — after the commit of
   * its transaction (or, with `manualTransaction`, after the handler and the
   * standalone audit write) — and never when anything rolled back. For side
   * effects that must not leave the process before the data is committed: a
   * mail on the queue (docs/39 §4.6 — «konto przywrócone» on restore).
   */
  afterCommit?: Array<() => void>;
}

const storage = new AsyncLocalStorage<AuditContextStore>();

/**
 * Public surface of the ambient audit context. Four entry points:
 *
 *  - `run(store, fn)` — open a new context for the lifetime of `fn`. Nested
 *    `run(...)` calls create child stores (the inner store wins for the inner
 *    scope, the outer is restored on exit).
 *  - `current()` — read the active store. Returns `undefined` if no `run(...)`
 *    is on the stack — used by `PrismaService.tx` to decide whether to return
 *    the ambient transaction or the root client.
 *  - `setBefore(value)` — mutate the active store's `before` slot. No-op when
 *    called outside a `run(...)` (defence in depth — services don't have to
 *    know whether they're inside an audited request).
 *  - `setMetadata(obj)` — merge business-context metadata into the active
 *    store's `metadata` slot. Multiple calls accumulate (later keys win on
 *    collision). No-op outside any `run(...)` — same defensive contract as
 *    `setBefore`. The interceptor merges this onto its own routing metadata
 *    on commit.
 *  - `setAction(name)` — override the decorator's static action for this
 *    request (two body-selected intents behind one route). No-op outside any
 *    `run(...)`.
 */
export const AuditContext = {
  current: (): AuditContextStore | undefined => storage.getStore(),
  run: <T>(store: AuditContextStore, fn: () => Promise<T>): Promise<T> =>
    storage.run(store, fn),
  setBefore: (before: unknown): void => {
    const s = storage.getStore();
    if (s) s.before = before;
  },
  setMetadata: (meta: Record<string, unknown>): void => {
    const s = storage.getStore();
    if (!s) return;
    s.metadata = { ...(s.metadata ?? {}), ...meta };
  },
  /**
   * Rename the audit row the interceptor is about to write (see
   * `AuditContextStore.action`). Last call wins. No-op outside any `run(...)`
   * — same defensive contract as `setBefore`. Keep the same naming convention
   * as the decorator's action (a `system.` prefix is still required when the
   * actor is `system`; `AuditWriter` enforces that on the final name).
   */
  setAction: (action: string): void => {
    const s = storage.getStore();
    if (s) s.action = action;
  },
  /**
   * Name the model the audit row is about when the route cannot know it
   * statically (see `AuditContextStore.targetType`). Last call wins. No-op
   * outside any `run(...)` — same defensive contract as `setAction`. Use a
   * value of `AUDIT_TARGET_TYPES` (shared), like the decorator.
   */
  setTargetType: (targetType: string): void => {
    const s = storage.getStore();
    if (s) s.targetType = targetType;
  },
  /**
   * Defer `fn` until the audited request's data is committed (see
   * `AuditContextStore.afterCommit`); dropped if the request rolls back.
   * Outside any `run(...)` (a cron, a unit test without the interceptor)
   * there is no transaction to wait for — `fn` runs at once. `fn` is
   * fire-and-forget: start async work and catch / log its errors inside.
   */
  afterCommit: (fn: () => void): void => {
    const s = storage.getStore();
    if (!s) {
      fn();
      return;
    }
    (s.afterCommit ??= []).push(fn);
  },
};
