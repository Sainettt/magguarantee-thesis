// docs/32 / docs/22 §7.2 (2026-11-05; order reversed 2026-11-19 — plate first)
// — every mention of a tractor in a mail (subject, HTML, plain text) is the
// shared `formatVehicleLabel`: «WGM1234 · 117», the plate alone without (or
// with a blank) side number. The carrier mails carry it too (D5). This spec pins the SUBJECTS and the PLAIN-TEXT parts
// built by `MailService`; the HTML is pinned in
// `templates/vehicle-label-mails.spec.ts`.
//
// A job queued before `vehicleSideNumber` / `sideNumber` existed has no such
// prop — it must still render (plate only).

jest.mock('@react-email/render', () => ({
  render: jest.fn(async () => '<html>rendered</html>'),
}));

import type { MailJobsRegistry } from './mail-jobs.registry';
import { MailService } from './mail.service';
import type { MailProvider } from './providers/mail-provider.interface';

interface SentMail {
  to: string;
  subject: string;
  text: string;
}

function makeHarness() {
  const providerSend = jest.fn(async () => ({ messageId: '<m-1@gmail>' }));
  const provider = { send: providerSend } as unknown as MailProvider;
  const registry = { record: jest.fn(async () => ({})) } as unknown as MailJobsRegistry;
  const service = new MailService(provider, registry);
  const sent = (): SentMail =>
    (providerSend.mock.calls[0] as unknown as [SentMail])[0];
  return { service, sent };
}

const LABEL = 'WGM1234 · 117';

const CLAIM = {
  nrZgl: 'GWA/001/05/26',
  vehiclePlate: 'WGM1234',
  vehicleSideNumber: '117',
};

describe('MailService — delegation mails name the tractor «plate · side» (subject + text)', () => {
  const announced = {
    plateNumber: 'WGM1234',
    sideNumber: '117',
    driverName: 'Jan Kowalski',
    departure: '05.11.2026 08:00 · PL 00-001',
    plannedReturn: '12.11.2026 · PL 00-001',
  };

  it('delegation-announced: subject + «Ciągnik» line', async () => {
    const h = makeHarness();
    await h.service.sendDelegationAnnounced('c@firma.pl', announced);
    expect(h.sent().subject).toBe(`Nowy wyjazd: ${LABEL}`);
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('delegation-announced without a side number (or an old job without the prop): the plate alone', async () => {
    const h = makeHarness();
    const { sideNumber: _omit, ...legacy } = announced;
    await h.service.sendDelegationAnnounced('c@firma.pl', legacy);
    expect(h.sent().subject).toBe('Nowy wyjazd: WGM1234');
    expect(h.sent().text).toContain('Ciągnik: WGM1234\n');

    const blank = makeHarness();
    await blank.service.sendDelegationAnnounced('c@firma.pl', { ...announced, sideNumber: '  ' });
    expect(blank.sent().subject).toBe('Nowy wyjazd: WGM1234');
  });

  it('delegation-ready: subject + lead sentence', async () => {
    const h = makeHarness();
    await h.service.sendDelegationReady('c@firma.pl', {
      carrierName: 'TransLogis',
      plateNumber: 'WGM1234',
      sideNumber: '117',
      departure: '05.11.2026 08:00 · PL 00-001',
      spedOrderNumber: 'SP/2026/77',
    });
    expect(h.sent().subject).toBe(`Zlecenie SP/2026/77 — ciągnik ${LABEL}`);
    expect(h.sent().text).toContain(`Znaleźliśmy ładunek dla ciągnika ${LABEL} i wystawiliśmy`);
  });
});

describe('MailService — claim mails name the tractor «plate · side» in the plain text', () => {
  const decision = {
    ...CLAIM,
    decisionLabel: 'ZAAKCEPTOWANO' as const,
    tone: 'success' as const,
    periodFrom: '2026-05-01',
    periodTo: '2026-05-10',
    amount: '120.00',
    deeplink: 'http://localhost:3000/x',
  };

  it('carrier-decision', async () => {
    const h = makeHarness();
    await h.service.sendCarrierDecision('c@firma.pl', decision);
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('internal-decision', async () => {
    const h = makeHarness();
    await h.service.sendInternalDecision('p@example.com', { ...decision, carrierName: 'TransLogis' });
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('carrier-submitted', async () => {
    const h = makeHarness();
    await h.service.sendClaimSubmitted('c@firma.pl', {
      ...CLAIM,
      carrierName: 'TransLogis',
      periodFrom: '2026-05-01',
      periodTo: '2026-05-10',
    });
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('reklamacja-internal-submitted', async () => {
    const h = makeHarness();
    await h.service.sendReklamacjaInternalSubmitted('p@example.com', {
      ...CLAIM,
      carrierName: 'TransLogis',
      kwota: '50.00',
      wnioskowana: '120.00',
      wyplacona: '100.00',
      maksimum: '20.00',
      tresc: '',
      deeplink: 'http://localhost:3000/x',
    });
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('reklamacja-carrier-decision', async () => {
    const h = makeHarness();
    await h.service.sendReklamacjaCarrierDecision('c@firma.pl', {
      ...CLAIM,
      resolution: 'ODRZUCONA',
      kwota: '50.00',
      deeplink: 'http://localhost:3000/x',
    });
    expect(h.sent().text).toContain(`Ciągnik: ${LABEL}`);
  });

  it('approver-confirmation-request', async () => {
    const h = makeHarness();
    await h.service.sendApproverConfirmationRequest('m@example.com', {
      ...CLAIM,
      carrierName: 'TransLogis',
      doplata: '900.00',
      prog: '800.00',
      dniWTrasie: '10.00',
      godzinyFrom: '08:00',
      godzinyTo: '16:00',
      odjazdPlan: null,
      odjazdFakt: null,
      zjazdPlan: null,
      zjazdFakt: null,
      deeplink: 'http://localhost:3000/x',
    });
    expect(h.sent().text).toContain(`Ciągnik:       ${LABEL}`);
  });

  it('a claim mail queued before the field existed (no vehicleSideNumber): the plate alone', async () => {
    const h = makeHarness();
    const { vehicleSideNumber: _omit, ...legacy } = decision;
    await h.service.sendCarrierDecision('c@firma.pl', legacy);
    expect(h.sent().text).toContain('Ciągnik: WGM1234\n');
  });

  it('verification-digest rows', async () => {
    const h = makeHarness();
    await h.service.sendVerificationDigest('p@example.com', {
      overdue: [
        {
          nrZgl: 'GWA/001/05/26',
          status: 'NA_WERYFIKACJI',
          carrierName: 'TransLogis',
          vehiclePlate: 'WGM1234',
          vehicleSideNumber: '117',
          workingDaysLeft: -1,
        },
      ],
      dueSoon: [
        {
          nrZgl: 'GWA/002/05/26',
          status: 'NA_WERYFIKACJI',
          carrierName: 'Speedo',
          vehiclePlate: 'WX11113',
          vehicleSideNumber: null,
          workingDaysLeft: 2,
        },
      ],
      deeplink: 'http://localhost:3000/employee/dashboard',
    });
    expect(h.sent().text).toContain(`  - GWA/001/05/26 — TransLogis · ${LABEL} · po terminie`);
    expect(h.sent().text).toContain('  - GWA/002/05/26 — Speedo · WX11113 · 2 dni robocze');
  });
});

describe('MailService — fleet digests name the tractor «plate · side» in the plain text', () => {
  const row = {
    plateNumber: 'WGM1234',
    sideNumber: '117',
    anchorLabel: '01.11.2026',
    anchorSource: 'zjechal' as const,
    deadlineLabel: '14.11.2026',
    daysLeft: 3,
  };

  it('guarantee-reminder-carrier', async () => {
    const h = makeHarness();
    await h.service.sendGuaranteeReminderCarrier('c@firma.pl', {
      carrierName: 'TransLogis',
      deadlineWorkingDays: 10,
      rows: [row, { ...row, plateNumber: 'WX11113', sideNumber: null }],
      deeplink: 'http://localhost:3000/carrier/wyjazdy',
    });
    expect(h.sent().text).toContain(`  - ${LABEL} — 01.11.2026 (zjazd)`);
    expect(h.sent().text).toContain('  - WX11113 — 01.11.2026 (zjazd)');
  });

  it('guarantee-opiekun-digest', async () => {
    const h = makeHarness();
    await h.service.sendGuaranteeOpiekunDigest('o@example.com', {
      opiekunName: 'Anna',
      dateLabel: '05.11.2026',
      dueSoon: [{ carrierName: 'TransLogis', rows: [row] }],
      violations: [],
    });
    expect(h.sent().text).toContain(`    - ${LABEL} — 01.11.2026 → termin 14.11.2026`);
  });

  it('vehicle-removal-admin: «WGM1234 · 117», no longer «WGM1234 (117)»', async () => {
    const h = makeHarness();
    await h.service.sendVehicleRemovalAdmin('a@example.com', {
      adminName: 'Admin',
      dateLabel: '05.11.2026',
      thresholdDays: 29,
      rows: [
        {
          plateNumber: 'WGM1234',
          sideNumber: '117',
          carrierName: 'TransLogis',
          daysSinceReturn: 31,
          anchorLabel: '05.10.2026',
        },
      ],
    });
    expect(h.sent().text).toContain(`  - ${LABEL} — TransLogis · od 05.10.2026`);
    expect(h.sent().text).not.toContain('(117)');
  });
});
