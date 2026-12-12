// docs/36 §3.1 p. 13 — import placeholder recipients (`…@myfloat.invalid`)
// are dropped in ONE place, the shared sender (`MailService`): before the
// queue in the three producer paths (single / secret / batch), as a backstop
// in `_dispatch` (direct `sendX`, jobs queued before the filter) and in the
// admin resend. Dropped = no queue job, no provider call, no registry row, no
// throw (no retry, no compensation) and one log line with the masked address.

jest.mock('@react-email/render', () => ({
  render: jest.fn(async () => '<html>rendered</html>'),
}));

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';

import type { Env } from '../../config/env.schema';
import type { EmailSendJobData } from './email-send.job';
import { mailAttemptStorage, type MailAttemptContext } from './mail-attempt-context';
import type { MailJobsRegistry } from './mail-jobs.registry';
import { MailSecretCipher } from './mail-secret-cipher';
import { MailService } from './mail.service';
import type { MailProvider } from './providers/mail-provider.interface';

const PLACEHOLDER = 'brak+pwz1@myfloat.invalid';

function makeHarness(opts: { queue?: boolean; cipher?: boolean } = {}) {
  const providerSend = jest.fn(async () => ({ messageId: '<m-1@gmail>' }));
  const provider = { send: providerSend } as unknown as MailProvider;
  const record = jest.fn(async () => ({}));
  const registry = { record } as unknown as MailJobsRegistry;
  const add = jest.fn(async () => ({ id: '1' }));
  const addBulk = jest.fn(async () => []);
  const queue = { add, addBulk } as unknown as Queue<EmailSendJobData>;
  const cipher = new MailSecretCipher({
    get: () => 'z'.repeat(48),
  } as unknown as ConfigService<Env, true>);
  const seal = jest.spyOn(cipher, 'seal');
  const service = new MailService(
    provider,
    registry,
    opts.queue === false ? undefined : queue,
    undefined,
    opts.cipher === false ? undefined : cipher,
  );
  return { service, providerSend, record, add, addBulk, seal };
}

/** Captures the info / warn lines of the MailService logger. */
function spyLogs() {
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const dropped = (spy: jest.SpyInstance) =>
    spy.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((l) => l.msg === 'mail to a placeholder address dropped');
  return { log, warn, dropped };
}

afterEach(() => {
  jest.restoreAllMocks();
});

const removalProps = { adminName: 'A', dateLabel: '18.11.2026', thresholdDays: 29, rows: [] };
const restoredProps = {
  vehicleLabel: 'WX12345 · 117',
  carrierName: 'Pwz',
  departureLabel: '18.11.2026 08:00',
  restoredByName: 'Admin',
  deeplink: 'http://localhost:3000/carrier/delegations',
} as unknown as Parameters<MailService['enqueueDelegationRestored']>[1];

describe('MailService — placeholder recipients: single job (`_enqueueOr`)', () => {
  it('a placeholder is dropped before the queue — no job, one info line, address masked', async () => {
    const logs = spyLogs();
    const h = makeHarness();

    await expect(
      h.service.enqueueVehicleRemovalAdmin(PLACEHOLDER, removalProps),
    ).resolves.toBeUndefined();

    expect(h.add).not.toHaveBeenCalled();
    expect(h.providerSend).not.toHaveBeenCalled();
    expect(logs.dropped(logs.log)).toEqual([
      {
        msg: 'mail to a placeholder address dropped',
        template: 'vehicle-removal-admin',
        toMasked: 'br***@myfloat.invalid',
        stage: 'enqueue',
      },
    ]);
    expect(JSON.stringify(logs.log.mock.calls)).not.toContain(PLACEHOLDER);
  });

  it('case and surrounding spaces do not matter', async () => {
    spyLogs();
    const h = makeHarness();

    await h.service.enqueueDelegationRestored(' Brak+PWZ1@myfloat.Invalid ', restoredProps);

    expect(h.add).not.toHaveBeenCalled();
  });

  it('without a queue the sync fallback is not run either', async () => {
    spyLogs();
    const h = makeHarness({ queue: false });

    await h.service.enqueueVehicleRemovalAdmin(PLACEHOLDER, removalProps);

    expect(h.providerSend).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it('a real address is queued as before (a near-miss domain is NOT a placeholder)', async () => {
    const h = makeHarness();

    await h.service.enqueueVehicleRemovalAdmin('brak+pwz1@myfloat.invalid.pl', removalProps);
    await h.service.enqueueVehicleRemovalAdmin('admin@example.com', removalProps);

    expect(h.add).toHaveBeenCalledTimes(2);
  });
});

describe('MailService — placeholder recipients: secret job (`_enqueueSecretOr`)', () => {
  it.each([
    ['enqueue2faCode', (s: MailService) => s.enqueue2faCode(PLACEHOLDER, '482913')],
    ['enqueuePasswordReset', (s: MailService) => s.enqueuePasswordReset(PLACEHOLDER, '771204', 10)],
    [
      'enqueueAccountCreated',
      (s: MailService) =>
        s.enqueueAccountCreated(PLACEHOLDER, {
          name: 'Pwz',
          loginName: 'pwz1',
          temporaryPassword: 'Tmp#Pass-9912',
          loginUrl: 'https://app/login',
        }),
    ],
  ] as const)('%s: dropped before anything is sealed or queued', async (_label, call) => {
    const logs = spyLogs();
    const h = makeHarness();

    await expect(call(h.service)).resolves.toBeUndefined();

    expect(h.seal).not.toHaveBeenCalled();
    expect(h.add).not.toHaveBeenCalled();
    expect(h.providerSend).not.toHaveBeenCalled();
    expect(logs.dropped(logs.log)).toHaveLength(1);
    // The secret never reaches a log line.
    expect(JSON.stringify(logs.log.mock.calls)).not.toMatch(/482913|771204|Tmp#Pass/);
  });

  it('without a queue / cipher (sync path) the secret mail is not sent either', async () => {
    spyLogs();
    const h = makeHarness({ cipher: false });

    await h.service.enqueue2faCode(PLACEHOLDER, '482913');

    expect(h.providerSend).not.toHaveBeenCalled();
  });
});

describe('MailService — placeholder recipients: batch (`_enqueueBatchOr`)', () => {
  const compensation = { kind: 'k', payload: { x: 1 } };

  it('partial: only the real recipients are queued and the batch size counts only them', async () => {
    const logs = spyLogs();
    const h = makeHarness();

    const n = await h.service.enqueueVehicleRemovalAdminBatch(
      [
        { email: 'a1@example.com', props: removalProps },
        { email: PLACEHOLDER, props: removalProps },
        { email: 'a2@example.com', props: removalProps },
      ],
      { compensation },
    );

    expect(n).toBe(2);
    const jobs = h.addBulk.mock.calls[0]?.[0 as never] as unknown as { data: EmailSendJobData }[];
    expect(jobs.map((j) => j.data.email)).toEqual(['a1@example.com', 'a2@example.com']);
    // The compensation waits for exactly the mails that go out.
    for (const j of jobs) {
      expect(j.data.meta?.compensation?.batch).toEqual({ id: expect.any(String), size: 2 });
    }
    expect(logs.dropped(logs.log)).toHaveLength(1);
  });

  it('document-expiry: the opiekun digest goes, the placeholder carrier digest is dropped', async () => {
    spyLogs();
    const h = makeHarness();

    const n = await h.service.enqueueDocumentExpiryBatch(
      [
        {
          template: 'document-expiry-opiekun-digest',
          email: 'anna@example.com',
          props: { opiekunName: 'Anna', carriers: [], alertsUrl: 'http://x/alerts' },
        },
        {
          template: 'document-expiry-carrier-digest',
          email: PLACEHOLDER,
          props: { carrierName: 'Pwz', documents: [], documentsUrl: null },
        },
      ],
      { compensation },
    );

    expect(n).toBe(1);
    const jobs = h.addBulk.mock.calls[0]?.[0 as never] as unknown as { data: EmailSendJobData }[];
    expect(jobs.map((j) => j.data.template)).toEqual(['document-expiry-opiekun-digest']);
    expect(jobs[0]?.data.meta?.compensation?.batch?.size).toBe(1);
  });

  it('all filtered: `0` with NO throw and no queue call — not a failure', async () => {
    spyLogs();
    const h = makeHarness();

    await expect(
      h.service.enqueueVehicleRemovalAdminBatch(
        [{ email: PLACEHOLDER, props: removalProps }],
        { compensation },
      ),
    ).resolves.toBe(0);
    expect(h.addBulk).not.toHaveBeenCalled();
  });

  it('all filtered in the sync fallback: `0`, no throw (an empty sync batch would throw)', async () => {
    spyLogs();
    const h = makeHarness({ queue: false });

    await expect(
      h.service.enqueueVehicleRemovalAdminBatch([{ email: PLACEHOLDER, props: removalProps }]),
    ).resolves.toBe(0);
    expect(h.providerSend).not.toHaveBeenCalled();
  });

  it('partial in the sync fallback: only the real copy is sent', async () => {
    spyLogs();
    const h = makeHarness({ queue: false });

    await expect(
      h.service.enqueueVehicleRemovalAdminBatch([
        { email: PLACEHOLDER, props: removalProps },
        { email: 'a1@example.com', props: removalProps },
      ]),
    ).resolves.toBe(1);
    expect(h.providerSend).toHaveBeenCalledTimes(1);
    expect((h.providerSend.mock.calls[0]?.[0 as never] as unknown as { to: string }).to).toBe(
      'a1@example.com',
    );
  });
});

describe('MailService — placeholder recipients: backstops', () => {
  function attemptCtx(): MailAttemptContext {
    return { jobId: '91', attempt: 1, maxAttempts: 5, subject: null, providerMessageId: null };
  }

  it('`_dispatch`: a direct send to a placeholder is skipped — no provider call, no registry row, a warn', async () => {
    const logs = spyLogs();
    const h = makeHarness({ queue: false });

    await expect(
      h.service.sendVehicleRemovalAdmin(PLACEHOLDER, removalProps),
    ).resolves.toBeUndefined();

    expect(h.providerSend).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(logs.dropped(logs.warn)).toEqual([
      expect.objectContaining({ stage: 'dispatch', toMasked: 'br***@myfloat.invalid' }),
    ]);
  });

  it('`_dispatch` inside a job queued before the filter: resolves (no retry), nothing sent', async () => {
    spyLogs();
    const h = makeHarness();
    const attempt = attemptCtx();

    await expect(
      mailAttemptStorage.run(attempt, () => h.service.send2faCode(PLACEHOLDER, '482913')),
    ).resolves.toBeUndefined();

    expect(h.providerSend).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(attempt.providerMessageId).toBeNull();
  });

  it('`resendBarePayload` (bypasses `_dispatch`): skipped, no registry row, no throw', async () => {
    const logs = spyLogs();
    const h = makeHarness();

    await expect(
      h.service.resendBarePayload({ to: PLACEHOLDER, subject: 'S', template: 'carrier-decision' }),
    ).resolves.toBeUndefined();

    expect(h.providerSend).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(logs.dropped(logs.warn)).toEqual([
      expect.objectContaining({ stage: 'resend', template: 'carrier-decision' }),
    ]);
  });

  it('`resendBarePayload` to a real address still sends', async () => {
    const h = makeHarness();

    await h.service.resendBarePayload({ to: 'jan@firma.pl', subject: 'S', template: null });

    expect(h.providerSend).toHaveBeenCalledTimes(1);
  });
});
