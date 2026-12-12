import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema';
import type { VapidKeys } from './web-push.transport';

/**
 * Web Push config (docs/35 decision 21, docs/16 «Web Push»).
 *
 * `WEB_PUSH_VAPID_PUBLIC_KEY` + `WEB_PUSH_VAPID_PRIVATE_KEY` +
 * `WEB_PUSH_SUBJECT` — all or none, formats and the pair checked by
 * `env.schema.ts` at boot. None set → push is off: `GET /push/config` says so,
 * the subscribe / test routes answer 404, the `push-send` worker and the
 * producer no-op. That is the dev / test default (`auth.e2e-spec` boots
 * `AppModule` against real Redis without VAPID).
 *
 * Read when the provider is built (boot), never at import time.
 */
@Injectable()
export class PushConfig {
  private readonly logger = new Logger(PushConfig.name);
  /** The keys, or `null` when push is off. */
  readonly vapid: Readonly<VapidKeys> | null;

  constructor(config: ConfigService<Env, true>) {
    const publicKey = config.get('WEB_PUSH_VAPID_PUBLIC_KEY', { infer: true });
    const privateKey = config.get('WEB_PUSH_VAPID_PRIVATE_KEY', { infer: true });
    const subject = config.get('WEB_PUSH_SUBJECT', { infer: true });
    // env.schema.ts enforces all-or-none; this is the "none" branch.
    this.vapid =
      publicKey && privateKey && subject ? Object.freeze({ publicKey, privateKey, subject }) : null;
    if (!this.vapid) {
      this.logger.log({ msg: 'Web Push is not configured — push routes answer 404, the push-send queue no-ops' });
    }
  }

  /** True iff the VAPID keys are set. */
  get enabled(): boolean {
    return this.vapid !== null;
  }
}
