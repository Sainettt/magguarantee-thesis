import {
  INCLUDE_SOFT_DELETED,
  SOFT_DELETE_MODELS,
  softDeleteExtension,
  _injectDeletedAtNullToWhere,
  _isSoftModel,
  _softDeleteModelMethods,
  _softDeleteModelOverrides,
  _softDeleteQuery,
  _takeIncludeFlag,
} from './soft-delete.extension';

/**
 * Mirrors Prisma 5's `deepCloneArgs` (runtime `applyQueryExtensions`): a
 * `for…in` copy of the top-level args — enumerable string keys only.
 */
function prismaLikeClone(args: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k in args) out[k] = (args as Record<string, unknown>)[k];
  return out;
}

/**
 * The soft-delete extension is a pure factory over the Prisma client. We
 * unit-test it by exercising two surfaces:
 *
 *  1. The exported constants (model list + escape-hatch flag) — guarantees
 *     the contract documented in docs/12-database-schema.md.
 *
 *  2. The pure pieces: the helpers, the `$allOperations` query hook
 *     (`_softDeleteQuery`) driven with a fake `query`, and the `delete*`
 *     overrides driven with a fake delegate.
 *
 * Real DB-level behaviour (filtering on reads, the opt-out flag, delete-as-
 * update, deletes staying on their transaction) is verified against Postgres
 * by `test/soft-delete-opt-out.db.spec.ts`,
 * `test/soft-delete-transactions.db.spec.ts` and `test/soft-delete.e2e-spec.ts`.
 * Here we keep things fast & deterministic.
 */
describe('softDeleteExtension', () => {
  it('lists the canonical soft-delete models', () => {
    // Per docs/12-database-schema.md#soft-delete-vs-hard-delete: every model
    // carrying a `deletedAt` column. The three *Attachment models were added
    // after a production bug — their `.delete()` recursed because they were
    // missing here (see docs/12-database-schema.md#soft-delete).
    expect(new Set(SOFT_DELETE_MODELS)).toEqual(
      new Set([
        'User',
        'Carrier',
        'Vehicle',
        'Driver',
        'Trailer',
        'Claim',
        'Delegation',
        'CarrierAttachment',
        'VehicleAttachment',
        'DriverAttachment',
        'TrailerAttachment',
        // docs/31 stage 10 — the GPS device registry.
        'GpsDevice',
      ]),
    );
  });

  it('exposes the INCLUDE_SOFT_DELETED escape-hatch flag as a STRING key (docs/19 §17)', () => {
    // Not a Symbol: Prisma's args clone drops Symbol keys before the query
    // hook runs, so a Symbol flag never reached the read filter.
    expect(typeof INCLUDE_SOFT_DELETED).toBe('string');
    expect(INCLUDE_SOFT_DELETED).toBe('__includeSoftDeleted');
  });

  it('the flag survives a for…in deep clone — the way Prisma 5 hands args to a query hook', () => {
    const cloned = prismaLikeClone({ where: { id: 'x' }, [INCLUDE_SOFT_DELETED]: true });
    expect(_takeIncludeFlag(cloned).include).toBe(true);
    // The regression this pins: a Symbol key is lost by the same clone.
    const sym = Symbol('flag');
    expect(Object.getOwnPropertySymbols(prismaLikeClone({ [sym]: true }))).toEqual([]);
  });

  it('factory returns a callable extension definition', () => {
    const ext = softDeleteExtension();
    // `Prisma.defineExtension` wraps a callback. The exact return type is
    // a Prisma-internal symbol-tagged record; we just assert it's an object
    // and that it does not throw to construct.
    expect(ext).toBeDefined();
    expect(typeof ext === 'function' || typeof ext === 'object').toBe(true);
  });
});

describe('softDeleteExtension internals', () => {
  describe('_isSoftModel', () => {
    it.each([
      'User',
      'Carrier',
      'Vehicle',
      'Driver',
      'Trailer',
      'Claim',
      'Delegation',
      'CarrierAttachment',
      'VehicleAttachment',
      'DriverAttachment',
      'GpsDevice',
    ])('matches soft-delete model %s', (m) => {
      expect(_isSoftModel(m)).toBe(true);
    });

    it.each([
      'AuditLog',
      'RefreshToken',
      'AppConfig',
      'TrailerType',
      'ClaimSequence',
      'WeeklyLimit',
      'ClaimAttachment',
      undefined,
      '',
    ])('rejects non-soft model %p', (m) => {
      expect(_isSoftModel(m as string | undefined)).toBe(false);
    });
  });

  describe('_injectDeletedAtNullToWhere', () => {
    it('adds deletedAt:null when no where present', () => {
      const out = _injectDeletedAtNullToWhere(undefined);
      expect(out).toEqual({ where: { deletedAt: null } });
    });

    it('adds deletedAt:null preserving other where fields', () => {
      const out = _injectDeletedAtNullToWhere({
        where: { id: 'x', name: 'y' },
        select: { id: true },
      });
      expect(out).toEqual({
        where: { id: 'x', name: 'y', deletedAt: null },
        select: { id: true },
      });
    });

    it('does NOT override an explicit deletedAt filter', () => {
      const out = _injectDeletedAtNullToWhere({
        where: { id: 'x', deletedAt: { not: null } },
      });
      expect(out.where).toEqual({ id: 'x', deletedAt: { not: null } });
    });

    it('does not mutate the input', () => {
      const input = { where: { id: 'x' } };
      _injectDeletedAtNullToWhere(input);
      expect(input.where).toEqual({ id: 'x' });
    });
  });

  describe('_takeIncludeFlag', () => {
    it('returns include=false for plain args', () => {
      const out = _takeIncludeFlag({ where: { id: 'x' } });
      expect(out.include).toBe(false);
      expect(out.rest).toEqual({ where: { id: 'x' } });
    });

    it('returns include=true and strips the flag when set', () => {
      const input = { where: { id: 'x' }, [INCLUDE_SOFT_DELETED]: true };
      const out = _takeIncludeFlag(input);
      expect(out.include).toBe(true);
      expect(out.rest).toEqual({ where: { id: 'x' } });
      expect(Object.prototype.hasOwnProperty.call(out.rest, INCLUDE_SOFT_DELETED)).toBe(false);
      // The caller's object is left alone.
      expect(input[INCLUDE_SOFT_DELETED]).toBe(true);
    });

    it('returns include=false for null / non-object args', () => {
      expect(_takeIncludeFlag(null).include).toBe(false);
      expect(_takeIncludeFlag(undefined).include).toBe(false);
      expect(_takeIncludeFlag(42).include).toBe(false);
    });

    it('returns include=false but still strips the flag when it is set to a falsy value', () => {
      const out = _takeIncludeFlag({ where: {}, [INCLUDE_SOFT_DELETED]: false });
      expect(out.include).toBe(false);
      expect(out.rest).toEqual({ where: {} });
    });
  });

  describe('_softDeleteQuery (the $allOperations hook)', () => {
    /** A fake Prisma `query` that records the args it got and returns `result`. */
    function fakeQuery(result: unknown = []) {
      const calls: unknown[] = [];
      const query = jest.fn(async (a: unknown) => {
        calls.push(a);
        return result;
      });
      return { query, calls };
    }

    it.each(['findMany', 'findFirst', 'findFirstOrThrow', 'count', 'updateMany'])(
      '%s on a soft model: adds deletedAt:null by default',
      async (operation) => {
        const { query, calls } = fakeQuery();
        await _softDeleteQuery({ model: 'Vehicle', operation, args: { where: { carrierId: 'c' } }, query });
        expect(calls).toEqual([{ where: { carrierId: 'c', deletedAt: null } }]);
      },
    );

    it.each(['findMany', 'findFirst', 'findFirstOrThrow', 'count', 'updateMany'])(
      '%s on a soft model with the flag: no filter, flag stripped — also after Prisma’s clone',
      async (operation) => {
        const { query, calls } = fakeQuery();
        const args = prismaLikeClone({ where: { carrierId: 'c' }, [INCLUDE_SOFT_DELETED]: true });
        await _softDeleteQuery({ model: 'Vehicle', operation, args, query });
        expect(calls).toEqual([{ where: { carrierId: 'c' } }]);
      },
    );

    it('findMany() without args on a soft model filters too', async () => {
      const { query, calls } = fakeQuery();
      await _softDeleteQuery({ model: 'Vehicle', operation: 'findMany', args: undefined, query });
      expect(calls).toEqual([{ where: { deletedAt: null } }]);
    });

    it('keeps an explicit deletedAt filter (e.g. tombstone lookups)', async () => {
      const { query, calls } = fakeQuery();
      await _softDeleteQuery({
        model: 'Vehicle',
        operation: 'findFirst',
        args: { where: { deletedAt: { not: null } } },
        query,
      });
      expect(calls).toEqual([{ where: { deletedAt: { not: null } } }]);
    });

    it('findUnique post-filters a soft-deleted row unless the flag is set', async () => {
      const row = { id: 'v', deletedAt: new Date('2026-11-01') };
      const hidden = fakeQuery(row);
      await expect(
        _softDeleteQuery({ model: 'Vehicle', operation: 'findUnique', args: { where: { id: 'v' } }, query: hidden.query }),
      ).resolves.toBeNull();

      const shown = fakeQuery(row);
      await expect(
        _softDeleteQuery({
          model: 'Vehicle',
          operation: 'findUnique',
          args: { where: { id: 'v' }, [INCLUDE_SOFT_DELETED]: true },
          query: shown.query,
        }),
      ).resolves.toBe(row);
      expect(shown.calls).toEqual([{ where: { id: 'v' } }]);
    });

    it('findUniqueOrThrow throws on a soft-deleted row unless the flag is set', async () => {
      const row = { id: 'v', deletedAt: new Date('2026-11-01') };
      await expect(
        _softDeleteQuery({
          model: 'Vehicle',
          operation: 'findUniqueOrThrow',
          args: { where: { id: 'v' } },
          query: fakeQuery(row).query,
        }),
      ).rejects.toThrow(/soft-deleted/);
      await expect(
        _softDeleteQuery({
          model: 'Vehicle',
          operation: 'findUniqueOrThrow',
          args: { where: { id: 'v' }, [INCLUDE_SOFT_DELETED]: true },
          query: fakeQuery(row).query,
        }),
      ).resolves.toBe(row);
    });

    it('strips the flag on a model outside SOFT_DELETE_MODELS and adds no filter', async () => {
      const { query, calls } = fakeQuery(0);
      await _softDeleteQuery({
        model: 'GuaranteeIdleEpisode',
        operation: 'count',
        args: { where: { carrierId: 'c' }, [INCLUDE_SOFT_DELETED]: true },
        query,
      });
      expect(calls).toEqual([{ where: { carrierId: 'c' } }]);
    });

    it.each(['create', 'update', 'upsert', 'aggregate', 'groupBy'])(
      '%s: passed through untouched, flag stripped',
      async (operation) => {
        const plain = fakeQuery({});
        const args = { where: { id: 'v' }, data: { notes: 'x' } };
        await _softDeleteQuery({ model: 'Vehicle', operation, args, query: plain.query });
        expect(plain.calls).toEqual([args]);

        const flagged = fakeQuery({});
        await _softDeleteQuery({
          model: 'Vehicle',
          operation,
          args: { ...args, [INCLUDE_SOFT_DELETED]: true },
          query: flagged.query,
        });
        expect(flagged.calls).toEqual([args]);
      },
    );

    it.each(['delete', 'deleteMany'])(
      '%s of a non-soft model: Prisma’s own delete, continued via query(args) — flag stripped, no filter',
      async (operation) => {
        const { query, calls } = fakeQuery({ count: 1 });
        await _softDeleteQuery({
          model: 'PushSubscription',
          operation,
          args: { where: { userId: 'u' }, [INCLUDE_SOFT_DELETED]: true },
          query,
        });
        expect(calls).toEqual([{ where: { userId: 'u' } }]);
      },
    );
  });

  // The `model` overrides, driven with a fake delegate as `this`
  // (`Prisma.getExtensionContext` returns its argument). Transaction-binding
  // against Postgres: `test/soft-delete-transactions.db.spec.ts`.
  describe('the delete overrides (model component)', () => {
    it('are registered for the soft models only — every other model keeps Prisma’s own delete', () => {
      const expected = SOFT_DELETE_MODELS.map((m) => m.charAt(0).toLowerCase() + m.slice(1));
      expect(Object.keys(_softDeleteModelOverrides).sort()).toEqual([...expected].sort());
      expect(_softDeleteModelOverrides).not.toHaveProperty('pushSubscription');
      expect(_softDeleteModelOverrides).not.toHaveProperty('stanowiskoRoleMapping');
      expect(_softDeleteModelOverrides).not.toHaveProperty('trailerType');
    });

    function fakeDelegate(model = 'CarrierAttachment') {
      const key = model.charAt(0).toLowerCase() + model.slice(1);
      const parent = {
        delete: jest.fn(async (_a: unknown) => ({ id: 'hard' })),
        deleteMany: jest.fn(async (_a: unknown) => ({ count: 1 })),
      };
      const ctx = {
        $name: model,
        $parent: { [key]: parent },
        update: jest.fn(async (_a: unknown) => ({ id: 'soft' })),
        updateMany: jest.fn(async (_a: unknown) => ({ count: 2 })),
      };
      return { ctx, parent };
    }

    it('delete → update setting deletedAt on the same delegate', async () => {
      const { ctx, parent } = fakeDelegate();
      await expect(_softDeleteModelMethods.delete.call(ctx, { where: { id: 'a' } })).resolves.toEqual({ id: 'soft' });
      expect(ctx.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { deletedAt: expect.any(Date) } });
      expect(parent.delete).not.toHaveBeenCalled();
    });

    it('deleteMany → updateMany guarded by deletedAt: null (kept when explicit; no where → all live rows)', async () => {
      const { ctx } = fakeDelegate();
      await _softDeleteModelMethods.deleteMany.call(ctx, { where: { carrierId: 'c' } });
      await _softDeleteModelMethods.deleteMany.call(ctx, { where: { deletedAt: { not: null } } });
      await _softDeleteModelMethods.deleteMany.call(ctx, undefined);
      expect(ctx.updateMany.mock.calls.map(([a]) => (a as { where: unknown }).where)).toEqual([
        { carrierId: 'c', deletedAt: null },
        { deletedAt: { not: null } },
        { deletedAt: null },
      ]);
    });

    it('delete without a where clause throws', async () => {
      const { ctx } = fakeDelegate();
      await expect(_softDeleteModelMethods.delete.call(ctx, {})).rejects.toThrow(/requires a where clause/);
    });

    it.each(['delete', 'deleteMany'] as const)(
      '%s with the flag → the real delete on $parent (the transaction-bound pre-extension client), flag stripped',
      async (op) => {
        const { ctx, parent } = fakeDelegate('Vehicle');
        await _softDeleteModelMethods[op].call(ctx, { where: { id: 'v' }, [INCLUDE_SOFT_DELETED]: true });
        expect(parent[op]).toHaveBeenCalledWith({ where: { id: 'v' } });
        expect(ctx.update).not.toHaveBeenCalled();
        expect(ctx.updateMany).not.toHaveBeenCalled();
      },
    );

    it('fails loudly when $parent has no delegate for the model', async () => {
      const ctx = { $name: 'Vehicle', $parent: {}, update: jest.fn(), updateMany: jest.fn() };
      await expect(
        _softDeleteModelMethods.delete.call(ctx, { where: { id: 'v' }, [INCLUDE_SOFT_DELETED]: true }),
      ).rejects.toThrow(/no parent Prisma delegate for model "Vehicle"/);
    });
  });
});
