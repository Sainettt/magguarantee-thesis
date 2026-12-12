// docs/33 §4.3 / docs/22 (stage 3a, 2026-11-06) — a vehicle whose declared
// wyjazd is planned AFTER the watchdog deadline does not stop the counter, so
// it still gets the D-3 / D-1 reminder and the violation. Both watchdog mails
// (#17 carrier reminder, #18 opiekun digest) name it with one extra line,
// «Zgłoszony wyjazd DD.MM — po terminie», in HTML and plain text alike. A job
// queued before `lateDelegationLabel` existed has no such prop — no line.
//
// HTML via `react-dom/server.renderToStaticMarkup` (see
// `templates/verification-digest.spec.ts`); plain text and subjects via
// `MailService` with the react-email renderer stubbed.

jest.mock('@react-email/render', () => ({
  render: jest.fn(async () => '<html>rendered</html>'),
}));

import { renderToStaticMarkup } from 'react-dom/server';

import type { MailJobsRegistry } from './mail-jobs.registry';
import { MailService } from './mail.service';
import type { MailProvider } from './providers/mail-provider.interface';
import { lateDelegationLine } from './templates/_guarantee-late-delegation';
import { GuaranteeOpiekunDigestEmail } from './templates/guarantee-opiekun-digest';
import { GuaranteeReminderCarrierEmail } from './templates/guarantee-reminder-carrier';

const LINE = 'Zgłoszony wyjazd 23.11 — po terminie';

const row = {
  plateNumber: 'WGM1234',
  sideNumber: '117',
  anchorLabel: '05.11.2026',
  anchorSource: 'zjechal' as const,
  deadlineLabel: '20.11.2026',
  daysLeft: 3,
};
const lateRow = { ...row, plateNumber: 'WX11113', sideNumber: null, lateDelegationLabel: '23.11' };

function makeMail() {
  const providerSend = jest.fn(async () => ({ messageId: '<m-1@gmail>' }));
  const provider = { send: providerSend } as unknown as MailProvider;
  const registry = { record: jest.fn(async () => ({})) } as unknown as MailJobsRegistry;
  const service = new MailService(provider, registry);
  const text = (): string =>
    (providerSend.mock.calls[0] as unknown as [{ text: string }])[0].text;
  return { service, text };
}

describe('lateDelegationLine', () => {
  it('is the exact docs/14 §22.7 copy', () => {
    expect(lateDelegationLine('23.11')).toBe(LINE);
  });
});

describe('guarantee-reminder-carrier (#17)', () => {
  const props = {
    carrierName: 'TransLogis',
    deadlineWorkingDays: 10,
    rows: [row, lateRow],
    deeplink: 'http://localhost:3000/carrier/porozumienie',
  };

  it('HTML: the line sits under the late tractor only; the plain row is unchanged', () => {
    const out = renderToStaticMarkup(GuaranteeReminderCarrierEmail(props));
    expect(out).toContain('>WGM1234 · 117</td>');
    expect(out).toContain(`WX11113<br/><span style="font-weight:normal;font-size:13px;color:#8A5A16">${LINE}</span></td>`);
    expect(out.split(LINE)).toHaveLength(2);
    expect(out).toContain('href="http://localhost:3000/carrier/porozumienie"');
  });

  it('plain text: the line follows the late row; the CTA line carries the deeplink', async () => {
    const h = makeMail();
    await h.service.sendGuaranteeReminderCarrier('c@firma.pl', props);
    expect(h.text()).toContain(
      '  - WX11113 — 05.11.2026 (zjazd) → termin 20.11.2026 · pozostało 3 dni roboczych\n' +
        `    ${LINE}\n`,
    );
    expect(h.text().split(LINE)).toHaveLength(2);
    expect(h.text()).toContain('Zgłoś wyjazd: http://localhost:3000/carrier/porozumienie');
  });

  it('an old job without the field (or null) renders no line', async () => {
    const legacy = { ...props, rows: [row, { ...row, plateNumber: 'WX11113', lateDelegationLabel: null }] };
    expect(renderToStaticMarkup(GuaranteeReminderCarrierEmail(legacy))).not.toContain('po terminie');
    const h = makeMail();
    await h.service.sendGuaranteeReminderCarrier('c@firma.pl', legacy);
    expect(h.text()).not.toContain('Zgłoszony wyjazd');
  });
});

describe('guarantee-opiekun-digest (#18)', () => {
  const props = {
    opiekunName: 'Anna',
    dateLabel: '17.11.2026',
    dueSoon: [{ carrierName: 'TransLogis', rows: [row, lateRow] }],
    violations: [{ carrierName: 'Speedo', rows: [{ ...lateRow, plateNumber: 'WX22224', daysLeft: -1 }] }],
  };

  it('HTML: the line in both sections, under the late rows only', () => {
    const out = renderToStaticMarkup(GuaranteeOpiekunDigestEmail(props));
    expect(out.split(LINE)).toHaveLength(3);
    expect(out).toContain(`<br/><span style="color:#8A5A16;font-size:13px">${LINE}</span></p>`);
  });

  it('plain text: the line follows each late row', async () => {
    const h = makeMail();
    await h.service.sendGuaranteeOpiekunDigest('o@example.com', props);
    expect(h.text()).toContain(
      '    - WX11113 — 05.11.2026 → termin 20.11.2026 (3 dni roboczych)\n' + `      ${LINE}\n`,
    );
    expect(h.text()).toContain(
      '    - WX22224 — 05.11.2026 → termin 20.11.2026 (po terminie)\n' + `      ${LINE}`,
    );
    expect(h.text()).not.toContain(`WGM1234 · 117 — 05.11.2026 → termin 20.11.2026 (3 dni roboczych)\n      ${LINE}`);
  });
});
