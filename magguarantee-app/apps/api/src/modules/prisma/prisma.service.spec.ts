// Unit tests for the ambient-aware `tx` getter on PrismaService.
//
// We intentionally do NOT spin up a real Prisma client here — the surface we
// care about is the routing logic between `client` and `AuditContext.current().tx`.
// The OnModuleDestroy path is exercised separately and would require a live
// connection to be meaningful.

import type { Prisma } from '@magguarantee/database';

import { AuditContext } from '../../common/audit/audit-context';
import { PrismaService } from './prisma.service';

describe('PrismaService.tx', () => {
  it('falls back to the root client when no AuditContext is active', () => {
    const svc = new PrismaService();
    // No `run(...)` on the stack → tx === client.
    expect(svc.tx).toBe(svc.client);
  });

  it('returns the ambient transaction client when inside AuditContext.run()', async () => {
    const svc = new PrismaService();
    const sentinelTx = { __sentinel: 'tx' } as unknown as Prisma.TransactionClient;
    await AuditContext.run(
      {
        tx: sentinelTx,
        actor: { userId: 'u', userRole: 'admin' },
        ipAddress: null,
      },
      async () => {
        // The getter must reach into the ALS-managed store.
        expect(svc.tx).toBe(sentinelTx);
      },
    );
    // Once the run completes, we're back to the root client.
    expect(svc.tx).toBe(svc.client);
  });

  it('survives nested run() — inner tx wins inside, outer restored on exit', async () => {
    const svc = new PrismaService();
    const outer = { id: 'outer' } as unknown as Prisma.TransactionClient;
    const inner = { id: 'inner' } as unknown as Prisma.TransactionClient;
    await AuditContext.run(
      { tx: outer, actor: { userId: 'u', userRole: 'admin' }, ipAddress: null },
      async () => {
        expect(svc.tx).toBe(outer);
        await AuditContext.run(
          { tx: inner, actor: { userId: 'u', userRole: 'admin' }, ipAddress: null },
          async () => {
            expect(svc.tx).toBe(inner);
          },
        );
        expect(svc.tx).toBe(outer);
      },
    );
  });
});

// docs/30 §5 — the service-side transaction of `manualTransaction` routes
// (multipart carrier create / update): repositories inside `fn` must see the
// transaction through `tx`, and audit state written inside must reach the
// request's store, where the interceptor reads it after the response.
describe('PrismaService.inTransaction', () => {
  function withFakeTransaction(svc: PrismaService, txClient: unknown): jest.Mock {
    const spy = jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(txClient));
    (svc as unknown as { $transaction: jest.Mock }).$transaction = spy;
    return spy;
  }

  it('makes the transaction the ambient `tx` inside fn, and restores the root client after', async () => {
    const svc = new PrismaService();
    const txClient = { id: 'tx' };
    withFakeTransaction(svc, txClient);

    const seen = await svc.inTransaction(async () => svc.tx);

    expect(seen).toBe(txClient);
    expect(svc.tx).toBe(svc.client);
  });

  it('copies before / metadata / action set inside fn back to the request store', async () => {
    const svc = new PrismaService();
    withFakeTransaction(svc, { id: 'tx' });
    const store: Parameters<typeof AuditContext.run>[0] = {
      actor: { userId: 'u', userRole: 'admin' },
      ipAddress: null,
    };

    await AuditContext.run(store, async () => {
      await svc.inTransaction(async () => {
        AuditContext.setBefore({ id: 'c-1' });
        AuditContext.setMetadata({ registryFilesRemoved: 1 });
        AuditContext.setTargetType('VehicleAttachment');
      });
      // Back in the request scope: the interceptor's store carries all of
      // them, and no stale transaction client is left on it.
      expect(AuditContext.current()?.before).toEqual({ id: 'c-1' });
      expect(AuditContext.current()?.metadata).toEqual({ registryFilesRemoved: 1 });
      expect(AuditContext.current()?.targetType).toBe('VehicleAttachment');
      expect(AuditContext.current()?.tx).toBeUndefined();
    });
  });

  it('joins an already ambient transaction instead of opening a nested one', async () => {
    const svc = new PrismaService();
    const spy = withFakeTransaction(svc, { id: 'never' });
    const outer = { id: 'outer' } as unknown as Prisma.TransactionClient;

    await AuditContext.run(
      { tx: outer, actor: { userId: 'u', userRole: 'admin' }, ipAddress: null },
      async () => {
        await expect(svc.inTransaction(async () => svc.tx)).resolves.toBe(outer);
      },
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('propagates a failure of fn (the caller compensates)', async () => {
    const svc = new PrismaService();
    withFakeTransaction(svc, { id: 'tx' });
    await expect(
      svc.inTransaction(async () => {
        throw new Error('insert failed');
      }),
    ).rejects.toThrow('insert failed');
  });
});
