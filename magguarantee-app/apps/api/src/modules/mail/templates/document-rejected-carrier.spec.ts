// `document-rejected-carrier` (docs/22 §7 row + §7.1, docs/30 §3 decision A):
// the type label as H1, the «Dokument» rows (entity only for fleet files — a
// tractor by `formatVehicleLabel`, built by the caller: docs/32 / §7.2), the
// verbatim reason under «Powód odrzucenia», and
// the CTA ↔ opiekun-note branch. Plus the plain-text twin, the subject and the
// MailService send / enqueue pair.
//
// Rendered via `react-dom/server.renderToStaticMarkup` (see
// `verification-digest.spec.ts` for why not `@react-email/render`).

jest.mock('@react-email/render', () => ({
  render: jest.fn(async () => '<html>rendered</html>'),
}));

import type { Queue } from 'bullmq';
import { renderToStaticMarkup } from 'react-dom/server';

import type { EmailSendJobData } from '../email-send.job';
import { resolveEmailTarget } from '../email-target';
import type { MailJobsRegistry } from '../mail-jobs.registry';
import { EMAIL_SEND_JOB_OPTIONS, MailService } from '../mail.service';
import type { MailProvider } from '../providers/mail-provider.interface';
import { DECISION_COMMENT_HEADING } from './_decision-copy';
import {
  DOCUMENT_TYPE_LABELS,
  documentTypeLabel,
  plDateFromIso,
} from './_document-labels';
import {
  buildDocumentRejectedText,
  DOCUMENT_REJECT_REASON_HEADING,
  DOCUMENT_REJECTED_CTA,
  DOCUMENT_REJECTED_NOTE,
  DocumentRejectedCarrierEmail,
  documentRejectedSubject,
  type DocumentRejectedCarrierProps,
} from './document-rejected-carrier';

const UPLOAD_URL = 'http://localhost:3000/carrier/dokumenty';
const REASON = 'Skan nieczytelny.\nProszę przesłać cały dokument.';

const FLEET: DocumentRejectedCarrierProps = {
  documentLabel: 'Umowa GPS',
  entity: { label: 'Ciągnik', value: 'WX 11113' },
  fileName: 'umowa.pdf',
  expiresAt: '31.12.2027',
  uploadedAt: '27.10.2026',
  reason: REASON,
  uploadUrl: UPLOAD_URL,
};

const COMPANY: DocumentRejectedCarrierProps = {
  documentLabel: 'KRS',
  entity: null,
  fileName: 'odpis-krs.pdf',
  expiresAt: null,
  uploadedAt: '28.10.2026',
  reason: 'To nie jest odpis KRS.',
  uploadUrl: null,
};

describe('document labels (one PL dictionary)', () => {
  it('names all twelve document types like the web', () => {
    const all = Object.values(DOCUMENT_TYPE_LABELS).flatMap((m) => Object.values(m));
    expect(all).toEqual([
      'Ubezpieczenie/OCP',
      'Licencja',
      'KREPTD',
      'Ubezpieczenie kabotażowe DE',
      'CEIDG',
      'KRS',
      'Rejestr zagraniczny',
      'Inne',
      'Umowa GPS',
      'Porozumienie',
      'Certyfikat XL',
      'Świadectwo ADR kierowcy',
    ]);
    expect(documentTypeLabel('driver', 'adr')).toBe('Świadectwo ADR kierowcy');
  });

  it('the foreign register reads «Rejestr zagraniczny» (docs/40, docs/22) — also as the rejection H1', () => {
    expect(documentTypeLabel('carrier', 'foreign')).toBe('Rejestr zagraniczny');
    const html = renderToStaticMarkup(
      DocumentRejectedCarrierEmail({
        ...COMPANY,
        documentLabel: documentTypeLabel('carrier', 'foreign'),
        fileName: 'gewerbe-anmeldung.pdf',
      }),
    );
    expect(html).toContain('Rejestr zagraniczny');
    expect(documentRejectedSubject({ documentLabel: 'Rejestr zagraniczny', entity: null })).toBe(
      'Dokument odrzucony: Rejestr zagraniczny',
    );
  });

  it('plDateFromIso is string surgery (dd.MM.yyyy, no timezone shift)', () => {
    expect(plDateFromIso('2027-01-01')).toBe('01.01.2027');
    expect(plDateFromIso('2027-01-01T00:00:00.000Z')).toBe('01.01.2027');
  });
});

describe('DocumentRejectedCarrierEmail', () => {
  it('fleet file: danger badge, type as H1, entity row, verbatim reason, CTA', () => {
    const html = renderToStaticMarkup(DocumentRejectedCarrierEmail(FLEET));

    expect(html).toContain('Dokument odrzucony');
    expect(html).toContain('Umowa GPS');
    expect(html).toContain('Ciągnik');
    expect(html).toContain('WX 11113');
    expect(html).toContain('umowa.pdf');
    expect(html).toContain('Ważny do');
    expect(html).toContain('31.12.2027');
    expect(html).toContain('Przesłano');
    expect(html).toContain('27.10.2026');
    expect(html).toContain('Powód odrzucenia');
    // Verbatim, line break preserved for `white-space: pre-line`.
    expect(html).toContain('Skan nieczytelny.\nProszę przesłać cały dokument.');
    expect(html).toContain('pre-line');
    expect(html).toContain(DOCUMENT_REJECTED_CTA);
    expect(html).toContain(`href="${UPLOAD_URL}"`);
    expect(html).not.toContain(DOCUMENT_REJECTED_NOTE);
  });

  it('company file without date and without the add right: no entity row, no «Ważny do», the opiekun note', () => {
    const html = renderToStaticMarkup(DocumentRejectedCarrierEmail(COMPANY));

    expect(html).toContain('KRS');
    expect(html).not.toContain('Ciągnik');
    expect(html).not.toContain('Naczepa');
    expect(html).not.toContain('Kierowca');
    expect(html).not.toContain('Ważny do');
    expect(html).toContain(DOCUMENT_REJECTED_NOTE);
    expect(html).not.toContain(DOCUMENT_REJECTED_CTA);
    expect(html).not.toContain('/carrier/dokumenty');
  });

  it('no «NR BOCZNY» / «boczny» wording — a side number only ever comes inside the caller-built label (docs/32)', () => {
    const html = renderToStaticMarkup(DocumentRejectedCarrierEmail(FLEET));
    expect(html).not.toMatch(/NR BOCZNY|boczny/i);
  });

  it('the reason heading is the product-wide «Powód odrzucenia»', () => {
    expect(DOCUMENT_REJECT_REASON_HEADING).toBe(DECISION_COMMENT_HEADING.ODRZUCONO);
  });
});

describe('plain text + subject', () => {
  it('fleet: same rows, the reason, the CTA link', () => {
    const text = buildDocumentRejectedText(FLEET);
    expect(text).toContain('Rodzaj: Umowa GPS');
    expect(text).toContain('Ciągnik: WX 11113');
    expect(text).toContain('Plik: umowa.pdf');
    expect(text).toContain('Ważny do: 31.12.2027');
    expect(text).toContain('Przesłano: 27.10.2026');
    expect(text).toContain(`Powód odrzucenia:\n${REASON}`);
    expect(text).toContain(`${DOCUMENT_REJECTED_CTA}: ${UPLOAD_URL}`);
  });

  it('company without the add right: no entity, no date, the note', () => {
    const text = buildDocumentRejectedText(COMPANY);
    expect(text).not.toContain('Ważny do');
    expect(text).not.toContain('Ciągnik');
    expect(text).toContain(DOCUMENT_REJECTED_NOTE);
    expect(text).not.toContain(DOCUMENT_REJECTED_CTA);
  });

  it('subject names the document and, for fleet files, the entity', () => {
    expect(documentRejectedSubject(FLEET)).toBe('Dokument odrzucony: Umowa GPS (WX 11113)');
    expect(documentRejectedSubject(COMPANY)).toBe('Dokument odrzucony: KRS');
  });
});

describe('MailService — document-rejected-carrier', () => {
  function harness(queue: boolean) {
    const send = jest.fn(async () => ({ messageId: '<m-1@gmail>' }));
    const add = jest.fn(async () => ({ id: '1' }));
    const service = new MailService(
      { send } as unknown as MailProvider,
      { record: jest.fn(async () => ({})) } as unknown as MailJobsRegistry,
      queue ? ({ add } as unknown as Queue<EmailSendJobData>) : undefined,
    );
    return { service, send, add };
  }

  it('send: subject, rendered html, text with the no-reply footer', async () => {
    const h = harness(false);

    await h.service.sendDocumentRejectedCarrier('biuro@trans-pol.pl', FLEET);

    const args = (h.send.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(args.to).toBe('biuro@trans-pol.pl');
    expect(args.subject).toBe('Dokument odrzucony: Umowa GPS (WX 11113)');
    expect(args.html).toBe('<html>rendered</html>');
    expect(String(args.text)).toContain('Powód odrzucenia');
    expect(String(args.text)).toContain('Nie odpowiadaj na tę wiadomość');
    expect(args.replyTo).toBeUndefined();
  });

  it('enqueue: one job with the props and the attachment as target meta', async () => {
    const h = harness(true);

    await h.service.enqueueDocumentRejectedCarrier('biuro@trans-pol.pl', FLEET, {
      triggeredById: 'u-verifier',
      target: { type: 'VehicleAttachment', key: 'att-1' },
    });

    expect(h.send).not.toHaveBeenCalled();
    const [name, data, options] = h.add.mock.calls[0] as unknown as [string, EmailSendJobData, unknown];
    expect(name).toBe('send');
    expect(options).toBe(EMAIL_SEND_JOB_OPTIONS);
    expect(data).toMatchObject({
      template: 'document-rejected-carrier',
      email: 'biuro@trans-pol.pl',
      props: FLEET,
      meta: { triggeredById: 'u-verifier', targetType: 'VehicleAttachment', targetKey: 'att-1' },
    });
    expect(resolveEmailTarget(data)).toEqual({ targetType: 'VehicleAttachment', targetKey: 'att-1' });
  });

  it('without meta the delivery log has no target', () => {
    expect(
      resolveEmailTarget({ template: 'document-rejected-carrier', email: 'x@y.pl', props: COMPANY }),
    ).toEqual({ targetType: null, targetKey: null });
  });
});
