// The Google sign-in decision tree (docs/24 §A2).
//
// Google only proves who is asking: the account and its role are created by an
// admin. Every branch of `loginWithGoogle` gets a test that names the policy.

import { ForbiddenException, Logger, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';

import { permissionsFor } from '@magguarantee/shared';

import type { Env } from '../../config/env.schema';
import type { AuditWriter } from '../audit/audit.service';
import type { MailService } from '../mail/mail.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import type { UserRow } from '../users/users.repository';
import { AuthService } from './auth.service';
import type { GoogleIdTokenService } from './google/google-id-token.service';
import type { PasswordResetService } from './password-reset.service';
import type { PasswordService } from './password.service';
import type { RefreshTokenRepository } from './refresh-token.repository';
import type { TwoFactorService } from './two-factor.service';

const IDENTITY = {
  sub: 'google-sub-1',
  email: 'jan.kowalski@example.com',
  name: 'Jan Kowalski',
};

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  const now = new Date('2026-09-01T10:00:00.000Z');
  return {
    id: 'u-1',
    login: 'jan.kowalski',
    email: IDENTITY.email,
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
    googleSub: IDENTITY.sub,
    // docs/25 B6 — no per-user overrides.
    extraPermissions: [],
    deniedPermissions: [],
    lider: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeHarness(opts: {
  local?: UserRow | null;
  bySub?: UserRow | null;
} = {}) {
  const users = {
    findByGoogleSub: jest.fn(async () => opts.bySub ?? null),
    findByEmail: jest.fn(async () => opts.local ?? null),
    resetFailedAttempts: jest.fn(async () => undefined),
    updateLastLogin: jest.fn(async () => undefined),
    linkGoogle: jest.fn(async (_id: string, googleSub: string) => ({
      ...(opts.local as UserRow),
      googleSub,
      authProvider: 'google',
    })),
  } as unknown as UsersService;

  const googleIdToken = {
    verifyIdToken: jest.fn(async () => IDENTITY),
  } as unknown as jest.Mocked<GoogleIdTokenService>;

  const audit = {
    log: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<AuditWriter>;

  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        refreshToken: {
          updateMany: async () => ({ count: 1 }),
          create: async () => ({ id: 'rt-new' }),
          update: async () => ({}),
        },
      }),
    ),
  } as unknown as PrismaService;

  const config = {
    get: (key: keyof Env) => {
      switch (key) {
        case 'JWT_ACCESS_TTL':
          return '15m';
        case 'JWT_REFRESH_TTL':
          return '30d';
        case 'JWT_ACCESS_SECRET':
          return 'a'.repeat(32);
        case 'JWT_REFRESH_SECRET':
          return 'b'.repeat(32);
        default:
          return undefined;
      }
    },
  } as unknown as ConfigService<Env, true>;

  const svc = new AuthService(
    users,
    {} as unknown as PasswordService,
    {} as unknown as TwoFactorService,
    {} as unknown as PasswordResetService,
    {} as unknown as RefreshTokenRepository,
    {} as unknown as MailService,
    { signAsync: jest.fn(async () => 'signed.jwt.token') } as unknown as JwtService,
    prisma,
    config,
    googleIdToken,
    audit,
  );

  return { svc, users, googleIdToken, audit, prisma };
}

describe('AuthService.loginWithGoogle', () => {
  it('signs in an existing account with the role and permissions stored on it', async () => {
    const h = makeHarness({ bySub: makeUser({ role: 'planista', lider: true }) });

    const res = await h.svc.loginWithGoogle('a.b.c', {});

    expect(res.user).toMatchObject({ id: 'u-1', role: 'planista', lider: true });
    expect(res.user.permissions).toEqual(permissionsFor('planista', true));
    expect(res.tokens.accessToken).toBeTruthy();
    expect(h.users.linkGoogle).not.toHaveBeenCalled();
  });

  it('refuses an address without an account and creates nothing', async () => {
    const h = makeHarness();

    await expect(h.svc.loginWithGoogle('a.b.c', {})).rejects.toMatchObject({
      status: 403,
      response: { extensions: { code: 'SSO_NO_ACCOUNT' } },
    });
    expect(h.users.linkGoogle).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('matches on googleSub before falling back to the e-mail', async () => {
    // A Workspace address can be renamed; `sub` cannot.
    const bySub = makeUser({ id: 'u-sub', login: 'renamed.person' });
    const h = makeHarness({ bySub, local: makeUser({ id: 'u-email' }) });

    const res = await h.svc.loginWithGoogle('a.b.c', {});

    expect(res.user.id).toBe('u-sub');
    expect(h.users.findByEmail).not.toHaveBeenCalled();
  });

  it('links the Google account on the first sign-in, with its own audit row', async () => {
    const h = makeHarness({ local: makeUser({ googleSub: null, authProvider: 'local' }) });

    const res = await h.svc.loginWithGoogle('a.b.c', { ipAddress: '10.0.0.7' });

    expect(res.user.id).toBe('u-1');
    expect(h.users.linkGoogle).toHaveBeenCalledWith('u-1', IDENTITY.sub);
    expect(h.audit.log.mock.calls.map(([e]) => e.action)).toEqual(['linkGoogleAccount', 'googleLogin']);
    expect(h.audit.log).toHaveBeenCalledWith({
      action: 'linkGoogleAccount',
      targetType: 'User',
      targetKey: 'jan.kowalski',
      actor: { userId: 'u-1', userRole: 'planista', ipAddress: '10.0.0.7' },
    });
  });

  it('refuses a carrier outright and does not link the Google account', async () => {
    const h = makeHarness({ local: makeUser({ role: 'przewoznik', googleSub: null }) });

    await expect(h.svc.loginWithGoogle('a.b.c', {})).rejects.toMatchObject({
      response: { extensions: { code: 'SSO_NOT_FOR_CARRIER' } },
    });
    expect(h.users.linkGoogle).not.toHaveBeenCalled();
  });

  it.each([
    ['deactivated', { active: false }],
    ['soft-deleted', { deletedAt: new Date('2026-09-02T10:00:00.000Z') }],
  ])('refuses a %s account and does not link it', async (_label, over) => {
    const h = makeHarness({ local: makeUser({ googleSub: null, ...over }) });

    await expect(h.svc.loginWithGoogle('a.b.c', {})).rejects.toBeInstanceOf(UnauthorizedException);
    expect(h.users.linkGoogle).not.toHaveBeenCalled();
  });

  it('clears a password-form lockout on a successful Google sign-in', async () => {
    const h = makeHarness({ bySub: makeUser({ failedAttempts: 9 }) });

    await h.svc.loginWithGoogle('a.b.c', {});

    expect(h.users.resetFailedAttempts).toHaveBeenCalledWith('u-1');
    expect(h.users.updateLastLogin).toHaveBeenCalled();
  });

  it('propagates a rejected id_token without looking an account up', async () => {
    const h = makeHarness();
    (h.googleIdToken.verifyIdToken as jest.Mock).mockRejectedValue(new ForbiddenException('nope'));

    await expect(h.svc.loginWithGoogle('a.b.c', {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.users.findByGoogleSub).not.toHaveBeenCalled();
    expect(h.users.findByEmail).not.toHaveBeenCalled();
  });
});

describe('AuthService.loginWithGoogle — googleLogin audit row', () => {
  // `POST /auth/google` is @Public, so the controller cannot audit it: the
  // interceptor has no req.user, falls back to actor 'system', and AuditWriter
  // refuses 'googleLogin' for that actor — every successful sign-in was an
  // empty-bodied 500 (2026-09-10). The service writes the row instead,
  // attributed to the person who signed in.
  const CTX = { ipAddress: '10.0.0.7', userAgent: 'jest' };

  it('attributes the sign-in to the person who signed in', async () => {
    const h = makeHarness({ bySub: makeUser() });

    await h.svc.loginWithGoogle('a.b.c', CTX);

    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledWith({
      action: 'googleLogin',
      targetType: 'User',
      targetKey: 'jan.kowalski',
      metadata: { userAgent: 'jest' },
      actor: { userId: 'u-1', userRole: 'planista', ipAddress: '10.0.0.7' },
    });
  });

  it('leaves ipAddress off the actor when the request carried none', async () => {
    const h = makeHarness({ bySub: makeUser() });

    await h.svc.loginWithGoogle('a.b.c', {});

    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { userId: 'u-1', userRole: 'planista' },
        metadata: { userAgent: null },
      }),
    );
  });

  it('writes no audit row for a refused sign-in', async () => {
    const h = makeHarness();

    await expect(h.svc.loginWithGoogle('a.b.c', CTX)).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('mints no session when the audit write fails', async () => {
    // Losing the session beats an unaudited one — same stance as AuditWriter.
    const h = makeHarness({ bySub: makeUser() });
    h.audit.log.mockRejectedValue(new Error('db down'));

    await expect(h.svc.loginWithGoogle('a.b.c', CTX)).rejects.toThrow('db down');
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.users.updateLastLogin).not.toHaveBeenCalled();
  });
});

describe('AuthService.loginWithGoogle — refused sign-ins are logged', () => {
  const CTX = { ipAddress: '10.0.0.8', userAgent: 'jest' };
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes the request context to the id_token check', async () => {
    const h = makeHarness({ bySub: makeUser() });

    await h.svc.loginWithGoogle('a.b.c', CTX);

    expect(h.googleIdToken.verifyIdToken).toHaveBeenCalledWith('a.b.c', CTX);
  });

  it.each([
    ['carrier_account', { local: makeUser({ role: 'przewoznik' }) }, 'u-1'],
    ['account_inactive', { bySub: makeUser({ active: false }) }, 'u-1'],
    ['no_account', {}, null],
  ])('%s → one WARN with IP/UA, no audit row', async (reason, accounts, userId) => {
    const h = makeHarness(accounts);

    await expect(h.svc.loginWithGoogle('a.b.c', CTX)).rejects.toBeDefined();

    expect(warn).toHaveBeenCalledWith({
      msg: 'auth: googleLoginRefused',
      event: 'googleLoginRefused',
      reason,
      ipAddress: CTX.ipAddress,
      userAgent: CTX.userAgent,
      userId,
    });
    expect(h.audit.log).not.toHaveBeenCalled();
    // The person's address stays out of the log line.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(IDENTITY.email);
  });
});
