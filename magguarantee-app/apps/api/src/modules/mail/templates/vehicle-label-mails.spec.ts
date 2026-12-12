// docs/32 / docs/22 §7.2 (2026-11-05; order reversed 2026-11-19 — plate first)
// — the HTML of every mail that names a tractor renders it through the shared
// `formatVehicleLabel`: «WGM1234 · 117», the plate alone without (or with a
// blank) side number, never «bok …» and never «WGM1234 (117)». Carrier mails
// included (D5). Subjects and plain text are pinned in
// `../mail.service.vehicle-label.spec.ts`.
//
// Rendered via `react-dom/server.renderToStaticMarkup` (see
// `verification-digest.spec.ts` for why not `@react-email/render`).

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CarrierDecisionEmail } from './carrier-decision';
import { CarrierSubmittedEmail } from './carrier-submitted';
import { DelegationAnnouncedEmail } from './delegation-announced';
import { DelegationReadyEmail } from './delegation-ready';
import { GuaranteeOpiekunDigestEmail } from './guarantee-opiekun-digest';
import { GuaranteeReminderCarrierEmail } from './guarantee-reminder-carrier';
import { InternalDecisionEmail } from './internal-decision';
import { ApproverConfirmationRequestEmail } from './approver-confirmation-request';
import { ReklamacjaCarrierDecisionEmail } from './reklamacja-carrier-decision';
import { ReklamacjaInternalSubmittedEmail } from './reklamacja-internal-submitted';
import { VehicleRemovalAdminEmail } from './vehicle-removal-admin';
import { VerificationDigestEmail } from './verification-digest';

const LABEL = 'WGM1234 · 117';

function html(el: ReactElement): string {
  return renderToStaticMarkup(el);
}

/** The claim-mail vehicle fields with / without a side number. */
const WITH_SIDE = { vehiclePlate: 'WGM1234', vehicleSideNumber: '117' };
const NO_SIDE = { vehiclePlate: 'WGM1234', vehicleSideNumber: null };

const DECISION = {
  nrZgl: 'GWA/001/05/26',
  decisionLabel: 'ZAAKCEPTOWANO' as const,
  tone: 'success' as const,
  periodFrom: '2026-05-01',
  periodTo: '2026-05-10',
  amount: '120.00',
  deeplink: 'http://localhost:3000/x',
};

const CLAIM_MAILS: ReadonlyArray<
  readonly [string, (v: typeof WITH_SIDE | typeof NO_SIDE) => ReactElement]
> = [
  ['carrier-decision', (v) => CarrierDecisionEmail({ ...DECISION, ...v })],
  [
    'internal-decision',
    (v) => InternalDecisionEmail({ ...DECISION, carrierName: 'TransLogis', ...v }),
  ],
  [
    'carrier-submitted',
    (v) =>
      CarrierSubmittedEmail({
        nrZgl: 'GWA/001/05/26',
        carrierName: 'TransLogis',
        periodFrom: '2026-05-01',
        periodTo: '2026-05-10',
        ...v,
      }),
  ],
  [
    'reklamacja-internal-submitted',
    (v) =>
      ReklamacjaInternalSubmittedEmail({
        nrZgl: 'GWA/001/05/26',
        carrierName: 'TransLogis',
        kwota: '50.00',
        wnioskowana: '120.00',
        wyplacona: '100.00',
        maksimum: '20.00',
        tresc: 'Brak dnia.',
        deeplink: 'http://localhost:3000/x',
        ...v,
      }),
  ],
  [
    'reklamacja-carrier-decision',
    (v) =>
      ReklamacjaCarrierDecisionEmail({
        nrZgl: 'GWA/001/05/26',
        resolution: 'UZNANA',
        kwota: '50.00',
        orderNumber: 'ZL/1',
        deeplink: 'http://localhost:3000/x',
        ...v,
      }),
  ],
  [
    'approver-confirmation-request',
    (v) =>
      ApproverConfirmationRequestEmail({
        nrZgl: 'GWA/001/05/26',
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
        ...v,
      }),
  ],
  [
    'verification-digest',
    (v) =>
      VerificationDigestEmail({
        overdue: [
          {
            nrZgl: 'GWA/001/05/26',
            status: 'NA_WERYFIKACJI',
            carrierName: 'TransLogis',
            workingDaysLeft: -1,
            ...v,
          },
        ],
        dueSoon: [],
        deeplink: 'http://localhost:3000/employee/dashboard',
      }),
  ],
];

describe('claim mails — «Ciągnik» is the plate first, the side number second', () => {
  it.each(CLAIM_MAILS)('%s: «WGM1234 · 117» with a side number', (_name, render) => {
    expect(html(render(WITH_SIDE))).toContain(LABEL);
  });

  it.each(CLAIM_MAILS)('%s: the plate alone without one (no «—» / «bok» placeholder)', (_name, render) => {
    const out = html(render(NO_SIDE));
    expect(out).toContain('WGM1234');
    expect(out).not.toContain('117');
    expect(out).not.toContain('WGM1234 · —');
    expect(out).not.toContain('bok ');
  });
});

describe('delegation mails (carrier) — plate first, side number second', () => {
  it('delegation-announced: preview + «Ciągnik» row', () => {
    const out = html(
      DelegationAnnouncedEmail({
        plateNumber: 'WGM1234',
        sideNumber: '117',
        driverName: 'Jan Kowalski',
        departure: '05.11.2026 08:00 · PL 00-001',
        plannedReturn: '12.11.2026 · PL 00-001',
      }),
    );
    expect(out).toContain(`Wyjazd ${LABEL} — 05.11.2026 08:00`);
    expect(out.split(LABEL).length - 1).toBeGreaterThanOrEqual(2);
  });

  it('delegation-ready: lead sentence + «Ciągnik» row; without a side number the plate alone', () => {
    const props = {
      carrierName: 'TransLogis',
      plateNumber: 'WGM1234',
      departure: '05.11.2026 08:00 · PL 00-001',
      spedOrderNumber: 'SP/2026/77',
    };
    const out = html(DelegationReadyEmail({ ...props, sideNumber: '117' }));
    expect(out).toContain(`<strong>${LABEL}</strong>`);
    expect(out).toContain(`Zlecenie SP/2026/77 — ciągnik ${LABEL}`);

    const plain = html(DelegationReadyEmail(props));
    expect(plain).toContain('<strong>WGM1234</strong>');
    expect(plain).not.toContain('WGM1234 · ');
  });
});

describe('fleet digests — plate first, side number second', () => {
  const row = {
    plateNumber: 'WGM1234',
    sideNumber: '117',
    anchorLabel: '01.11.2026',
    anchorSource: 'zjechal' as const,
    deadlineLabel: '14.11.2026',
    daysLeft: 3,
  };

  it('guarantee-reminder-carrier: the column is «Ciągnik» (was «Nr rej.»), cells use the label', () => {
    const out = html(
      GuaranteeReminderCarrierEmail({
        carrierName: 'TransLogis',
        deadlineWorkingDays: 10,
        rows: [row, { ...row, plateNumber: 'WX11113', sideNumber: null }],
        deeplink: 'http://localhost:3000/carrier/wyjazdy',
      }),
    );
    expect(out).toContain('>Ciągnik</th>');
    expect(out).not.toContain('Nr rej.');
    expect(out).toContain(`>${LABEL}</td>`);
    expect(out).toContain('>WX11113</td>');
  });

  it('guarantee-opiekun-digest rows', () => {
    const out = html(
      GuaranteeOpiekunDigestEmail({
        opiekunName: 'Anna',
        dateLabel: '05.11.2026',
        dueSoon: [{ carrierName: 'TransLogis', rows: [row] }],
        violations: [{ carrierName: 'Speedo', rows: [{ ...row, plateNumber: 'WX11113', sideNumber: null, daysLeft: -2 }] }],
      }),
    );
    expect(out).toContain(`>${LABEL}</span>`);
    expect(out).toContain('>WX11113</span>');
  });

  it('vehicle-removal-admin: «WGM1234 · 117», no longer «WGM1234 (117)»', () => {
    const out = html(
      VehicleRemovalAdminEmail({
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
      }),
    );
    expect(out).toContain(`>${LABEL}</span>`);
    expect(out).not.toContain('(117)');
  });
});
