/**
 * Canonical BullMQ queue names. Imported by producers, processors, and
 * `BullModule.registerQueue(...)` calls so the queue identifiers are never
 * stringly-typed at the call site (no-magic-strings rule).
 *
 * Three queues are live, all with in-process workers in the API container:
 *   - `email-send`         — EVERY transactional email (see
 *                            `mail/email-send.job.ts`). Secrets (2FA / reset
 *                            codes, temporary passwords) travel sealed with
 *                            AES-256-GCM, never in plaintext.
 *   - `chat-notify-wyjazd` — Google Chat wyjazd-registration notification.
 *                            Removed 2026-07-28, RESTORED 2026-08-07.
 *   - `push-send`          — Web Push to eksport / weryfikator browsers
 *                            (docs/35 stage 5): a `fanout` job per wyjazd
 *                            event, a `send` job per subscription. Jobs carry
 *                            a subscription id and the rendered text, never
 *                            the subscription keys.
 *
 * Retention of finished jobs: `jobs/job-retention.ts`. Permanent failures are
 * logged; mail and chat also alert (`common/ops-alert`) and mail writes
 * `email_logs`. A failed push is log-only (docs/35 decision 20).
 *
 * See docs/16-jobs-and-integrations.md#background-jobs-cron--bullmq.
 */
export const QUEUE_EMAIL_SEND = 'email-send' as const;
export const QUEUE_CHAT_NOTIFY_WYJAZD = 'chat-notify-wyjazd' as const;
export const QUEUE_PUSH_SEND = 'push-send' as const;
