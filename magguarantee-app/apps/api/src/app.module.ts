import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';

import { GLOBAL_GUARDS } from './app.guards';
import { throttlerModule } from './common/throttling/throttler-module.options';
import { AlertsModule } from './modules/alerts/alerts.module';
import { AuditModule } from './common/audit/audit.module';
import { OpsAlertModule } from './common/ops-alert/ops-alert.module';
import { buildHttpLoggerOptions } from './common/logging/http-logger.options';
import { AuditWriterModule } from './modules/audit/audit.module';
import { validateEnv } from './config/env.schema';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { DirectoryModule } from './modules/directory/directory.module';
import { CarrierFleetAttachmentsModule } from './modules/carriers/carrier-fleet-attachments.module';
import { CarriersModule } from './modules/carriers/carriers.module';
import { ClaimsModule } from './modules/claims/claims.module';
import { DataFillModeModule } from './modules/data-fill-mode/data-fill-mode.module';
import { DelegationStaleCancelModule } from './modules/delegation-stale-cancel/delegation-stale-cancel.module';
import { DelegationsModule } from './modules/delegations/delegations.module';
import { DiagnosticsModule } from './modules/diagnostics/diagnostics.module';
import { DocumentExpiryAlertModule } from './modules/document-expiry-alert/document-expiry-alert.module';
import { DocumentVerificationModule } from './modules/document-verification/document-verification.module';
import { DriversModule } from './modules/drivers/drivers.module';
import { FleetModule } from './modules/fleet/fleet.module';
import { BugbotModule } from './modules/integrations/bugbot/bugbot.module';
import { GpsModule } from './modules/integrations/gps/gps.module';
import { GpsDevicesModule } from './modules/gps-devices/gps-devices.module';
import { GuaranteeWatchdogModule } from './modules/guarantee-watchdog/guarantee-watchdog.module';
import { ViesModule } from './modules/integrations/vies/vies.module';
import { WhiteListModule } from './modules/integrations/white-list/white-list.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { KmCalcModule } from './modules/km-calc/km-calc.module';
import { KontrolaConfigModule } from './modules/kontrola-config/kontrola-config.module';
import { LimitsModule } from './modules/limits/limits.module';
import { LiveModule } from './modules/live/live.module';
import { LookupsModule } from './modules/lookups/lookups.module';
import { LowKmAlertModule } from './modules/low-km-alert/low-km-alert.module';
import { MailModule } from './modules/mail/mail.module';
import { OpiekunModule } from './modules/opiekun/opiekun.module';
import { PasswordModule } from './modules/password/password.module';
import { PlannerTransfersModule } from './modules/planner-transfers/planner-transfers.module';
import { PrismaModule } from './modules/prisma/prisma.module';
import { PushModule } from './modules/push/push.module';
import { RedisModule } from './modules/redis/redis.module';
import { SettingsModule } from './modules/settings/settings.module';
import { TeamsModule } from './modules/teams/teams.module';
import { TokenCleanupModule } from './modules/token-cleanup/token-cleanup.module';
import { TrailerTypesModule } from './modules/trailer-types/trailer-types.module';
import { TrailersModule } from './modules/trailers/trailers.module';
import { UsersModule } from './modules/users/users.module';
import { VehicleRemovalAlertModule } from './modules/vehicle-removal-alert/vehicle-removal-alert.module';
import { VehiclesModule } from './modules/vehicles/vehicles.module';
import { VerificationSlaModule } from './modules/verification-sla/verification-sla.module';
import { WeeklyReportModule } from './modules/weekly-report/weekly-report.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    // Request serializer (method + path without query string, masked), route
    // template on the completion line, nested secret redaction — PII policy
    // per docs/16-jobs-and-integrations.md#логирование. See the options file.
    LoggerModule.forRoot({
      pinoHttp: buildHttpLoggerOptions(),
    }),
    // Default rate limit (overridable via @Throttle): 300 req/min per user with
    // a session, 100 req/min per IP without one — docs/35 §3.3 п. 25, see
    // UserOrIpThrottlerGuard. NODE_ENV=test cranks both up (throttling.constants.ts).
    // The public auth routes skip it and use AuthRateLimitGuard (two buckets).
    // Storage: our InMemoryThrottlerStorage, one per app instance (docs/35 §6,
    // stage 1b) — see throttler-module.options.ts.
    throttlerModule(),
    // Scheduled jobs (docs/21 §5 — verification-SLA daily digest is the first).
    ScheduleModule.forRoot(),
    // Ops alerts (Google Chat webhook / log-only) — global, injected by crons,
    // BullMQ processors and RedisService. Before them so it resolves first.
    OpsAlertModule,
    // BullMQ root (in-process workers). Global — must be imported before the
    // feature modules that `BullModule.registerQueue(...)` (Mail / Chat).
    // docs/16-jobs-and-integrations.md#структура-bullmq.
    JobsModule,
    PrismaModule,
    RedisModule,
    MailModule,
    AuditModule,
    AuditWriterModule,
    // docs/35 stage 2 — live updates over SSE: the global event bus (crons
    // inject it), the `@LiveTopic` publishing interceptor and
    // `GET /live/stream`. The interceptor publishes on the response `finish`,
    // so its order relative to AuditInterceptor does not matter.
    LiveModule,
    PasswordModule,
    UsersModule,
    // Google SSO — MAGSpace employee directory + the stanowisko → role admin
    // screen. Imported by AuthModule too; listed here so the feature is visible
    // in the app's module inventory alongside every other one.
    DirectoryModule,
    AuthModule,
    CarriersModule,
    VehiclesModule,
    DriversModule,
    TrailerTypesModule,
    TrailersModule,
    TeamsModule,
    LookupsModule,
    KmCalcModule,
    ClaimsModule,
    DelegationsModule,
    // docs/35 stage 5 — Web Push (/push/*, the push-send queue). Imported by
    // DelegationsModule too (the wyjazd hooks); listed here for the inventory.
    PushModule,
    // docs/29 — vehicle planner transfer (request → approval) + planista history.
    PlannerTransfersModule,
    FleetModule,
    OpiekunModule,
    ViesModule,
    WhiteListModule,
    GpsModule,
    // BugBot handoff — signed one-time sign-in URL into the bug/idea intake.
    BugbotModule,
    // Phase 4.5 — admin ops surface (dashboard + audit read + diagnostics).
    LimitsModule,
    DiagnosticsModule,
    // docs/21 — pracownik verification-SLA daily-digest cron.
    VerificationSlaModule,
    // Guarantee Watchdog — wyjazd-reminder cron + compliance board (plan §5).
    GuaranteeWatchdogModule,
    // Phase 5.2 — document-expiry alerts (in-app, admin + opiekun).
    AlertsModule,
    // docs/30 stage 4 — carrier-scoped fleet uploads of the «Dokumenty» tab
    // and the document verification queue (pracownik + admin).
    CarrierFleetAttachmentsModule,
    DocumentVerificationModule,
    // Vehicle-status rework Step B — 29-day «do usunięcia» admin-alert cron.
    VehicleRemovalAlertModule,
    // docs/30 stage 5 — daily document-expiry digests (carrier + opiekun), 07:30.
    DocumentExpiryAlertModule,
    // docs/31 stage 5 — daily «dni poniżej progu» digest to planiści, 13:00.
    LowKmAlertModule,
    // docs/33 stage 4 — daily 06:55 auto-cancel of stale `zgloszony` wyjazdy.
    DelegationStaleCancelModule,
    // docs/31 §4.4 — the Kontrola thresholds (`app_config`). Also imported by
    // the vehicles / low-km-alert / opiekun / settings modules; listed here so
    // the feature is visible at the root (deferred from stage 3).
    KontrolaConfigModule,
    // docs/31 §3 п. 27 — admin «Ustawienia» (`/settings/kontrola`, `/settings/data-fill-mode`).
    SettingsModule,
    // docs/37 — «Tryb uzupełniania danych» (`GET /data-fill-mode`; the switch
    // read by the four create routes). Also imported by the carriers / vehicles
    // / trailers / drivers / settings modules.
    DataFillModeModule,
    // docs/31 §6 — the GPS device registry «Urządzenia GPS» (`/gps-devices`).
    // Also imported by VehiclesModule (device number of the vehicle form).
    GpsDevicesModule,
    // Phase 9 — Monday admin summary cron (GAS analog `sendWeeklyReport`).
    WeeklyReportModule,
    // Nightly refresh-token reaper + email_logs retention prune (03:30).
    TokenCleanupModule,
    HealthModule,
  ],
  // JwtAuthGuard → UserOrIpThrottlerGuard → PermissionsGuard (order of
  // APP_GUARD providers = order of execution). Why this order: app.guards.ts.
  providers: GLOBAL_GUARDS.map((guard) => ({ provide: APP_GUARD, useClass: guard })),
})
export class AppModule {}
