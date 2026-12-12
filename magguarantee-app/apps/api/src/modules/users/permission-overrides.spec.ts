// Per-user permission overrides — the write side (docs/25 §3 B6).
//
// 1. The helpers: `assertOverridesFit` (the 422s of an admin write),
//    `overridePruneFor` (what a `(role, lider)` change drops).
// 2. The prune site — `UsersService.update` (admin, PATCH /users/:id), driven
//    through the real service: it prunes in the SAME UPDATE as the pair. A
//    census pins that it is the only caller of the helper, so a second site
//    shows up in review.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { RefreshTokenRepository } from '../auth/refresh-token.repository';
import type { PasswordService } from '../auth/password.service';
import {
  assertOverridesFit,
  overridePruneFor,
} from './permission-overrides';
import type { UsersRepository, UserRow } from './users.repository';
import { UsersService } from './users.service';

const NOW = new Date('2026-10-27T09:00:00.000Z');
const DELETE = 'carrier_documents.delete';
const READ = 'carrier_documents.read';
const ADD = 'carrier_documents.add';
const DECIDE = 'vehicles.planner_transfer.decide';

function row(over: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u-1',
    login: 'jan.kowalski',
    email: 'jan.kowalski@example.com',
    passwordHash: null,
    role: 'opiekun',
    name: 'Jan Kowalski',
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    authProvider: 'google',
    googleSub: 'g-1',
    lider: false,
    extraPermissions: [],
    deniedPermissions: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...over,
  };
}

// ─── 1. helpers ──────────────────────────────────────────────

describe('assertOverridesFit', () => {
  const fails = (fn: () => void, code: string, permissions: string[]) => {
    expect(fn).toThrow(
      expect.objectContaining({
        status: 422,
        response: expect.objectContaining({ extensions: { code, permissions } }),
      }),
    );
  };

  it('passes when nothing is sent', () => {
    expect(() => assertOverridesFit({ role: 'admin', lider: false }, {})).not.toThrow();
  });

  it('extra must be in GRANTABLE_EXTRA[role] — offending ids listed in the order sent', () => {
    expect(() => assertOverridesFit({ role: 'przewoznik', lider: false }, { extra: [READ, ADD] })).not.toThrow();
    fails(
      () => assertOverridesFit({ role: 'przewoznik', lider: false }, { extra: [DELETE, READ, 'users.manage'] }),
      'USER_PERMISSION_NOT_GRANTABLE',
      [DELETE, 'users.manage'],
    );
    fails(() => assertOverridesFit({ role: 'opiekun', lider: false }, { extra: [READ] }), 'USER_PERMISSION_NOT_GRANTABLE', [READ]);
    fails(
      () => assertOverridesFit({ role: 'opiekun', lider: false }, { extra: [DELETE] }),
      'USER_PERMISSION_NOT_GRANTABLE',
      [DELETE],
    );
  });

  it('denied must be in permissionsFor(role, lider)', () => {
    expect(() => assertOverridesFit({ role: 'planista', lider: true }, { denied: [DECIDE] })).not.toThrow();
    // An opiekun holds carrier_documents.delete again (2026-11-12) — revocable.
    expect(() => assertOverridesFit({ role: 'opiekun', lider: false }, { denied: [DELETE] })).not.toThrow();
    expect(() => assertOverridesFit({ role: 'opiekun', lider: true }, { denied: [DELETE] })).not.toThrow();
    fails(
      () => assertOverridesFit({ role: 'planista', lider: false }, { denied: [DECIDE, 'gps.read'] }),
      'USER_PERMISSION_NOT_REVOCABLE',
      [DECIDE],
    );
  });

  it('admin: any denial is refused, the whole list echoed; [] is fine', () => {
    fails(
      () => assertOverridesFit({ role: 'admin', lider: false }, { denied: ['users.manage', 'audit.read'] }),
      'USER_ADMIN_CANNOT_BE_DENIED',
      ['users.manage', 'audit.read'],
    );
    expect(() => assertOverridesFit({ role: 'admin', lider: false }, { denied: [] })).not.toThrow();
  });
});

describe('overridePruneFor', () => {
  it('null when (role, lider) does not change — even with inert entries stored', () => {
    expect(overridePruneFor(row({ deniedPermissions: ['gone.permission'] }), { role: 'opiekun', lider: false })).toBeNull();
  });

  it('null when the pair changes but every stored entry still fits', () => {
    expect(overridePruneFor(row({ deniedPermissions: ['vehicles.read'] }), { role: 'planista', lider: false })).toBeNull();
  });

  it('both lists, catalog order, plus what was removed', () => {
    expect(
      overridePruneFor(row({ deniedPermissions: [ADD, 'vehicles.read'] }), { role: 'planista', lider: false }),
    ).toEqual({
      data: { extraPermissions: [], deniedPermissions: ['vehicles.read'] },
      removed: { extra: [], denied: [ADD] },
    });
  });

  it('an opiekun’s carrier_documents.delete denial fits again (2026-11-12): kept on a leader change, dropped only with a role that lacks it', () => {
    const revoked = row({ deniedPermissions: [DELETE, 'vehicles.read'] });
    expect(overridePruneFor(revoked, { role: 'opiekun', lider: false })).toBeNull();
    expect(overridePruneFor(revoked, { role: 'opiekun', lider: true })).toBeNull();
    expect(overridePruneFor(revoked, { role: 'planista', lider: false })).toEqual({
      data: { extraPermissions: [], deniedPermissions: ['vehicles.read'] },
      removed: { extra: [], denied: [DELETE] },
    });
  });

  it('a leader change alone triggers it', () => {
    expect(
      overridePruneFor(row({ role: 'planista', lider: true, deniedPermissions: [DECIDE] }), {
        role: 'planista',
        lider: false,
      }),
    ).toEqual({ data: { extraPermissions: [], deniedPermissions: [] }, removed: { extra: [], denied: [DECIDE] } });
  });
});

// ─── 2. the prune site ─────────────────────────────────

/** A stored row that a move opiekun → planista must prune. */
const STALE = (over: Partial<UserRow> = {}): UserRow =>
  row({ role: 'opiekun', deniedPermissions: [ADD, 'vehicles.read'], ...over });

const PRUNED = { extraPermissions: [], deniedPermissions: ['vehicles.read'] };

describe('the prune site', () => {
  it('UsersService.update — prune in the same UPDATE; recorded by updateUser', async () => {
    const stored = STALE({ id: 'u-loc' });
    const repo = {
      findById: jest.fn(async () => stored),
      update: jest.fn(async (id: string, data: Partial<UserRow>) => ({ ...stored, id, ...data })),
      findLiderMinis: jest.fn(async () => new Map()),
    } as unknown as jest.Mocked<UsersRepository>;
    const svc = new UsersService(repo, {} as PasswordService, {} as RefreshTokenRepository);

    const out = await svc.update('u-loc', { role: 'planista' });

    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith('u-loc', { role: 'planista', ...PRUNED });
    expect(out).toMatchObject({ role: 'planista', ...PRUNED });
  });

  it('census: it is the only caller of overridePruneFor in src/', () => {
    const src = join(__dirname, '..', '..');
    const callers: Record<string, number> = {};
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(path);
        } else if (/\.tsx?$/.test(entry.name) && !/\.spec\.tsx?$/.test(entry.name)) {
          const source = readFileSync(path, 'utf8').replace(/export function overridePruneFor\(/g, '');
          const calls = (source.match(/\boverridePruneFor\(/g) ?? []).length;
          if (calls > 0) callers[relative(src, path).replace(/\\/g, '/')] = calls;
        }
      }
    };
    walk(src);

    expect(callers).toEqual({
      'modules/users/users.service.ts': 1, // update → _resolveOverrides
    });
  });
});
