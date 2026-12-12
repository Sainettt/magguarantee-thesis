// LowKmAlertRepository (docs/31 §5.4) — the exact queries of the low-km
// digest cron over a recording Prisma fake: the candidate `where` (window,
// `drove`, `km < threshold`, no explanation, live vehicle of a live carrier —
// NOT `active`), the planista lookup, and the transaction-scoped advisory
// lock. Behaviour over data is covered by the service spec (in-memory
// interpreter of the same `where`).

import { Prisma } from '@magguarantee/database';

import type { PrismaService } from '../prisma/prisma.service';
import { LOW_KM_ALERT_LOCK_NAME, LowKmAlertRepository } from './low-km-alert.repository';

const FROM = new Date(Date.UTC(2026, 9, 29));
const TO = new Date(Date.UTC(2026, 10, 5));

function dayRow(carrier: { company: string | null; user: { name: string | null; login: string } }) {
  return {
    vehicleId: 'veh-1',
    date: new Date(Date.UTC(2026, 10, 3)),
    state: 'drove',
    km: 312,
    explanation: null,
    vehicle: { plateNumber: 'WGM1234', sideNumber: '7', plannerId: 'pl-1', carrier },
  };
}

function harness(opts: { locked?: boolean; rows?: unknown[]; users?: unknown[] } = {}) {
  const queryRaw = jest.fn(async (..._args: unknown[]) => [{ locked: opts.locked ?? true }]);
  const tx = { $queryRaw: queryRaw };
  const transaction = jest.fn(
    async (cb: (t: typeof tx) => Promise<unknown>, _o?: unknown) => cb(tx),
  );
  const client = {
    $transaction: transaction,
    vehicleDailyKm: { findMany: jest.fn(async (_a: unknown) => opts.rows ?? []) },
    user: { findMany: jest.fn(async (_a: unknown) => opts.users ?? []) },
  };
  const repo = new LowKmAlertRepository({ client } as unknown as PrismaService);
  return { repo, client, transaction, queryRaw };
}

describe('LowKmAlertRepository.withRunLock', () => {
  it('takes pg_try_advisory_xact_lock(hashtext(name)) inside its own bounded transaction and runs the body', async () => {
    const h = harness();
    const body = jest.fn(async () => undefined);

    await expect(h.repo.withRunLock(body)).resolves.toBe(true);

    expect(body).toHaveBeenCalledTimes(1);
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.transaction.mock.calls[0]?.[1]).toEqual({ maxWait: 10_000, timeout: 600_000 });
    const [strings, ...values] = h.queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(strings.join('?')).toContain('pg_try_advisory_xact_lock(hashtext(?))');
    expect(values).toEqual([LOW_KM_ALERT_LOCK_NAME]);
  });

  it('lock held by another run → false, body never runs', async () => {
    const h = harness({ locked: false });
    const body = jest.fn(async () => undefined);

    await expect(h.repo.withRunLock(body)).resolves.toBe(false);
    expect(body).not.toHaveBeenCalled();
  });

  it('a failing body rejects (the transaction — and the lock — end with it)', async () => {
    const h = harness();
    await expect(
      h.repo.withRunLock(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});

describe('LowKmAlertRepository.findCandidateDays', () => {
  it('one query: window, drove, km < threshold, no explanation, live vehicle + live carrier (active not filtered)', async () => {
    const h = harness();

    await h.repo.findCandidateDays({ from: FROM, toExclusive: TO }, 500);

    expect(h.client.vehicleDailyKm.findMany).toHaveBeenCalledTimes(1);
    const args = h.client.vehicleDailyKm.findMany.mock.calls[0]?.[0] as {
      where: unknown;
      orderBy: unknown;
    };
    expect(args.where).toEqual({
      date: { gte: FROM, lt: TO },
      state: 'drove',
      km: { lt: 500 },
      explanation: null,
      vehicle: { deletedAt: null, carrier: { deletedAt: null } },
    });
    expect(args.orderBy).toEqual([{ vehicleId: 'asc' }, { date: 'asc' }]);
  });

  it.each([
    [{ company: 'Trans-Pol Sp. z o.o.', user: { name: 'Trans-Pol', login: 'transpol' } }, 'Trans-Pol'],
    [{ company: 'Trans-Pol Sp. z o.o.', user: { name: null, login: 'transpol' } }, 'Trans-Pol Sp. z o.o.'],
    [{ company: null, user: { name: null, login: 'transpol' } }, 'transpol'],
  ] as const)('maps the row; carrier name = user.name → company → login (%#)', async (carrier, name) => {
    const h = harness({ rows: [dayRow(carrier)] });

    const [row] = await h.repo.findCandidateDays({ from: FROM, toExclusive: TO }, 500);

    expect(row).toEqual({
      vehicleId: 'veh-1',
      date: new Date(Date.UTC(2026, 10, 3)),
      state: 'drove',
      km: 312,
      explanation: null,
      vehicle: { plateNumber: 'WGM1234', sideNumber: '7', plannerId: 'pl-1', carrierName: name },
    });
  });

  it('a fractional DECIMAL(7,1) km (Prisma `Decimal`) comes back as a number (docs/34)', async () => {
    const carrier = { company: null, user: { name: 'Trans-Pol', login: 'transpol' } };
    const h = harness({ rows: [{ ...dayRow(carrier), km: new Prisma.Decimal('312.4') }] });

    const [row] = await h.repo.findCandidateDays({ from: FROM, toExclusive: TO }, 500);

    expect(row?.km).toBe(312.4);
  });
});

describe('LowKmAlertRepository.findPlanistaMailboxes', () => {
  it('no ids → no query', async () => {
    const h = harness();
    await expect(h.repo.findPlanistaMailboxes([])).resolves.toEqual(new Map());
    expect(h.client.user.findMany).not.toHaveBeenCalled();
  });

  it('reads the non-deleted users by id with role / active / address; name falls back to login', async () => {
    const h = harness({
      users: [
        { id: 'pl-1', email: 'jan@example.com', name: 'Jan Nowak', login: 'jnowak', role: 'planista', active: true },
        { id: 'pl-2', email: 'ewa@example.com', name: null, login: 'ewa', role: 'planista', active: false },
      ],
    });

    const map = await h.repo.findPlanistaMailboxes(['pl-1', 'pl-2']);

    const args = h.client.user.findMany.mock.calls[0]?.[0] as { where: unknown };
    expect(args.where).toEqual({ id: { in: ['pl-1', 'pl-2'] }, deletedAt: null });
    expect(map.get('pl-1')).toEqual({
      id: 'pl-1',
      email: 'jan@example.com',
      name: 'Jan Nowak',
      role: 'planista',
      active: true,
    });
    expect(map.get('pl-2')?.name).toBe('ewa');
    expect(map.get('pl-2')?.active).toBe(false);
  });
});
