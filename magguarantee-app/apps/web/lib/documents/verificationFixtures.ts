// Test fixtures for the verification queue model — hand-built
// `DocumentVerificationItem`s (no real data exists). Imported by the
// `verification*.test.ts` files and `useDocumentVerification.test.ts` only.

import type {
  DocumentCategoryOf,
  DocumentVerificationCarrier,
  DocumentVerificationItem,
} from '@magguarantee/shared';

/** A valid v4-shaped uuid, distinct per `n`. */
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export const CARRIERS = {
  transpol: { id: uuid(1), name: 'Trans-Pol', login: 'TRANSPOL01' },
  kowal: { id: uuid(2), name: 'Kowalski Trans', login: 'KOWAL' },
  /** No user name and no company — the cells fall back to the login. */
  anon: { id: uuid(3), name: null, login: 'ANON7' },
} satisfies Record<string, DocumentVerificationCarrier>;

type Common = Omit<DocumentVerificationItem, 'kind' | 'category' | 'entity'>;

function common(n: number, carrier: DocumentVerificationCarrier, extra: Partial<Common>): Common {
  return {
    attachmentId: uuid(100 + n),
    fileName: `plik-${n}.pdf`,
    size: 1024 * n,
    mimeType: 'application/pdf',
    // Oldest first = ascending n.
    uploadedAt: new Date(Date.UTC(2026, 9, 27, 9, n)).toISOString(),
    carrier,
    expiresAt: '2027-12-31',
    status: 'pending',
    reviewedAt: null,
    rejectReason: null,
    expirySeverity: null,
    uploadedBy: { id: uuid(900 + n), login: carrier.login.toLowerCase(), name: 'Jan Nowak' },
    ...extra,
  };
}

export function companyDoc(
  n: number,
  category: DocumentCategoryOf<'carrier'>,
  carrier: DocumentVerificationCarrier = CARRIERS.transpol,
  extra: Partial<Common> = {},
): DocumentVerificationItem {
  return { kind: 'carrier', category, entity: { kind: 'company' }, ...common(n, carrier, extra) };
}

/** A vehicle file carries no date (umowa GPS / porozumienie, since 2026-11-12). */
export function vehicleDoc(
  n: number,
  category: DocumentCategoryOf<'vehicle'>,
  registration: string,
  carrier: DocumentVerificationCarrier = CARRIERS.transpol,
  extra: Partial<Common> = {},
): DocumentVerificationItem {
  return {
    kind: 'vehicle',
    category,
    entity: { kind: 'vehicle', id: uuid(500 + n), registration, sideNumber: null },
    ...common(n, carrier, { expiresAt: null, ...extra }),
  };
}

/** A trailer XL certificate carries no date either (since 2026-11-23). */
export function trailerDoc(
  n: number,
  registration: string,
  carrier: DocumentVerificationCarrier = CARRIERS.transpol,
  extra: Partial<Common> = {},
): DocumentVerificationItem {
  return {
    kind: 'trailer',
    category: 'cert_xl',
    entity: { kind: 'trailer', id: uuid(600 + n), registration },
    ...common(n, carrier, { expiresAt: null, ...extra }),
  };
}

export function driverDoc(
  n: number,
  fullName: string,
  carrier: DocumentVerificationCarrier = CARRIERS.transpol,
  extra: Partial<Common> = {},
): DocumentVerificationItem {
  return {
    kind: 'driver',
    category: 'adr',
    entity: { kind: 'driver', id: uuid(700 + n), fullName },
    ...common(n, carrier, extra),
  };
}
