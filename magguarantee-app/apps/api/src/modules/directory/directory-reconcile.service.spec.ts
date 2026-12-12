// The reconcile pass (docs/24 §A4).
//
// Two failure modes are worth more than the rest of this suite combined:
// silently disabling the whole company because MAGSpace answered oddly, and
// silently disabling the people an admin approved by hand. Both get tests that
// say so.

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';

import type { Env } from '../../config/env.schema';
import type { AuditWriter } from '../audit/audit.service';
import { recordingLiveBus } from '../live/testing/recording-live-bus';
import type { MailService } from '../mail/mail.service';
import type {
  UserPlannerTeamRow,
  UsersRepository,
  UserRow,
} from '../users/users.repository';
import { DirectoryReconcileService } from './directory-reconcile.service';
import type { DirectoryState } from './directory-state';
import type { DirectoryService } from './directory.service';
import { DirectoryUnavailableError, type MagspaceClient, type MagspaceEmployee } from './magspace.client';

const NOW = new Date('2026-09-09T12:00:00.000Z');

function employee(over: Partial<MagspaceEmployee> = {}): MagspaceEmployee {
  return {
    id: 'emp-1',
    email: 'jan.kowalski@example.com',
    firstName: 'Jan',
    lastName: 'Kowalski',
    active: true,
    stanowisko: { code: 'PLANISTA', name: 'Planista' },
    employedFrom: null,
    employedTo: null,
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

function user(over: Partial<UserRow> = {}): UserRow {
  return {
    id: 'u-1',
    login: 'jan.kowalski',
    email: 'jan.kowalski@example.com',
    passwordHash: null,
    role: 'planista',
    name: 'Jan Kowalski',
    active: true,
    liderId: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    authProvider: 'google',
    managedBy: 'magspace',
    googleSub: 'sub-1',
    magspaceEmployeeId: 'emp-1',
    directorySyncedAt: NOW,
    roleOverride: null,
    // docs/25 B6 — no per-user overrides.
    extraPermissions: [],
    deniedPermissions: [],
    lider: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
    deletedAt: over.deletedAt ?? null,
  };
}

function makeHarness(opts: {
  managed?: UserRow[];
  localStaff?: UserRow[];
  roster?: MagspaceEmployee[];
  mode?: 'enforce' | 'report';
  accessFor?: (s: MagspaceEmployee['stanowisko']) => { role: string; lider: boolean } | null;
  rosterFails?: boolean;
  failureSince?: Date;
  alreadyAlerted?: boolean;
  /** 2026-11-12 — userId → his planista team (`team_members`). */
  plannerTeams?: Record<string, UserPlannerTeamRow>;
  /** T3 — userId → his dispatcher teams (`team_members`, kind=dyspozytor). */
  dispatcherTeams?: Record<string, UserPlannerTeamRow[]>;
} = {}) {
  const magspace = {
    isConfigured: true,
    listAll: jest.fn(async () => {
      if (opts.rosterFails) throw new DirectoryUnavailableError('down');
      return { items: opts.roster ?? [], generatedAt: NOW.toISOString() };
    }),
  } as unknown as jest.Mocked<MagspaceClient>;

  const directory = {
    deprovision: jest.fn(async () => undefined),
    accessFor: jest.fn(async (s: MagspaceEmployee['stanowisko']) =>
      opts.accessFor ? opts.accessFor(s) : s ? { role: 'planista', lider: false } : null,
    ),
  } as unknown as jest.Mocked<DirectoryService>;

  const users = {
    listManagedByDirectory: jest.fn(async () => opts.managed ?? []),
    listLocalStaff: jest.fn(async () => opts.localStaff ?? []),
    listByRole: jest.fn(async () => [
      user({ id: 'a-1', login: 'admin', email: 'admin@example.com', role: 'admin', managedBy: 'local' }),
    ]),
    update: jest.fn(async (id: string, data: Partial<UserRow>) => user({ id, ...data })),
    findPlannerTeam: jest.fn(async (id: string) => opts.plannerTeams?.[id] ?? null),
    findDispatcherTeams: jest.fn(async (id: string) => opts.dispatcherTeams?.[id] ?? []),
  } as unknown as jest.Mocked<UsersRepository>;

  const state = {
    markReconcileRun: jest.fn(async () => undefined),
    clearFailure: jest.fn(async () => undefined),
    markFailureAlerted: jest.fn(async () => undefined),
    recordFailure: jest.fn(async () => ({
      since: opts.failureSince ?? NOW,
      alreadyAlerted: opts.alreadyAlerted ?? false,
    })),
  } as unknown as jest.Mocked<DirectoryState>;

  const mail = {
    enqueueDirectoryReconcileReport: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<MailService>;

  const audit = { log: jest.fn(async () => undefined) } as unknown as jest.Mocked<AuditWriter>;

  const config = {
    get: (key: keyof Env) => {
      switch (key) {
        case 'DIRECTORY_RECONCILE_MODE':
          return opts.mode ?? 'enforce';
        case 'DIRECTORY_RECONCILE_ENABLED':
          return true;
        case 'DIRECTORY_RECONCILE_INTERVAL_MIN':
          return 15;
        default:
          return undefined;
      }
    },
  } as unknown as ConfigService<Env, true>;

  const scheduler = {
    addInterval: jest.fn(),
    deleteInterval: jest.fn(),
    doesExist: jest.fn(() => false),
  } as unknown as jest.Mocked<SchedulerRegistry>;

  const live = recordingLiveBus();
  const svc = new DirectoryReconcileService(
    magspace,
    directory,
    users,
    state,
    mail,
    audit,
    config,
    scheduler,
    live,
  );
  return { svc, magspace, directory, users, state, mail, audit, scheduler, live };
}

/** 12 managed users so the 30 % valve sits above the 5-account floor. */
function manyManaged(n: number): UserRow[] {
  return Array.from({ length: n }, (_, i) =>
    user({
      id: `u-${i}`,
      login: `user${i}`,
      email: `user${i}@example.com`,
      magspaceEmployeeId: `emp-${i}`,
    }),
  );
}

describe('DirectoryReconcileService.run', () => {
  it('does nothing when the directory is not configured', async () => {
    const h = makeHarness();
    (h.magspace as unknown as { isConfigured: boolean }).isConfigured = false;

    await expect(h.svc.run(NOW)).resolves.toMatchObject({
      ran: false,
      skippedReason: 'not_configured',
    });
    expect(h.magspace.listAll).not.toHaveBeenCalled();
  });

  it('disables an account whose employee is terminated', async () => {
    const u = user();
    const h = makeHarness({
      managed: [u],
      roster: [employee({ active: false })],
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).toHaveBeenCalledWith(u, 'reconcile_inactive');
  });

  it('disables an account whose employee vanished from the roster', async () => {
    const u = user();
    const h = makeHarness({ managed: [u], roster: [employee({ id: 'someone-else', email: 'x@example.com' })] });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).toHaveBeenCalledWith(u, 'reconcile_not_found');
  });

  it('disables an account whose stanowisko lost its mapping', async () => {
    const u = user();
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => null });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).toHaveBeenCalledWith(u, 'reconcile_unmapped');
  });

  it('NEVER disables a hand-approved user whose stanowisko is unmapped', async () => {
    // The manual-approval path (docs/24 §4). Their stanowisko is unmapped by
    // design and always will be — without the roleOverride branch, the very
    // people an admin approved would be disabled every fifteen minutes.
    const u = user({ role: 'weryfikator', roleOverride: 'weryfikator' });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ stanowisko: { code: 'CONTROLLING', name: 'Controlling' } })],
      accessFor: () => null,
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).not.toHaveBeenCalled();
    expect(h.directory.accessFor).not.toHaveBeenCalled();
  });

  it('never re-points a hand-approved user at the mapped role', async () => {
    const u = user({ role: 'weryfikator', roleOverride: 'weryfikator' });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.update).not.toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ role: 'planista' }),
    );
  });

  it('applies a changed role and audits it as a system action', async () => {
    const u = user({ role: 'dyspozytor' });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ role: 'planista' }),
    );
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'system.syncUserFromDirectory', actor: 'system' }),
    );
  });

  // ── leader flag (docs/28 §2) ────────────────────────────

  it('a change of the leader flag alone is one role change: one UPDATE, one audit row, one mail line', async () => {
    // PLANISTA → PLANISTA_LIDER: same role, the flag is the whole change.
    const u = user({ role: 'planista', lider: false });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ stanowisko: { code: 'PLANISTA_LIDER', name: 'Planista lider' } })],
      accessFor: () => ({ role: 'planista', lider: true }),
    });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ roleChanged: 1 });

    // Name unchanged → the pair's UPDATE is the only write, role + lider together.
    expect(h.users.update).toHaveBeenCalledTimes(1);
    expect(h.users.update).toHaveBeenCalledWith(u.id, {
      role: 'planista',
      lider: true,
      directorySyncedAt: NOW,
    });
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledWith({
      action: 'system.syncUserFromDirectory',
      targetType: 'User',
      targetKey: 'jan.kowalski',
      before: { role: 'planista', lider: false },
      after: { role: 'planista', lider: true },
      actor: 'system',
    });
    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({
        roleChanges: [
          {
            login: 'jan.kowalski',
            name: 'Jan Kowalski',
            fromRole: 'planista',
            fromLider: false,
            toRole: 'planista',
            toLider: true,
          },
        ],
      }),
    );
  });

  it('takes the flag away when the stanowisko stops being a leader one', async () => {
    const u = user({ role: 'dyspozytor', lider: true });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ stanowisko: { code: 'DYSPOZYTOR', name: 'Dyspozytor' } })],
      accessFor: () => ({ role: 'dyspozytor', lider: false }),
    });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ role: 'dyspozytor', lider: false }),
    );
  });

  it('never touches liderId — neither the planista’s own link nor his subordinates’ (docs/29 U9, U10)', async () => {
    // A planista-lider loses the flag AND a planista loses the planista role:
    // the reconcile writes (role, lider) only; `liderId` is admin-owned.
    const leader = user({ id: 'u-lead', role: 'planista', lider: true, magspaceEmployeeId: 'emp-1' });
    const sub = user({
      id: 'u-sub',
      login: 'anna.nowak',
      email: 'anna.nowak@example.com',
      role: 'planista',
      liderId: 'u-lead',
      magspaceEmployeeId: 'emp-2',
    });
    const h = makeHarness({
      managed: [leader, sub],
      roster: [
        employee({ id: 'emp-1' }),
        employee({ id: 'emp-2', email: 'anna.nowak@example.com', firstName: 'Anna', lastName: 'Nowak' }),
      ],
      accessFor: () => ({ role: 'opiekun', lider: false }),
    });

    await h.svc.run(NOW);

    const calls = (h.users.update as jest.Mock).mock.calls as [string, Record<string, unknown>][];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, data] of calls) expect('liderId' in data).toBe(false);
  });

  it('writes role and flag in the same UPDATE when both change', async () => {
    const u = user({ role: 'opiekun', lider: false });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'planista', lider: true }),
    });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledTimes(1);
    expect(h.users.update).toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ role: 'planista', lider: true }),
    );
  });

  it('is quiet when role and flag both still match', async () => {
    const u = user({ role: 'planista', lider: true });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'planista', lider: true }),
    });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ roleChanged: 0 });
    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.mail.enqueueDirectoryReconcileReport).not.toHaveBeenCalled();
  });

  it('never touches the flag of an override account (a hand-granted DAF leader)', async () => {
    const u = user({ role: 'opiekun', roleOverride: 'opiekun', lider: true });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ stanowisko: { code: 'DAF', name: 'DAF' } })],
      accessFor: () => ({ role: 'opiekun', lider: false }),
    });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ roleChanged: 0 });
    expect(h.directory.accessFor).not.toHaveBeenCalled();
    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('in report mode it reports a flag change without writing it', async () => {
    const u = user({ role: 'planista', lider: false });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'planista', lider: true }),
      mode: 'report',
    });

    await h.svc.run(NOW);

    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({
        mode: 'report',
        roleChanges: [expect.objectContaining({ fromLider: false, toLider: true })],
      }),
    );
  });

  it('propagates a renamed employee', async () => {
    const u = user({ name: 'Jan Kowalski' });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ lastName: 'Kowalska-Nowak' })],
    });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ name: 'Jan Kowalska-Nowak' }),
    );
  });

  it('matches on the MAGSpace id even after a Workspace e-mail rename', async () => {
    const u = user({ email: 'old.address@example.com' });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ id: 'emp-1', email: 'new.address@example.com' })],
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).not.toHaveBeenCalled();
  });

  it('sends nothing when the run is quiet', async () => {
    const h = makeHarness({ managed: [user()], roster: [employee()] });

    await h.svc.run(NOW);

    expect(h.mail.enqueueDirectoryReconcileReport).not.toHaveBeenCalled();
  });

  // ── the safety valve ────────────────────────────────────

  it('aborts and changes NOTHING when the roster comes back empty', async () => {
    // An empty roster cannot mean "everyone was fired" — only that the answer
    // was not real. This is the single most destructive thing this job could do.
    const h = makeHarness({ managed: manyManaged(12), roster: [] });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ aborted: true });

    expect(h.directory.deprovision).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'system.abortDirectoryReconcile',
        reason: 'empty roster',
      }),
    );
    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({ aborted: true }),
    );
  });

  it('aborts when a run would disable more than 30 % of the managed users', async () => {
    const managed = manyManaged(20);
    // Roster only knows the first 5 → 15 would be disabled, over the limit of 6.
    const roster = managed.slice(0, 5).map((u, i) => employee({ id: `emp-${i}`, email: u.email }));
    const h = makeHarness({ managed, roster });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ aborted: true });
    expect(h.directory.deprovision).not.toHaveBeenCalled();
  });

  it('allows a small purge to go through — the floor is 5 accounts', async () => {
    // 4 of 6, which is over 30 % but under the absolute floor: a genuinely
    // small company must not be permanently blocked by the percentage rule.
    const managed = manyManaged(6);
    const roster = managed.slice(0, 2).map((u, i) => employee({ id: `emp-${i}`, email: u.email }));
    const h = makeHarness({ managed, roster });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({ aborted: false, deprovisioned: 4 });
    expect(h.directory.deprovision).toHaveBeenCalledTimes(4);
  });

  // ── report mode ─────────────────────────────────────────

  it('in report mode it decides everything and applies nothing', async () => {
    const h = makeHarness({
      managed: [user()],
      roster: [employee({ active: false })],
      mode: 'report',
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).not.toHaveBeenCalled();
    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({ mode: 'report', deprovisioned: [expect.anything()] }),
    );
  });

  // ── local accounts ──────────────────────────────────────

  it('reports, but never disables, a locally-managed staff account of a departed employee', async () => {
    // `local` includes every admin. Auto-disabling one is how you lock yourself
    // out of your own system during an incident.
    const localAdmin = user({
      id: 'a-2',
      login: 'old.admin',
      email: 'old.admin@example.com',
      role: 'admin',
      managedBy: 'local',
    });
    const h = makeHarness({
      managed: [],
      localStaff: [localAdmin],
      roster: [employee({ id: 'emp-9', email: 'old.admin@example.com', active: false })],
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).not.toHaveBeenCalled();
    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalledWith(
      'admin@example.com',
      expect.objectContaining({ localNotices: [expect.objectContaining({ login: 'old.admin' })] }),
    );
  });

  // ── outages ─────────────────────────────────────────────

  it('skips the run quietly when MAGSpace is briefly unreachable', async () => {
    const h = makeHarness({ rosterFails: true, failureSince: NOW });

    await expect(h.svc.run(NOW)).resolves.toMatchObject({
      ran: false,
      skippedReason: 'unavailable',
    });
    expect(h.mail.enqueueDirectoryReconcileReport).not.toHaveBeenCalled();
    // Crucially: a directory we cannot reach disables nobody.
    expect(h.directory.deprovision).not.toHaveBeenCalled();
  });

  it('alerts once when the outage passes two hours', async () => {
    const threeHoursAgo = new Date(NOW.getTime() - 3 * 60 * 60 * 1000);
    const h = makeHarness({ rosterFails: true, failureSince: threeHoursAgo });

    await h.svc.run(NOW);

    expect(h.mail.enqueueDirectoryReconcileReport).toHaveBeenCalled();
    expect(h.state.markFailureAlerted).toHaveBeenCalled();
  });

  it('does not re-alert for an outage it already reported', async () => {
    const threeHoursAgo = new Date(NOW.getTime() - 3 * 60 * 60 * 1000);
    const h = makeHarness({
      rosterFails: true,
      failureSince: threeHoursAgo,
      alreadyAlerted: true,
    });

    await h.svc.run(NOW);

    expect(h.mail.enqueueDirectoryReconcileReport).not.toHaveBeenCalled();
  });

  it('clears the outage state after a successful run', async () => {
    const h = makeHarness({ managed: [user()], roster: [employee()] });

    await h.svc.run(NOW);

    expect(h.state.clearFailure).toHaveBeenCalled();
    expect(h.state.markReconcileRun).toHaveBeenCalledWith(NOW);
  });

  // ── report dispatch visibility (logging audit item 11) ─────

  it('logs the reason for every admin whose report could not be enqueued', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const h = makeHarness({
      managed: [user({ id: 'u-9', login: 'gone' })],
      roster: [],
      // An empty roster with managed users aborts → the admins get a report.
    });
    h.mail.enqueueDirectoryReconcileReport.mockRejectedValueOnce(
      new Error('Queue is closed'),
    );

    await h.svc.run(NOW);

    const rejected = warn.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((l) => l.msg === 'directory reconcile report: enqueue rejected for admin');
    expect(rejected).toEqual([
      expect.objectContaining({
        report: 'aborted-run',
        adminId: 'a-1',
        errorName: 'Error',
        errorMessage: 'Queue is closed',
      }),
    ]);
    // The admin is identified by id — no address in the log line.
    expect(JSON.stringify(rejected)).not.toContain('admin@example.com');
    warn.mockRestore();
  });

  it('logs rejected outage alerts too', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const threeHoursAgo = new Date(NOW.getTime() - 3 * 60 * 60 * 1000);
    const h = makeHarness({ rosterFails: true, failureSince: threeHoursAgo });
    h.mail.enqueueDirectoryReconcileReport.mockRejectedValueOnce(new Error('boom'));

    await h.svc.run(NOW);

    expect(
      warn.mock.calls.some(
        (c) =>
          (c[0] as Record<string, unknown>).msg ===
            'directory reconcile report: enqueue rejected for admin' &&
          (c[0] as Record<string, unknown>).report === 'outage',
      ),
    ).toBe(true);
    warn.mockRestore();
  });
});


// ── docs/25 §3 B6 — per-user permission overrides ─────────────
describe('DirectoryReconcileService.run — permission overrides (docs/25 B6)', () => {
  it('a role change prunes the stored overrides in the same UPDATE and writes a system row', async () => {
    const u = user({ role: 'opiekun', deniedPermissions: ['carrier_documents.add', 'vehicles.read'] });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledTimes(1);
    expect(h.users.update).toHaveBeenCalledWith(u.id, {
      role: 'planista',
      lider: false,
      directorySyncedAt: NOW,
      extraPermissions: [],
      deniedPermissions: ['vehicles.read'],
    });
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'system.pruneUserPermissions',
        actor: 'system',
        targetKey: u.login,
        metadata: { trigger: 'reconcile', removed: { extra: [], denied: ['carrier_documents.add'] } },
      }),
    );
  });

  it('a leader demotion prunes a denied leader right', async () => {
    const u = user({ role: 'planista', lider: true, deniedPermissions: ['vehicles.planner_transfer.decide'] });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(
      u.id,
      expect.objectContaining({ lider: false, deniedPermissions: [] }),
    );
  });

  it('a role change with nothing to prune writes exactly the pre-B6 UPDATE, no prune row', async () => {
    const u = user({ role: 'dyspozytor', deniedPermissions: ['vehicles.read'] });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(u.id, { role: 'planista', lider: false, directorySyncedAt: NOW });
    expect(h.audit.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'system.pruneUserPermissions' }),
    );
  });

  it('report mode prunes nothing (it writes nothing)', async () => {
    const u = user({ role: 'opiekun', deniedPermissions: ['carrier_documents.add'] });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'planista', lider: false }),
      mode: 'report',
    });

    await h.svc.run(NOW);

    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('an override account is never re-pointed, so never pruned — and never seeded', async () => {
    const u = user({ role: 'weryfikator', roleOverride: 'weryfikator', deniedPermissions: ['km.verify'] });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'planista', lider: false }) });

    await h.svc.run(NOW);

    for (const [, data] of h.users.update.mock.calls) {
      expect(data).not.toHaveProperty('extraPermissions');
      expect(data).not.toHaveProperty('deniedPermissions');
    }
  });
});

// ── 2026-11-12 — a planista leaving the role leaves his team (T1) ──
describe('DirectoryReconcileService.run — planista team membership (company-wide teams)', () => {
  const TEAM: UserPlannerTeamRow = { id: 't-1', name: '1.1.13' };

  it('a planista re-mapped to another role leaves his team in the same UPDATE + system row', async () => {
    const u = user({ role: 'planista' });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'opiekun', lider: false }),
      plannerTeams: { [u.id]: TEAM },
    });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledTimes(1);
    expect(h.users.update).toHaveBeenCalledWith(u.id, {
      role: 'opiekun',
      lider: false,
      directorySyncedAt: NOW,
      dropPlannerTeamMembership: true,
    });
    expect(h.audit.log).toHaveBeenCalledWith({
      action: 'system.leavePlannerTeam',
      targetType: 'User',
      targetKey: u.login,
      before: { role: 'planista', plannerTeam: { id: 't-1', name: '1.1.13' } },
      after: { role: 'opiekun', plannerTeam: null },
      metadata: { trigger: 'reconcile', userId: u.id },
      actor: 'system',
    });
  });

  it('a planista in no team: exactly the plain role UPDATE, no team row', async () => {
    const u = user({ role: 'planista' });
    const h = makeHarness({ managed: [u], roster: [employee()], accessFor: () => ({ role: 'opiekun', lider: false }) });

    await h.svc.run(NOW);

    expect(h.users.findPlannerTeam).toHaveBeenCalledWith(u.id);
    expect(h.users.update).toHaveBeenCalledWith(u.id, { role: 'opiekun', lider: false, directorySyncedAt: NOW });
    expect(h.audit.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'system.leavePlannerTeam' }),
    );
  });

  it('a leader-flag change of a planista keeps the team — not even looked up', async () => {
    const u = user({ role: 'planista', lider: false });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'planista', lider: true }),
      plannerTeams: { [u.id]: TEAM },
    });

    await h.svc.run(NOW);

    expect(h.users.findPlannerTeam).not.toHaveBeenCalled();
    expect(h.users.update).toHaveBeenCalledWith(u.id, { role: 'planista', lider: true, directorySyncedAt: NOW });
  });

  it('report mode removes nothing', async () => {
    const u = user({ role: 'planista' });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'opiekun', lider: false }),
      plannerTeams: { [u.id]: TEAM },
      mode: 'report',
    });

    await h.svc.run(NOW);

    expect(h.users.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('a deprovisioned (deactivated) planista keeps his team', async () => {
    const u = user({ role: 'planista' });
    const h = makeHarness({
      managed: [u],
      roster: [employee({ active: false })],
      plannerTeams: { [u.id]: TEAM },
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).toHaveBeenCalledWith(u, 'reconcile_inactive');
    expect(h.users.findPlannerTeam).not.toHaveBeenCalled();
    expect(h.users.update).not.toHaveBeenCalled();
  });
});

// ── T3 (2026-11-13) — a dyspozytor leaving the role leaves ALL his teams ──
describe('DirectoryReconcileService.run — dispatcher team memberships (T3)', () => {
  const TEAMS: UserPlannerTeamRow[] = [
    { id: 't-1', name: '1.2.3' },
    { id: 't-2', name: '1.2.5' },
  ];

  it('a dyspozytor re-mapped to another role leaves every team in the same UPDATE + one system row', async () => {
    const u = user({ role: 'dyspozytor' });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'opiekun', lider: false }),
      dispatcherTeams: { [u.id]: TEAMS },
    });

    await h.svc.run(NOW);

    expect(h.users.update).toHaveBeenCalledWith(u.id, {
      role: 'opiekun',
      lider: false,
      directorySyncedAt: NOW,
      dropDispatcherTeamMemberships: true,
    });
    expect(h.audit.log).toHaveBeenCalledWith({
      action: 'system.leaveDispatcherTeams',
      targetType: 'User',
      targetKey: u.login,
      before: { role: 'dyspozytor', dispatcherTeams: TEAMS },
      after: { role: 'opiekun', dispatcherTeams: [] },
      metadata: { trigger: 'reconcile', userId: u.id },
      actor: 'system',
    });
  });

  it('a leader-flag change of a dyspozytor keeps his teams — not even looked up', async () => {
    const u = user({ role: 'dyspozytor', lider: false });
    const h = makeHarness({
      managed: [u],
      roster: [employee()],
      accessFor: () => ({ role: 'dyspozytor', lider: true }),
      dispatcherTeams: { [u.id]: TEAMS },
    });

    await h.svc.run(NOW);

    expect(h.users.findDispatcherTeams).not.toHaveBeenCalled();
    expect(h.users.update).toHaveBeenCalledWith(u.id, { role: 'dyspozytor', lider: true, directorySyncedAt: NOW });
  });
});

// docs/35 decision 8 — the reconcile is an interval job, not a request: an
// enforced run that changed accounts tells the open streams `user`, once.
describe('DirectoryReconcileService.run — live event `user`', () => {
  it.each<[string, () => ReturnType<typeof makeHarness>]>([
    ['a deprovision', () => makeHarness({ managed: [user()], roster: [employee({ active: false })] })],
    ['a role change', () => makeHarness({ managed: [user({ role: 'opiekun' })], roster: [employee()] })],
    [
      'a rename',
      () => makeHarness({ managed: [user({ name: 'Jan Kowalski' })], roster: [employee({ lastName: 'Kowalska-Nowak' })] }),
    ],
  ])('%s → one event after the writes', async (_label, harness) => {
    const h = harness();

    await h.svc.run(NOW);

    expect(h.live.published).toEqual([{ topics: ['user'] }]);
  });

  it('several changes in one run → still one event, after the last write', async () => {
    const managed = manyManaged(6);
    const roster = managed.slice(0, 4).map((u, i) => employee({ id: `emp-${i}`, email: u.email }));
    const h = makeHarness({ managed, roster });
    (h.users.update as jest.Mock).mockImplementation(async (id: string, data: Partial<UserRow>) => {
      expect(h.live.published).toEqual([]);
      return user({ id, ...data });
    });

    await h.svc.run(NOW);

    expect(h.directory.deprovision).toHaveBeenCalledTimes(2);
    expect(h.live.published).toEqual([{ topics: ['user'] }]);
  });

  it.each<[string, () => ReturnType<typeof makeHarness>]>([
    ['a quiet run', () => makeHarness({ managed: [user()], roster: [employee()] })],
    [
      'report mode (decides, writes nothing)',
      () => makeHarness({ managed: [user()], roster: [employee({ active: false })], mode: 'report' }),
    ],
    ['the safety valve', () => makeHarness({ managed: manyManaged(12), roster: [] })],
    ['MAGSpace unreachable', () => makeHarness({ rosterFails: true, failureSince: NOW })],
  ])('%s → no event', async (_label, harness) => {
    const h = harness();

    await h.svc.run(NOW);

    expect(h.live.published).toEqual([]);
  });
});

describe('DirectoryReconcileService scheduling', () => {
  it('registers a dynamic interval from env', async () => {
    const h = makeHarness();
    h.svc.onModuleInit();

    expect(h.scheduler.addInterval).toHaveBeenCalledWith(
      'directory-reconcile',
      expect.anything(),
    );
    h.svc.onModuleDestroy();
  });

  it('does not schedule when MAGSpace is unconfigured', () => {
    const h = makeHarness();
    (h.magspace as unknown as { isConfigured: boolean }).isConfigured = false;

    h.svc.onModuleInit();

    expect(h.scheduler.addInterval).not.toHaveBeenCalled();
  });
});
