// docs/22 §7.4 — the two docs/33 wyjazd notices: `delegation-auto-cancelled`
// (§4.1, the cron's digest) and `delegation-restored` (§4.2, «Przywróć»).
// Words from docs/14 §22 («Anulowany automatycznie», «Przywrócony — nie
// zostanie anulowany automatycznie»), the tractor via `formatVehicleLabel`
// (docs/22 §7.2), carrier vs internal variant, CTA only with a URL, and the
// plain-text twin.
//
// Rendered with `react-dom/server.renderToStaticMarkup` (see
// `verification-digest.spec.ts` for why not `@react-email/render`).

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { DelegationMailTrip } from './_delegation-trip';
import {
  AUTO_CANCELLED_STATUS,
  autoCancelledBadge,
  autoCancelledLead,
  autoCancelledTitle,
  buildDelegationAutoCancelledText,
  DelegationAutoCancelledEmail,
  delegationAutoCancelledSubject,
  staleDeadlinePhrase,
  type DelegationAutoCancelledProps,
} from './delegation-auto-cancelled';
import {
  buildDelegationRestoredText,
  DelegationRestoredEmail,
  delegationRestoredSubject,
  RESTORED_NO_AUTO_CANCEL,
  RESTORED_STATUS,
  type DelegationRestoredProps,
} from './delegation-restored';

const html = (el: ReactElement): string => renderToStaticMarkup(el);

/** Badge backgrounds (docs/22 §5) as rendered. */
const BG = { danger: '#fcebeb', neutral: '#f1f1ef' } as const;

const TRIP: DelegationMailTrip = {
  plateNumber: 'WGM1234',
  sideNumber: '117',
  departure: '06.11.2026, 08:00 · PL 00-001',
  driverName: 'Jan Kowalski',
  carrierName: 'Trans-Pol Sp. z o.o.',
};
const TRIP_NO_SIDE: DelegationMailTrip = { ...TRIP, plateNumber: 'WX11113', sideNumber: null, driverName: null };

function cancelled(overrides: Partial<DelegationAutoCancelledProps> = {}): DelegationAutoCancelledProps {
  return {
    audience: 'carrier',
    recipientName: 'Trans-Pol',
    graceWorkingDays: 1,
    cancelledOn: '10.11.2026',
    trips: [TRIP],
    listUrl: 'http://localhost:3000/carrier/delegations',
    ...overrides,
  };
}

function restored(overrides: Partial<DelegationRestoredProps> = {}): DelegationRestoredProps {
  return {
    audience: 'carrier',
    recipientName: 'Trans-Pol',
    trip: TRIP,
    cancelledOn: '10.11.2026',
    restoredOn: '11.11.2026',
    plannerName: 'Piotr Planista',
    listUrl: 'http://localhost:3000/carrier/delegations',
    ...overrides,
  };
}

describe('delegation-auto-cancelled — words and counts', () => {
  it('title / badge: singular for one wyjazd, plural with the count otherwise', () => {
    expect(autoCancelledTitle(1)).toBe('Wyjazd anulowany automatycznie');
    expect(autoCancelledTitle(3)).toBe('Wyjazdy anulowane automatycznie');
    expect(autoCancelledBadge(1)).toEqual({ tone: 'danger', label: AUTO_CANCELLED_STATUS });
    expect(autoCancelledBadge(3)).toEqual({ tone: 'danger', label: 'Anulowane automatycznie: 3' });
    expect(AUTO_CANCELLED_STATUS).toBe('Anulowany automatycznie');
  });

  it('subject names the tractor for one wyjazd (formatVehicleLabel), the count for several', () => {
    expect(delegationAutoCancelledSubject({ trips: [TRIP] })).toBe('Wyjazd anulowany automatycznie: WGM1234 · 117');
    expect(delegationAutoCancelledSubject({ trips: [TRIP_NO_SIDE] })).toBe('Wyjazd anulowany automatycznie: WX11113');
    expect(delegationAutoCancelledSubject({ trips: [TRIP, TRIP_NO_SIDE] })).toBe('Wyjazdy anulowane automatycznie: 2');
  });

  it.each([
    [0, 'do końca zgłoszonego dnia wyjazdu'],
    [1, 'do końca następnego dnia roboczego po zgłoszonej dacie wyjazdu'],
    [2, 'do końca 2. dnia roboczego po zgłoszonej dacie wyjazdu'],
  ])('grace %p → «%s»', (grace, phrase) => {
    expect(staleDeadlinePhrase(grace)).toBe(phrase);
  });

  it('the lead explains why, with the run day', () => {
    expect(autoCancelledLead(cancelled())).toBe(
      'Ten wyjazd pozostał w statusie „Zgłoszony” do końca następnego dnia roboczego po zgłoszonej dacie ' +
        'wyjazdu — nie został oznaczony jako załadowany ani jako wyjazd w trasie. Dnia 10.11.2026 system ' +
        'anulował go automatycznie (status „Anulowany automatycznie”).',
    );
    expect(autoCancelledLead(cancelled({ trips: [TRIP, TRIP_NO_SIDE] }))).toContain('Te wyjazdy pozostały');
  });
});

describe('delegation-auto-cancelled — HTML', () => {
  it('carrier: danger badge, one section per tractor, no carrier row, CTA to the trip list, what-to-do note', () => {
    const out = html(DelegationAutoCancelledEmail(cancelled({ trips: [TRIP, TRIP_NO_SIDE] })));
    expect(out).toContain('Wyjazdy anulowane automatycznie');
    expect(out).toContain('Anulowane automatycznie: 2');
    expect(out.toLowerCase()).toContain(BG.danger);
    expect(out).toContain('WGM1234 · 117');
    expect(out).toContain('WX11113');
    expect(out).not.toContain('bok');
    expect(out).toContain('Zgłoszony wyjazd');
    expect(out).toContain('Jan Kowalski');
    expect(out).not.toContain('Trans-Pol Sp. z o.o.');
    expect(out).toContain('href="http://localhost:3000/carrier/delegations"');
    expect(out).toContain('Otwórz wyjazdy');
    expect(out).toContain('zgłoś nowy wyjazd');
    expect(out).toContain('skontaktuj się ze swoim opiekunem');
  });

  it('internal: names the carrier, points at «Przywróć»', () => {
    const out = html(
      DelegationAutoCancelledEmail(
        cancelled({ audience: 'internal', listUrl: 'http://localhost:3000/employee/opieka/delegations' }),
      ),
    );
    expect(out).toContain('Przewoźnik');
    expect(out).toContain('Trans-Pol Sp. z o.o.');
    expect(out).toContain('„Przywróć”');
    expect(out).toContain('href="http://localhost:3000/employee/opieka/delegations"');
  });

  it('no URL → no CTA button', () => {
    const out = html(DelegationAutoCancelledEmail(cancelled({ audience: 'internal', listUrl: null })));
    expect(out).not.toContain('Otwórz wyjazdy');
  });
});

describe('delegation-auto-cancelled — plain text', () => {
  it('lead, tractor blocks, CTA link and note', () => {
    const text = buildDelegationAutoCancelledText(cancelled({ audience: 'internal' }));
    expect(text).toContain('Wyjazd anulowany automatycznie — Anulowany automatycznie');
    expect(text).toContain('WGM1234 · 117:\n  Przewoźnik: Trans-Pol Sp. z o.o.\n  Zgłoszony wyjazd: 06.11.2026, 08:00 · PL 00-001\n  Kierowca: Jan Kowalski');
    expect(text).toContain('Otwórz wyjazdy: http://localhost:3000/carrier/delegations');
    expect(text).toContain('Przywróć');
  });

  it('carrier copy has no carrier row; a trip without a driver has no driver row', () => {
    const text = buildDelegationAutoCancelledText(cancelled({ trips: [TRIP_NO_SIDE] }));
    expect(text).toContain('WX11113:\n  Zgłoszony wyjazd: 06.11.2026, 08:00 · PL 00-001\n');
    expect(text).not.toContain('Przewoźnik:');
    expect(text).not.toContain('Kierowca:');
  });
});

describe('delegation-restored', () => {
  it('subject names the tractor', () => {
    expect(delegationRestoredSubject({ trip: TRIP })).toBe('Wyjazd przywrócony: WGM1234 · 117');
  });

  it('HTML: neutral «Przywrócony» badge, the no-auto-cancel promise, dates kept note, CTA', () => {
    const out = html(DelegationRestoredEmail(restored()));
    expect(out).toContain('Wyjazd przywrócony');
    expect(out).toContain(RESTORED_STATUS);
    expect(out.toLowerCase()).toContain(BG.neutral);
    expect(out).toContain('nie zostanie anulowany automatycznie');
    expect(out).toContain('anulowany automatycznie 10.11.2026, został przywrócony 11.11.2026');
    expect(out).toContain('Data wyjazdu i data zgłoszenia się nie zmieniają');
    expect(out).toContain('href="http://localhost:3000/carrier/delegations"');
    // The carrier copy names neither the carrier nor the planista.
    expect(out).not.toContain('Trans-Pol Sp. z o.o.');
    expect(out).not.toContain('Piotr Planista');
  });

  it('HTML internal: carrier and planista rows', () => {
    const out = html(DelegationRestoredEmail(restored({ audience: 'internal' })));
    expect(out).toContain('Trans-Pol Sp. z o.o.');
    expect(out).toContain('Planista');
    expect(out).toContain('Piotr Planista');
  });

  it('plain text: the promise in words, the block, the link', () => {
    const text = buildDelegationRestoredText(restored({ audience: 'internal', cancelledOn: null }));
    expect(text).toContain('Wyjazd przywrócony — Przywrócony');
    expect(text).toContain('Wyjazd ciągnika WGM1234 · 117, anulowany automatycznie, został przywrócony 11.11.2026');
    expect(text).toContain(RESTORED_NO_AUTO_CANCEL);
    expect(text).toContain('  Planista: Piotr Planista');
    expect(text).toContain('Otwórz wyjazdy: http://localhost:3000/carrier/delegations');
  });

  it('no planista → no planista row', () => {
    const text = buildDelegationRestoredText(restored({ audience: 'internal', plannerName: null }));
    expect(text).not.toContain('Planista:');
  });
});
