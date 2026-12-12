// docs/22-email-design.md §7 row `low-km-planista-digest` — the daily «dni
// poniżej progu» digest to a planista (docs/31 §5.4): the counter badge, one
// section per vehicle (`formatVehicleLabel` heading «WGM1234 · 7» — docs/32,
// przewoźnik, day rows with the weekday),
// the CTA to the planista km board, the rule Note with the configured
// threshold, Polish plural of «dzień», plain-text twin.
//
// Rendered with `react-dom/server.renderToStaticMarkup` (same as the other
// template specs — `@react-email/render`'s async import does not resolve under
// ts-jest CommonJS).

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  buildLowKmPlanistaText,
  LOW_KM_OVERLINE,
  LOW_KM_PLANISTA_CTA,
  LOW_KM_TITLE,
  lowKmDayCount,
  lowKmDayLabel,
  lowKmDaysLabel,
  lowKmPlanistaBadge,
  LowKmPlanistaDigestEmail,
  lowKmPlanistaNote,
  lowKmPlanistaSubject,
  type LowKmPlanistaDigestProps,
} from './low-km-planista-digest';

const BOARD_URL = 'http://localhost:3000/planista/moje-pojazdy';

/** Badge background of each tone (docs/22 §5) — lower-cased as rendered. */
const BG = { danger: '#fcebeb', warning: '#fdf0e4' } as const;

function props(overrides: Partial<LowKmPlanistaDigestProps> = {}): LowKmPlanistaDigestProps {
  return {
    planistaName: 'Jan Nowak',
    thresholdKm: 500,
    vehicles: [
      {
        plateNumber: 'WGM1234',
        sideNumber: '7',
        carrierName: 'Trans-Pol Sp. z o.o.',
        days: [
          { date: '2026-11-02', km: 312 },
          { date: '2026-11-04', km: 0 },
        ],
      },
      {
        plateNumber: 'WX11113',
        sideNumber: null,
        carrierName: 'Speedo Transport',
        days: [{ date: '2026-10-31', km: 120 }],
      },
    ],
    boardUrl: BOARD_URL,
    ...overrides,
  };
}

/** `n` one-day vehicles. */
function propsWithDays(n: number): LowKmPlanistaDigestProps {
  return props({
    vehicles: Array.from({ length: n }, (_, i) => ({
      plateNumber: `WGM${1000 + i}`,
      sideNumber: null,
      carrierName: 'Trans-Pol',
      days: [{ date: '2026-11-03', km: 100 }],
    })),
  });
}

const html = (el: ReactElement): string => renderToStaticMarkup(el);

describe('lowKmDaysLabel — Polish plural of «dzień»', () => {
  it.each([
    [1, '1 dzień'],
    [2, '2 dni'],
    [4, '4 dni'],
    [5, '5 dni'],
    [12, '12 dni'],
    [21, '21 dni'],
    [22, '22 dni'],
  ] as const)('%i → «%s»', (n, label) => {
    expect(lowKmDaysLabel(n)).toBe(label);
  });
});

describe('subject and badge', () => {
  it('subject «Dni poniżej progu: {n} dni do wyjaśnienia», singular for one day', () => {
    expect(lowKmPlanistaSubject(props())).toBe('Dni poniżej progu: 3 dni do wyjaśnienia');
    expect(lowKmPlanistaSubject(propsWithDays(1))).toBe('Dni poniżej progu: 1 dzień do wyjaśnienia');
    expect(lowKmPlanistaSubject(propsWithDays(5))).toBe('Dni poniżej progu: 5 dni do wyjaśnienia');
    expect(lowKmPlanistaSubject(propsWithDays(22))).toBe('Dni poniżej progu: 22 dni do wyjaśnienia');
  });

  it('badge is the counter «{n} dni poniżej progu», warning tone', () => {
    expect(lowKmPlanistaBadge(props())).toEqual({ tone: 'warning', label: '3 dni poniżej progu' });
    expect(lowKmPlanistaBadge(propsWithDays(1))).toEqual({ tone: 'warning', label: '1 dzień poniżej progu' });
    expect(lowKmDayCount(props())).toBe(3);
  });
});

describe('row and heading formats', () => {
  it.each([
    ['2026-11-02', '02.11.2026 (Pn)'],
    ['2026-11-03', '03.11.2026 (Wt)'],
    ['2026-11-04', '04.11.2026 (Śr)'],
    ['2026-11-05', '05.11.2026 (Cz)'],
    ['2026-11-06', '06.11.2026 (Pt)'],
    ['2026-10-31', '31.10.2026 (Sb)'],
    ['2026-11-01', '01.11.2026 (Nd)'],
  ] as const)('lowKmDayLabel(%s) = «%s»', (iso, label) => {
    expect(lowKmDayLabel(iso)).toBe(label);
  });

  it('heading = formatVehicleLabel: «{plate} · {side}», the plate alone without (or with a blank) side number', () => {
    const vehicle = (sideNumber: string | null) => ({
      plateNumber: 'WGM1234',
      sideNumber,
      carrierName: 'Trans-Pol Sp. z o.o.',
      days: [{ date: '2026-11-02', km: 312 }],
    });
    const text = (sideNumber: string | null) =>
      buildLowKmPlanistaText(props({ vehicles: [vehicle(sideNumber)] }));
    expect(text('7')).toContain('\nWGM1234 · 7 — Trans-Pol Sp. z o.o.:');
    expect(text(null)).toContain('\nWGM1234 — Trans-Pol Sp. z o.o.:');
    expect(text('  ')).toContain('\nWGM1234 — Trans-Pol Sp. z o.o.:');
  });

  it('the Note carries the configured threshold and «dzień gwarancyjny»', () => {
    expect(lowKmPlanistaNote(350)).toContain('mniej niż 350 km');
    expect(lowKmPlanistaNote(350)).toContain('dzień gwarancyjny');
  });
});

describe('LowKmPlanistaDigestEmail', () => {
  it('overline, H1, warning counter badge (no danger accent)', () => {
    const out = html(LowKmPlanistaDigestEmail(props()));
    expect(out).toContain(LOW_KM_OVERLINE);
    expect(out).toContain(LOW_KM_TITLE);
    expect(out).toContain('3 dni poniżej progu');
    expect(out.toLowerCase()).toContain(BG.warning);
    expect(out.toLowerCase()).not.toContain(BG.danger);
    expect(out).toContain('Witaj Jan Nowak,');
  });

  it('one section per vehicle: heading, przewoźnik, then «{date (weekday)} → {km} km» rows in the given order', () => {
    const out = html(LowKmPlanistaDigestEmail(props()));
    expect(out).toContain('WGM1234 · 7');
    expect(out).not.toContain('· bok');
    expect(out).toContain('WX11113');
    expect(out).toContain('Przewoźnik');
    expect(out).toContain('Trans-Pol Sp. z o.o.');
    expect(out).toContain('Speedo Transport');
    expect(out).toContain('02.11.2026 (Pn)');
    expect(out).toContain('312 km');
    expect(out).toContain('04.11.2026 (Śr)');
    expect(out).toContain('0 km');
    expect(out).toContain('31.10.2026 (Sb)');
    expect(out.indexOf('02.11.2026')).toBeLessThan(out.indexOf('04.11.2026'));
    expect(out.indexOf('WGM1234 · 7')).toBeLessThan(out.indexOf('WX11113'));
  });

  it('one CTA «Otwórz przebiegi» → the planista km board, plus the rule Note', () => {
    const out = html(LowKmPlanistaDigestEmail(props({ thresholdKm: 420 })));
    expect(out.split(LOW_KM_PLANISTA_CTA).length - 1).toBe(1);
    expect(out).toContain(`href="${BOARD_URL}"`);
    expect(out).toContain('mniej niż 420 km');
  });

  it('plain text carries the headings, day rows, the CTA url and the Note', () => {
    const text = buildLowKmPlanistaText(props());
    expect(text).toContain('Dni poniżej progu — 3 dni poniżej progu');
    expect(text).toContain('Witaj Jan Nowak,');
    expect(text).toContain('WGM1234 · 7 — Trans-Pol Sp. z o.o.:');
    expect(text).toContain('  - 02.11.2026 (Pn) — 312 km');
    expect(text).toContain('  - 04.11.2026 (Śr) — 0 km');
    expect(text).toContain('WX11113 — Speedo Transport:');
    expect(text).toContain(`${LOW_KM_PLANISTA_CTA}: ${BOARD_URL}`);
    expect(text).toContain(lowKmPlanistaNote(500));
  });

  // docs/34 decisions 3, 10 (2026-11-09): fractional km, printed the Polish way.
  it('fractional km print with a decimal comma; whole numbers without «,0» (HTML and text)', () => {
    const p = props({
      vehicles: [
        {
          plateNumber: 'WGM1234',
          sideNumber: '7',
          carrierName: 'Trans-Pol',
          days: [
            { date: '2026-11-02', km: 312.4 },
            { date: '2026-11-03', km: 0.1 },
            { date: '2026-11-04', km: 312 },
          ],
        },
      ],
    });
    const out = html(LowKmPlanistaDigestEmail(p));
    expect(out).toContain('312,4 km');
    expect(out).toContain('0,1 km');
    expect(out).not.toContain('312.4');
    expect(out).not.toContain('312,0');

    const text = buildLowKmPlanistaText(p);
    expect(text).toContain('  - 02.11.2026 (Pn) — 312,4 km');
    expect(text).toContain('  - 03.11.2026 (Wt) — 0,1 km');
    expect(text).toContain('  - 04.11.2026 (Śr) — 312 km');
  });
});
