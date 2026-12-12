import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import { QUEUE_PUSH_SEND } from '../jobs/queue-names';
import { PushConfig } from './push.config';
import { PUSH_TRANSPORT } from './push.constants';
import { PushController } from './push.controller';
import { PushNotifierService } from './push-notifier.service';
import { PushProcessor } from './push.processor';
import { PushRepository } from './push.repository';
import { PushService } from './push.service';
import { WebPushTransport } from './web-push.transport';

/**
 * Web Push (docs/35 stage 5; docs/13 «Web Push», docs/16 «Web Push») —
 * modelled on `integrations/chat/`.
 *
 * - `/push/*` routes (`PushController` → `PushService`);
 * - the `push-send` queue: producer `PushNotifierService` (exported — the
 *   wyjazd hooks in `DelegationsService`), in-process worker `PushProcessor`;
 * - `PUSH_TRANSPORT` → `WebPushTransport`, the only code that calls push
 *   services. Specs override the token with `testing/fake-push-transport.ts`.
 *
 * Imports nothing from the delegations feature: `DelegationsModule` imports
 * THIS module, so the reverse would be a cycle — the fan-out reads the wyjazd
 * through its own `PushRepository`. `PrismaService`, `ConfigService`,
 * `OpsAlertService` and the BullMQ root are global.
 */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_PUSH_SEND })],
  controllers: [PushController],
  providers: [
    PushConfig,
    PushRepository,
    PushNotifierService,
    PushService,
    PushProcessor,
    { provide: PUSH_TRANSPORT, useClass: WebPushTransport },
  ],
  exports: [PushNotifierService],
})
export class PushModule {}
