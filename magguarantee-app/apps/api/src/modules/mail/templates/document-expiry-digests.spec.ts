// docs/22-email-design.md §7 rows `document-expiry-carrier-digest` /
// `document-expiry-opiekun-digest` + §7.1 — the two daily document-expiry
// digests (docs/30 stage 5): the threshold pill per row, the title badge by
// the worst row, the counter, CTA vs Note, no «boczny» wording (a tractor's
// side number rides in the caller-built `formatVehicleLabel`, docs/32),
// plain-text twins.
//
// Rendered with `react-dom/server.renderToStaticMarkup` (same as the
// verification-digest spec — `@react-email/render`'s async import does not
// resolve under ts-jest CommonJS).

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  documentExpiryHeadTone,
  documentExpiryPill,
  documentsCountLabel,
  hasDangerRow,
} from './_document-expiry';
import {
  buildDocumentExpiryCarrierText,
  DOCUMENT_EXPIRY_CARRIER_CTA,
  DOCUMENT_EXPIRY_CARRIER_NOTE,
  documentExpiryCarrierBadge,
  DocumentExpiryCarrierDigestEmail,
  documentExpiryCarrierSubject,
  type DocumentExpiryCarrierDigestProps,
} from './document-expiry-carrier-digest';
import {
  buildDocumentExpiryOpiekunText,
  DOCUMENT_EXPIRY_OPIEKUN_CTA,
  documentExpiryOpiekunBadge,
  DocumentExpiryOpiekunDigestEmail,
  documentExpiryOpiekunSubject,
  type DocumentExpiryOpiekunDigestProps,
} from './document-expiry-opiekun-digest';

const DOCS_URL = 'http://localhost:3000/carrier/dokumenty';
const ALERTS_URL = 'http://localhost:3000/employee/alerts';

/** Badge background of each tone (docs/22 §5) — lower-cased as rendered. */
const BG = { danger: '#fcebeb', warning: '#fdf0e4', neutral: '#f1f1ef' } as const;

function carrierProps(
  days: number[],
  documentsUrl: string | null = DOCS_URL,
): DocumentExpiryCarrierDigestProps {
  return {
    carrierName: 'TransLogis Sp. z o.o.',
    documents: days.map((d, i) => ({
      heading: i === 0 ? 'Ubezpieczenie/OCP' : `Umowa GPS · WX ${11110 + i}`,
      files: [{ fileName: `plik-${i}.pdf`, expiresAt: `0${(i % 9) + 1}.11.2026`, daysToExpiry: d }],
    })),
    documentsUrl,
  };
}

function opiekunProps(): DocumentExpiryOpiekunDigestProps {
  return {
    opiekunName: 'Anna Opiekun',
    carriers: [
      {
        carrierName: 'TransLogis Sp. z o.o.',
        rows: [
          { document: 'Ubezpieczenie/OCP', expiresAt: '29.10.2026', daysToExpiry: -1 },
          { document: 'Umowa GPS · WX 11113', expiresAt: '06.11.2026', daysToExpiry: 7 },
        ],
      },
      {
        carrierName: 'Speedo Transport',
        rows: [
          { document: 'Świadectwo ADR kierowcy · Jan Kowalski', expiresAt: '02.11.2026', daysToExpiry: 3 },
        ],
      },
    ],
    alertsUrl: ALERTS_URL,
  };
}

const html = (el: ReactElement): string => renderToStaticMarkup(el);

describe('documentExpiryPill — threshold → InlineBadge (docs/22 §7.1)', () => {
  it.each([
    [-5, 'Wygasł', 'danger'],
    [-1, 'Wygasł', 'danger'],
    [0, 'Wygasa dziś', 'danger'],
    [1, 'Za 1 dzień', 'warning'],
    [2, 'Za 2 dni', 'warning'],
    [3, 'Za 3 dni', 'warning'],
    [4, 'Za 4 dni', 'neutral'],
    [5, 'Za 5 dni', 'neutral'],
    [7, 'Za 7 dni', 'neutral'],
  ] as const)('%i days → «%s» %s', (days, label, tone) => {
    expect(documentExpiryPill(days)).toEqual({ label, tone });
  });
});

describe('head badge and counter', () => {
  it('danger when any row expired or expires today; warning otherwise', () => {
    expect(documentExpiryHeadTone([{ expiresAt: 'x', daysToExpiry: 0 }])).toBe('danger');
    expect(documentExpiryHeadTone([{ expiresAt: 'x', daysToExpiry: 5 }, { expiresAt: 'x', daysToExpiry: -2 }])).toBe('danger');
    expect(documentExpiryHeadTone([{ expiresAt: 'x', daysToExpiry: 1 }])).toBe('warning');
    // A mail of 7-day rows only is still about a deadline → warning, not neutral.
    expect(documentExpiryHeadTone([{ expiresAt: 'x', daysToExpiry: 7 }])).toBe('warning');
    expect(hasDangerRow([{ expiresAt: 'x', daysToExpiry: 3 }])).toBe(false);
  });

  it.each([
    [1, '1 dokument'],
    [2, '2 dokumenty'],
    [4, '4 dokumenty'],
    [5, '5 dokumentów'],
    [12, '12 dokumentów'],
    [14, '14 dokumentów'],
    [22, '22 dokumenty'],
    [25, '25 dokumentów'],
  ] as const)('documentsCountLabel(%i) = «%s»', (n, label) => {
    expect(documentsCountLabel(n)).toBe(label);
  });
});

describe('DocumentExpiryCarrierDigestEmail', () => {
  it('badge «Dokumenty nieważne» (danger) when a row expired / expires today', () => {
    for (const worst of [-1, 0]) {
      const props = carrierProps([5, worst]);
      expect(documentExpiryCarrierBadge(props)).toEqual({ tone: 'danger', label: 'Dokumenty nieważne' });
      expect(html(DocumentExpiryCarrierDigestEmail(props))).toContain('Dokumenty nieważne');
    }
  });

  it('badge «Zbliża się termin» (warning) otherwise — also with 7-day rows only', () => {
    for (const days of [[3, 7], [7]]) {
      const props = carrierProps(days);
      expect(documentExpiryCarrierBadge(props)).toEqual({ tone: 'warning', label: 'Zbliża się termin' });
      const out = html(DocumentExpiryCarrierDigestEmail(props)).toLowerCase();
      expect(out).toContain('zbliża się termin');
      expect(out).not.toContain(BG.danger);
    }
    const sevenOnly = html(DocumentExpiryCarrierDigestEmail(carrierProps([7]))).toLowerCase();
    expect(sevenOnly).toContain(BG.warning); // the title badge
    expect(sevenOnly).toContain(BG.neutral); // the 7-day row pill
  });

  it('overline «Dokumenty», H1 «Terminy ważności dokumentów», one section per document', () => {
    const out = html(DocumentExpiryCarrierDigestEmail(carrierProps([-1, 3])));
    expect(out).toContain('Dokumenty');
    expect(out).toContain('Terminy ważności dokumentów');
    expect(out).toContain('Ubezpieczenie/OCP');
    expect(out).toContain('Umowa GPS · WX 11111');
    expect(out).toContain('plik-0.pdf');
    expect(out).toContain('plik-1.pdf');
    expect(out).toContain('01.11.2026');
    expect(out).toContain('Wygasł');
    expect(out).toContain('Za 3 dni');
    expect(out).toContain('Witaj TransLogis Sp. z o.o.,');
  });

  it('renders the pill text of every threshold', () => {
    const out = html(DocumentExpiryCarrierDigestEmail(carrierProps([-1, 0, 1, 3, 5, 7])));
    for (const label of ['Wygasł', 'Wygasa dziś', 'Za 1 dzień', 'Za 3 dni', 'Za 5 dni', 'Za 7 dni']) {
      expect(out).toContain(label);
    }
  });

  it('CTA «Otwórz dokumenty» → /carrier/dokumenty when the carrier may read documents', () => {
    const out = html(DocumentExpiryCarrierDigestEmail(carrierProps([3])));
    expect(out).toContain(DOCUMENT_EXPIRY_CARRIER_CTA);
    expect(out).toContain(DOCS_URL);
    expect(out).not.toContain(DOCUMENT_EXPIRY_CARRIER_NOTE);
  });

  it('no CTA but the opiekun Note when the carrier has no carrier_documents.read', () => {
    const out = html(DocumentExpiryCarrierDigestEmail(carrierProps([3], null)));
    expect(out).not.toContain(DOCUMENT_EXPIRY_CARRIER_CTA);
    expect(out).not.toContain('/carrier/dokumenty');
    expect(out).toContain(DOCUMENT_EXPIRY_CARRIER_NOTE);
  });

  it('no «boczny» wording — a side number only ever comes inside the caller-built label (docs/32)', () => {
    const out = html(DocumentExpiryCarrierDigestEmail(carrierProps([-1, 3, 7]))).toLowerCase();
    expect(out).not.toContain('boczny');
  });

  it('subject carries the document counter', () => {
    expect(documentExpiryCarrierSubject(carrierProps([1, 2, 3]))).toBe(
      'Terminy ważności dokumentów: 3 dokumenty',
    );
    expect(documentExpiryCarrierSubject(carrierProps([1]))).toBe(
      'Terminy ważności dokumentów: 1 dokument',
    );
  });

  it('plain text carries the document headings, file rows, pill texts and the CTA / Note', () => {
    const text = buildDocumentExpiryCarrierText(carrierProps([-1, 0, 7]));
    expect(text).toContain('Terminy ważności dokumentów — Dokumenty nieważne');
    expect(text).toContain('Ubezpieczenie/OCP');
    expect(text).toContain('Umowa GPS · WX 11111');
    expect(text).toContain('  - plik-0.pdf — 01.11.2026 · Wygasł');
    expect(text).toContain('Wygasa dziś');
    expect(text).toContain('Za 7 dni');
    expect(text).toContain(`${DOCUMENT_EXPIRY_CARRIER_CTA}: ${DOCS_URL}`);
    expect(buildDocumentExpiryCarrierText(carrierProps([3], null))).toContain(
      DOCUMENT_EXPIRY_CARRIER_NOTE,
    );
  });
});

describe('DocumentExpiryOpiekunDigestEmail', () => {
  it('counter badge toned by the worst row', () => {
    expect(documentExpiryOpiekunBadge(opiekunProps())).toEqual({ tone: 'danger', label: '3 dokumenty' });
    const mild: DocumentExpiryOpiekunDigestProps = {
      ...opiekunProps(),
      carriers: [{ carrierName: 'A', rows: [{ document: 'Licencja', expiresAt: '06.11.2026', daysToExpiry: 7 }] }],
    };
    expect(documentExpiryOpiekunBadge(mild)).toEqual({ tone: 'warning', label: '1 dokument' });
  });

  it('one section per carrier with «{type} · {entity}» rows, dates and pills, in the given order', () => {
    const out = html(DocumentExpiryOpiekunDigestEmail(opiekunProps()));
    expect(out).toContain('Terminy ważności dokumentów');
    expect(out).toContain('TransLogis Sp. z o.o.');
    expect(out).toContain('Speedo Transport');
    expect(out).toContain('Umowa GPS · WX 11113');
    expect(out).toContain('Świadectwo ADR kierowcy · Jan Kowalski');
    expect(out).toContain('29.10.2026');
    expect(out.indexOf('Ubezpieczenie/OCP')).toBeLessThan(out.indexOf('Umowa GPS · WX 11113'));
    expect(out.indexOf('TransLogis')).toBeLessThan(out.indexOf('Speedo Transport'));
    for (const label of ['Wygasł', 'Za 7 dni', 'Za 3 dni']) expect(out).toContain(label);
  });

  it('one CTA «Otwórz alerty» → /employee/alerts', () => {
    const out = html(DocumentExpiryOpiekunDigestEmail(opiekunProps()));
    expect(out.split(DOCUMENT_EXPIRY_OPIEKUN_CTA).length - 1).toBe(1);
    expect(out).toContain(ALERTS_URL);
    expect(out.toLowerCase()).not.toContain('boczny');
  });

  it('subject carries the counter', () => {
    expect(documentExpiryOpiekunSubject(opiekunProps())).toBe(
      'Terminy ważności dokumentów przewoźników: 3 dokumenty',
    );
  });

  it('plain text carries the carrier headings, rows, pill texts and the CTA', () => {
    const text = buildDocumentExpiryOpiekunText(opiekunProps());
    expect(text).toContain('Terminy ważności dokumentów — 3 dokumenty');
    expect(text).toContain('TransLogis Sp. z o.o.:');
    expect(text).toContain('Speedo Transport:');
    expect(text).toContain('  - Ubezpieczenie/OCP — 29.10.2026 · Wygasł');
    expect(text).toContain('  - Umowa GPS · WX 11113 — 06.11.2026 · Za 7 dni');
    expect(text).toContain('Za 3 dni');
    expect(text).toContain(`${DOCUMENT_EXPIRY_OPIEKUN_CTA}: ${ALERTS_URL}`);
  });
});
