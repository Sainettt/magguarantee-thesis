import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import {
  ChangePasswordRequest,
  ForgotPasswordRequest,
  ForgotPasswordResponse,
  GoogleLoginRequest,
  GoogleLoginResponse,
  LoginRequest,
  LoginResponse,
  ResendCodeRequest,
  ResendCodeResponse,
  ResendResetCodeRequest,
  ResetPasswordRequest,
  UserDto,
  VerifyCodeRequest,
  VerifyCodeResponse,
  RefreshResponse,
} from '@magguarantee/shared';

import { Audit } from '../../common/audit';
import { toPermissionList } from '../../common/authz/effective-permissions';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { clientIp } from '../../common/utils/client-ip';
import {
  AuthService,
  type AccessOnlyToken,
  type TokenPair,
} from './auth.service';
import type { AuthRequestContext } from './auth-security-log';
import {
  COOKIE_ACCESS,
  COOKIE_REFRESH,
  REFRESH_COOKIE_PATH,
} from './auth.constants';
// Every public route below carries `@AuthRateLimit` — two buckets, IP +
// identifier and an IP-wide ceiling (docs/13-api-design.md#rate-limiting);
// numbers in auth-rate-limit.constants.ts. Regression guard:
// auth.controller.throttle.spec.ts.
import { AUTH_RATE_LIMITS as RL } from './auth-rate-limit.constants';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { AuthRateLimit } from './decorators/auth-rate-limit.decorator';
import { AuthenticatedOnly } from './decorators/authenticated-only.decorator';
import { Public } from './decorators/public.decorator';
import { CurrentUser, type AuthUser } from './decorators/current-user.decorator';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';
import type { RefreshRequestData } from './strategies/jwt-refresh.strategy';
import { LiveTopic, NoLiveTopic } from '../live/live-topic.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ── POST /auth/login ─────────────────────────────────

  @Public()
  @Post('login')
  @NoLiveTopic('password step only issues a 2FA challenge (Redis); nothing a staff screen shows')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.login, 'login')
  async login(
    @Body(new ZodValidationPipe(LoginRequest))
    body: LoginRequest,
    @Req() req: Request,
  ): Promise<LoginResponse> {
    // The context only feeds the refused-attempt log and the lockout audit row;
    // the response stays identical for every failure (anti-enumeration).
    return this.auth.login(body.login, body.password, this.requestContext(req));
  }

  // ── POST /auth/verify-code ───────────────────────────

  @Public()
  @Post('verify-code')
  @NoLiveTopic('sign-in: last-login and lockout counters are not shown on any staff screen')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.verify, 'sessionToken')
  async verify(
    @Body(new ZodValidationPipe(VerifyCodeRequest))
    body: VerifyCodeRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VerifyCodeResponse> {
    const { user, tokens } = await this.auth.verifyCode(
      body.sessionToken,
      body.code,
      this.requestContext(req),
    );
    this.setAuthCookies(res, tokens);
    return { user };
  }

  // ── POST /auth/google ────────────────────────────────

  /**
   * Google sign-in for myfloat employees (docs/24 трек A).
   *
   * Deliberately shaped exactly like `/auth/verify-code`: same cookies, same
   * `{ user }` body, same `@Public()` + throttle treatment. That is what lets
   * the web client reuse its entire post-login path — downstream, the two are
   * the same event.
   *
   * No `@Audit()` here, like every other public auth route — and it must stay
   * that way (`auth.controller.audit.spec.ts`). The interceptor attributes the
   * row to `req.user`; a public route has none, so it falls back to
   * `actor: 'system'`, which `AuditWriter` refuses for a non-`system.` action:
   * every successful sign-in ended in a 500. Its ambient transaction also
   * rolled back the `system.*` refusal rows (deprovision, access denied)
   * whenever the handler then threw a 403. `AuthService` and
   * `DirectoryService` write their rows themselves, on the root client,
   * attributed to the person who signed in.
   */
  @Public()
  @Post('google')
  @LiveTopic('user') // provisions / syncs the account: name, role, lider, «Synchronizacja» on the Użytkownicy list
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.google, 'none')
  async google(
    @Body(new ZodValidationPipe(GoogleLoginRequest))
    body: GoogleLoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GoogleLoginResponse> {
    const { user, tokens } = await this.auth.loginWithGoogle(
      body.idToken,
      this.requestContext(req),
    );
    this.setAuthCookies(res, tokens);
    return { user };
  }

  // ── POST /auth/resend-code ───────────────────────────

  @Public()
  @Post('resend-code')
  @NoLiveTopic('re-sends the 2FA code: Redis + mail queue only')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.resend, 'sessionToken')
  async resend(
    @Body(new ZodValidationPipe(ResendCodeRequest))
    body: ResendCodeRequest,
    @Req() req: Request,
  ): Promise<ResendCodeResponse> {
    return this.auth.resendCode(body.sessionToken, this.requestContext(req));
  }

  // ── POST /auth/forgot-password ───────────────────────

  @Public()
  @Post('forgot-password')
  @NoLiveTopic('reset code in Redis + mail queue, no row changes')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.forgot, 'login')
  async forgotPassword(
    @Body(new ZodValidationPipe(ForgotPasswordRequest))
    body: ForgotPasswordRequest,
  ): Promise<ForgotPasswordResponse> {
    // Anti-enumeration: always 200 with the same shape (known + unknown login).
    return this.auth.forgotPassword(body.login);
  }

  // ── POST /auth/reset-password ────────────────────────

  @Public()
  @Post('reset-password')
  @NoLiveTopic('password hash only — not shown on any screen')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AuthRateLimit(RL.reset, 'sessionToken')
  async resetPassword(
    @Body(new ZodValidationPipe(ResetPasswordRequest))
    body: ResetPasswordRequest,
    @Req() req: Request,
  ): Promise<void> {
    // Does NOT auto-login — the user returns to /login. All refresh tokens for
    // the user are revoked inside the service, which also writes the
    // `resetPassword` audit row (public route — no @Audit, see `google`).
    await this.auth.resetPassword(
      body.sessionToken,
      body.code,
      body.newPassword,
      this.requestContext(req),
    );
  }

  // ── POST /auth/resend-reset-code ─────────────────────

  @Public()
  @Post('resend-reset-code')
  @NoLiveTopic('re-sends the reset code: Redis + mail queue only')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.resendReset, 'sessionToken')
  async resendResetCode(
    @Body(new ZodValidationPipe(ResendResetCodeRequest))
    body: ResendResetCodeRequest,
    @Req() req: Request,
  ): Promise<ResendCodeResponse> {
    return this.auth.resendResetCode(
      body.sessionToken,
      this.requestContext(req),
    );
  }

  // ── POST /auth/change-password (authenticated) ───────

  @Post('change-password')
  @NoLiveTopic('password hash and the forced-change flag — not shown on any staff screen')
  @AuthenticatedOnly(
    'Self-service and the forced change gate (mustChangePassword) — must work for every role.',
  )
  @HttpCode(HttpStatus.OK)
  @Audit({
    action: 'changePassword',
    targetType: 'User',
    targetKey: (req) => (req as { user?: AuthUser }).user?.sub,
    // Response is a fresh UserDto — no secret, but keep the audit row lean.
    omitResultBody: true,
  })
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ChangePasswordRequest))
    body: ChangePasswordRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VerifyCodeResponse> {
    // Callable while mustChangePassword=true — this is the forced-change exit.
    const { user: dto, tokens } = await this.auth.changePassword(
      user.sub,
      body.newPassword,
      this.requestContext(req),
    );
    // Fresh pair carries the cleared claim so the middleware gate lifts.
    this.setAuthCookies(res, tokens);
    return { user: dto };
  }

  // ── POST /auth/refresh ───────────────────────────────

  // `@AuthRateLimit` stays BELOW `@UseGuards(JwtRefreshGuard)`: decorators
  // apply bottom-up, so its guard runs first and a flood of bad tokens is
  // counted before any of them is verified.
  @Public()
  @UseGuards(JwtRefreshGuard)
  @Post('refresh')
  @NoLiveTopic('token rotation — session plumbing')
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit(RL.refresh, 'refreshCookie')
  async refresh(
    @Req() req: Request & { user: RefreshRequestData },
    @Res({ passthrough: true }) res: Response,
  ): Promise<RefreshResponse> {
    const { user, tokens } = await this.auth.refresh(
      req.user.sub,
      req.user.rawToken,
      this.requestContext(req),
    );
    this.setAuthCookies(res, tokens);
    return { user };
  }

  // ── POST /auth/logout ────────────────────────────────

  // No @Audit: the service audits (best-effort, after revoking) so a failed
  // audit write can never keep the session alive or the cookies set.
  @Post('logout')
  @NoLiveTopic('revokes the session — session plumbing')
  @AuthenticatedOnly('Every signed-in user may end their own session.')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const cookies = (req as Request & { cookies?: Record<string, string> })
      .cookies;
    const raw = cookies?.[COOKIE_REFRESH];
    await this.auth.logout(raw, this.requestContext(req));
    this.clearAuthCookies(res);
  }

  // ── GET /auth/me ─────────────────────────────────────

  @Get('me')
  @AuthenticatedOnly('Every signed-in user reads their own session profile.')
  async me(@CurrentUser() user: AuthUser): Promise<UserDto> {
    return {
      id: user.sub,
      login: user.login,
      email: user.email,
      name: user.name,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      // DB-sourced by JwtAccessStrategy (docs/28); absent only on hand-built
      // AuthUser fixtures.
      lider: user.lider ?? false,
      // docs/25 B4 — the set the guards of THIS request use, serialised (not
      // recomputed): whatever PermissionsGuard admitted is what the web sees.
      // B6 overrides are already in it (JwtAccessStrategy).
      permissions: toPermissionList(user.permissions),
      // docs/25 B6 (Q2) — przewoznik only; null without a query otherwise.
      carrierId: await this.auth.ownCarrierId(user.sub, user.role),
      // T3 (2026-11-13) — dyspozytor only (names for the km-board subtitle and
      // the «Zespół» column); `[]` without a query otherwise.
      teams: await this.auth.ownTeams(user.sub, user.role),
    };
  }

  // ── Helpers ──────────────────────────────────────────

  // SameSite=Lax, NOT Strict: notification emails deep-link into the app
  // (approver-confirmation-request, carrier-decision, daily-reminder CTAs — see
  // apps/api/src/modules/mail/templates/). A click from a mail client is a
  // cross-site top-level navigation; Strict would omit BOTH cookies and bounce
  // a live session to /login. Lax keeps CSRF safety: browsers don't attach
  // Lax cookies to cross-site POST or XHR, and every mutating endpoint here
  // is POST/PATCH/DELETE.
  //
  // `tokens` may be an AccessOnlyToken (benign-race heal on /auth/refresh) —
  // then only `mt_access` is set and the refresh cookie is left untouched:
  // the race winner's rotated pair is already in (or on its way to) the jar.
  private setAuthCookies(
    res: Response,
    tokens: TokenPair | AccessOnlyToken,
  ): void {
    const isProd =
      this.config.get('NODE_ENV', { infer: true }) === 'production';
    const accessTtlMs = parseTtlMs(
      this.config.get('JWT_ACCESS_TTL', { infer: true }),
    );

    res.cookie(COOKIE_ACCESS, tokens.accessToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      path: '/',
      maxAge: accessTtlMs,
    });

    if ('refreshToken' in tokens) {
      const refreshTtlMs = parseTtlMs(
        this.config.get('JWT_REFRESH_TTL', { infer: true }),
      );
      res.cookie(COOKIE_REFRESH, tokens.refreshToken, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        path: REFRESH_COOKIE_PATH,
        maxAge: refreshTtlMs,
      });
    }
  }

  private clearAuthCookies(res: Response): void {
    const isProd =
      this.config.get('NODE_ENV', { infer: true }) === 'production';
    res.clearCookie(COOKIE_ACCESS, {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      path: '/',
    });
    res.clearCookie(COOKIE_REFRESH, {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
    });
  }

  private requestContext(req: Request): AuthRequestContext {
    const ua = req.headers['user-agent'];
    return {
      // See common/utils/client-ip.ts for why this must NOT parse
      // X-Forwarded-For by hand.
      //
      // Note this endpoint has an extra hop: /auth/refresh is called
      // server-side by the web container, which forwards the original
      // X-Forwarded-For (apps/web/middleware.ts). The socket peer is then the
      // web container rather than Caddy, and the hop count still works out to
      // TRUST_PROXY_HOPS — but only because `API_URL` points straight at the
      // api container. Route that call through Caddy and a third hop appears,
      // making req.ip resolve to nginx.
      ipAddress: clientIp(req),
      userAgent: typeof ua === 'string' ? ua : undefined,
    };
  }
}

function parseTtlMs(ttl: string): number {
  const match = /^(\d+)\s*(ms|s|m|h|d)?$/.exec(ttl.trim());
  if (!match) return 0;
  const n = Number.parseInt(match[1] ?? '0', 10);
  const unit = match[2] ?? 'ms';
  const factor: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return n * (factor[unit] ?? 1);
}
